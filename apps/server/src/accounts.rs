//! Accounts and cloud storage over HTTPS, under `/api`.
//!
//! The password never comes here. The app stretches it (Argon2id, with the
//! account's salt) and makes two keys from the result: one it signs in with,
//! which this server treats like a password, and one that never leaves the
//! device and unlocks the account's master key. The server keeps the master
//! key only locked ("wrapped"): once with the password's key and once with
//! the recovery code's. Files are encrypted with keys made from the master
//! key. So whoever has this server's disk has names, sizes and dates, and
//! nobody here can open a file or bring back a forgotten password.
//!
//! | Request | Does |
//! | --- | --- |
//! | `GET /api/server` | What this server offers |
//! | `GET /api/status` | How full it is, in percent |
//! | `POST /api/account/salt` | The salt for signing in to a name |
//! | `POST /api/account/register`, `login`, `logout` | |
//! | `POST /api/account/recover`, `reset` | A new password, with the recovery code |
//! | `POST /api/account/password`, `delete` | |
//! | `GET /api/account` | The account and how much it stores |
//! | `GET /api/cloud` | The list of its files |
//! | `GET`, `PUT`, `DELETE /api/cloud/{id}` | One file; `?was=` is the version it replaces |
//! | `POST /api/invitation` | Uses an invitation, which cloud storage needs |
//! | `GET`, `POST /api/invitations`, `DELETE …/{id}` | The owner's: all of them, a new one, taking one back |
//! | `GET /api/share` | The files the account shares |
//! | `POST /api/share` | Shares a file: whoever knows the answer can read it |
//! | `/api/mail…` | Correspondence games: see `mail.rs` |
//! | `/api/people…` | Friends and profiles: see `people.rs` |
//! | `/api/games/{id}`, `/api/line` | What a shared link shows: see `show.rs` |
//! | `GET /api/share/{id}` | A shared file, for anyone |
//!
//! A shared file is locked like the others, with a key of its own. The key is
//! in the link people pass on, after the `#`, which browsers do not send: the
//! server hands out what it cannot read. Deleting the file ends the share.
//!
//! Anyone can make an account. Keeping files, and sharing them, takes an
//! invitation (`--cloud-for-everyone` turns that off). Taking one back stops
//! both; the files stay, unread, until the person is invited again or
//! deletes them or the account.
//!
//! Requests carry the session as `Authorization: Bearer …`, never in a
//! cookie, so another site's page cannot act for someone signed in here.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::body::{Body, HttpBody};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncWriteExt;

use crate::cloud::{Cloud, Full, Fullness, MAX_OBJECT, WARN_PERCENT, valid_id};
use crate::hub::{self, Hub};
use crate::limits::{IpKey, client_ip};
use crate::store::{Keys, Object, Stored, UserId, unix_now};

/// Requests from one address: a steady rate, with bursts.
const RATE_PER_SEC: f64 = 10.0;
const BURST: f64 = 400.0;
/// Bytes one address can upload in a day.
const UPLOAD_A_DAY: u64 = 15_000_000_000;
/// Bytes of the website, and of answers, one address can fetch in a day:
/// thousands of visits.
const WEBSITE_A_DAY: u64 = 5_000_000_000;
/// Files one person can share at a time.
const MAX_SHARES: u64 = 100;
/// Invitations there can be, used ones included.
const MAX_INVITATIONS: u64 = 1_000;
const DAY: Duration = Duration::from_secs(24 * 3600);
/// An upload that takes longer is given up.
const UPLOAD_TIME: Duration = Duration::from_secs(15 * 60);
const MAX_JSON: usize = 16 * 1024;
/// What an answer costs besides its body: its headers, and setting up the
/// connection for it.
const ANSWER_OVERHEAD: usize = 4_000;

struct Visitor {
    tokens: f64,
    seen: Instant,
    uploaded: u64,
    /// Of the website, shared files and answers.
    fetched: u64,
    since: Instant,
}

impl Visitor {
    fn new_day(&mut self, now: Instant) {
        if now.duration_since(self.since) >= DAY {
            (self.since, self.uploaded, self.fetched) = (now, 0, 0);
        }
    }
}

/// What addresses have asked for lately.
#[derive(Default)]
pub(crate) struct Requests {
    visitors: Mutex<HashMap<IpKey, Visitor>>,
    warned: Mutex<Option<Instant>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Requests {
    fn visitor<T>(&self, from: IpKey, now: Instant, f: impl FnOnce(&mut Visitor) -> T) -> T {
        let mut all = lock(&self.visitors);
        f(all.entry(from).or_insert(Visitor {
            tokens: BURST,
            seen: now,
            uploaded: 0,
            fetched: 0,
            since: now,
        }))
    }

    fn allow(&self, from: IpKey, now: Instant) -> bool {
        self.visitor(from, now, |v| {
            let refill = now.duration_since(v.seen).as_secs_f64() * RATE_PER_SEC;
            v.tokens = (v.tokens + refill).min(BURST);
            v.seen = now;
            let ok = v.tokens >= 1.0;
            if ok {
                v.tokens -= 1.0;
            }
            ok
        })
    }

    fn allow_upload(&self, from: IpKey, bytes: u64, now: Instant) -> bool {
        self.visitor(from, now, |v| {
            v.new_day(now);
            let ok = v.uploaded + bytes <= UPLOAD_A_DAY;
            if ok {
                v.uploaded += bytes;
            }
            ok
        })
    }

    /// Whether an address may fetch another file of the website: nobody
    /// alone can use up what everybody may download in a month.
    pub(crate) fn allow_page(&self, from: IpKey, bytes: u64, now: Instant) -> bool {
        self.allow(from, now)
            && self.visitor(from, now, |v| {
                v.new_day(now);
                let ok = v.fetched + bytes <= WEBSITE_A_DAY;
                if ok {
                    v.fetched += bytes;
                }
                ok
            })
    }

    /// Whether an address may ask at all: not after it was sent a day's worth.
    fn allow_answer(&self, from: IpKey, now: Instant) -> bool {
        self.allow(from, now)
            && self.visitor(from, now, |v| {
                v.new_day(now);
                v.fetched < WEBSITE_A_DAY
            })
    }

    fn answered(&self, from: IpKey, bytes: u64, now: Instant) {
        self.visitor(from, now, |v| v.fetched += bytes);
    }

    pub(crate) fn sweep(&self, now: Instant) {
        let full = Duration::from_secs_f64(BURST / RATE_PER_SEC);
        lock(&self.visitors).retain(|_, v| {
            now.duration_since(v.seen) < full
                || (v.uploaded + v.fetched > 0 && now.duration_since(v.since) < DAY)
        });
    }

    /// Whether to say (again) that the server is filling up: once a day.
    pub(crate) fn should_warn(&self, full: Fullness) -> bool {
        if full.storage.max(full.month) < WARN_PERCENT {
            return false;
        }
        let mut warned = lock(&self.warned);
        let due = warned.is_none_or(|t| t.elapsed() >= DAY);
        if due {
            *warned = Some(Instant::now());
        }
        due
    }
}

/// An answer that says what went wrong.
pub(crate) struct Refused(StatusCode, String);

impl Refused {
    pub(crate) fn new(status: StatusCode, message: impl Into<String>) -> Refused {
        Refused(status, message.into())
    }
}

impl From<String> for Refused {
    fn from(message: String) -> Refused {
        let status = if message.starts_with("Too many") {
            StatusCode::TOO_MANY_REQUESTS
        } else if message.starts_with("Something went wrong") {
            StatusCode::INTERNAL_SERVER_ERROR
        } else {
            StatusCode::BAD_REQUEST
        };
        Refused(status, message)
    }
}

impl From<Full> for Refused {
    fn from(full: Full) -> Refused {
        let status = match full {
            Full::Busy => StatusCode::TOO_MANY_REQUESTS,
            _ => StatusCode::INSUFFICIENT_STORAGE,
        };
        Refused::new(status, full.message())
    }
}

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

pub(crate) type Answer = Result<Response, Refused>;

fn broken(what: &str, e: impl std::fmt::Display) -> Refused {
    eprintln!("{what}: {e}");
    Refused::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Something went wrong on the server. Try again.",
    )
}

pub(crate) fn router(hub: Arc<Hub>) -> Router<Arc<Hub>> {
    Router::new()
        .route("/api/server", get(server))
        .route("/api/status", get(status))
        .route("/api/account", get(account))
        .route("/api/account/salt", post(salt))
        .route("/api/account/register", post(register))
        .route("/api/account/login", post(login))
        .route("/api/account/logout", post(logout))
        .route("/api/account/recover", post(recover))
        .route("/api/account/reset", post(reset))
        .route("/api/account/password", post(password))
        .route("/api/account/delete", post(delete_account))
        .route("/api/cloud", get(list))
        .route(
            "/api/cloud/{id}",
            get(download).put(upload).delete(delete_file),
        )
        .route("/api/invitation", post(use_invitation))
        .route("/api/invitations", get(invitations).post(invite))
        .route("/api/invitations/{id}", axum::routing::delete(uninvite))
        .route("/api/share", get(shares).post(share))
        .route("/api/share/{id}", get(shared))
        .merge(crate::mail::routes())
        .merge(crate::people::routes())
        .merge(crate::show::routes())
        .layer(DefaultBodyLimit::max(MAX_JSON))
        .layer(axum::middleware::from_fn_with_state(hub, guard))
}

/// Every request: the limit per address, and the headers that let the app
/// (which is served from an address of its own on each system) read answers.
/// Any site may ask; without a session there is nothing to be had, and
/// browsers send none by themselves.
pub(crate) async fn guard(
    State(hub): State<Arc<Hub>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut request: Request,
    next: Next,
) -> Response {
    let ip = client_ip(peer.ip(), request.headers(), hub.config().trust_proxy);
    let from = IpKey::from(ip);
    // What is in a file counts where it is sent, as that can be refused.
    let path = request.uri().path();
    let file = path.starts_with("/api/cloud/") || path.starts_with("/api/share/");
    let mut response = if request.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else if hub.requests.allow_answer(from, Instant::now()) {
        request.extensions_mut().insert(from);
        next.run(request).await
    } else {
        Refused::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests. Try again in a moment.",
        )
        .into_response()
    };
    let body = response.body().size_hint().exact().unwrap_or(0);
    if !file {
        hub.count_sent(body as usize);
        hub.requests.answered(from, body, Instant::now());
    }
    hub.count_sent(ANSWER_OVERHEAD);
    let headers = response.headers_mut();
    for (name, value) in [
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        (
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            "authorization, content-type",
        ),
        (
            header::ACCESS_CONTROL_ALLOW_METHODS,
            "GET, POST, PUT, DELETE",
        ),
        (header::ACCESS_CONTROL_EXPOSE_HEADERS, "x-version"),
        (header::ACCESS_CONTROL_MAX_AGE, "86400"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    response
}

pub(crate) struct Session {
    pub(crate) user: UserId,
    name: String,
    token: String,
}

pub(crate) fn session(hub: &Hub, headers: &HeaderMap) -> Result<Session, Refused> {
    let ended = || {
        Refused::new(
            StatusCode::UNAUTHORIZED,
            "Your session has ended. Sign in again.",
        )
    };
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or_else(ended)?;
    let (user, name) = hub
        .store()
        .session_user(token)
        .map_err(hub::internal)?
        .ok_or_else(ended)?;
    hub.saw(user);
    Ok(Session {
        user,
        name,
        token: token.to_owned(),
    })
}

/// Whether the request comes from someone with an account.
pub(crate) fn signed_in(hub: &Hub, headers: &HeaderMap) -> Result<(), Refused> {
    session(hub, headers).map(|_| ())
}

/// Whether a person may keep files here.
fn invited(hub: &Hub, user: UserId) -> Result<bool, Refused> {
    match hub.cloud() {
        None => Ok(false),
        Some(c) if !c.settings().by_invitation => Ok(true),
        Some(_) => Ok(hub.store().invited(user).map_err(hub::internal)?),
    }
}

fn must_be_invited(hub: &Hub, user: UserId) -> Result<(), Refused> {
    if invited(hub, user)? {
        return Ok(());
    }
    Err(Refused::new(
        StatusCode::FORBIDDEN,
        "Cloud storage is by invitation for now. Everything else works without it.",
    ))
}

/// The room a person has: none without an invitation.
fn limit(hub: &Hub, invited: bool) -> Option<u64> {
    hub.cloud()
        .map(|c| if invited { c.settings().per_person } else { 0 })
}

fn cloud(hub: &Hub) -> Result<&Cloud, Refused> {
    hub.cloud().ok_or_else(|| {
        Refused::new(
            StatusCode::NOT_FOUND,
            "This server does not offer cloud storage.",
        )
    })
}

// ---- What the server is ----

async fn server(State(hub): State<Arc<Hub>>) -> Response {
    Json(json!({
        "name": hub.config().name,
        "version": env!("CARGO_PKG_VERSION"),
        "accounts": true,
        // Seconds until it restarts, if it will.
        "restart_in": hub.restart_in(unix_now()),
        "cloud": hub.cloud().map(|c| json!({
            "limit": c.settings().per_person,
            "largest": MAX_OBJECT,
            "by_invitation": c.settings().by_invitation,
        })),
    }))
    .into_response()
}

async fn status(State(hub): State<Arc<Hub>>) -> Answer {
    let full = match hub.cloud() {
        Some(cloud) => Some(cloud.fullness(hub.store()).map_err(hub::internal)?),
        None => None,
    };
    Ok(Json(json!({
        "storage": full.map(|f| f.storage),
        "month": full.map(|f| f.month),
        "warn": full.is_some_and(|f| f.storage.max(f.month) >= WARN_PERCENT),
    }))
    .into_response())
}

// ---- Accounts ----

#[derive(Deserialize)]
struct NameArg {
    name: String,
}

async fn salt(State(hub): State<Arc<Hub>>, Json(a): Json<NameArg>) -> Answer {
    // Names are public (anyone can look up a player), so whether there is
    // an account is no secret.
    let Some((id, ..)) = hub.known_user(&a.name)? else {
        return Err(Refused::new(
            StatusCode::NOT_FOUND,
            "There is no account with that name.",
        ));
    };
    let keys = hub.store().keys(id).map_err(hub::internal)?;
    Ok(Json(json!({ "salt": keys.map(|k| k.salt) })).into_response())
}

/// The keys as the app sends them.
#[derive(Deserialize)]
struct NewKeys {
    salt: String,
    auth: String,
    wrapped: String,
    recovery_auth: String,
    recovery_wrapped: String,
}

fn hex(text: &str, len: usize) -> bool {
    text.len() == len && text.bytes().all(|b| b.is_ascii_hexdigit())
}

impl NewKeys {
    /// The key to sign in with, and the rest.
    fn checked(self) -> Result<(String, Keys), Refused> {
        let wrapped =
            |t: &str| (32..=256).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_hexdigit());
        if !hex(&self.salt, 32)
            || !hex(&self.auth, 64)
            || !hex(&self.recovery_auth, 64)
            || !wrapped(&self.wrapped)
            || !wrapped(&self.recovery_wrapped)
        {
            return Err(Refused::new(
                StatusCode::BAD_REQUEST,
                "The account's keys could not be read.",
            ));
        }
        Ok((
            self.auth,
            Keys {
                salt: self.salt,
                wrapped: self.wrapped,
                recovery_auth: self.recovery_auth,
                recovery_wrapped: self.recovery_wrapped,
            },
        ))
    }
}

#[derive(Deserialize)]
struct RegisterArgs {
    name: String,
    #[serde(flatten)]
    keys: NewKeys,
}

async fn register(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    Json(a): Json<RegisterArgs>,
) -> Answer {
    let made = async {
        let (auth, keys) = a.keys.checked()?;
        Ok::<_, Refused>(hub.open_account(from, &a.name, auth, Some(keys)).await?)
    };
    // Said in the log, without who it was: people who cannot sign up do not
    // write to anyone about it.
    let (id, name) = made
        .await
        .inspect_err(|e| eprintln!("sign-up refused: {}", e.1))?;
    let token = hub.new_session(id)?;
    Ok(Json(json!({ "name": name, "token": token })).into_response())
}

#[derive(Deserialize)]
struct LoginArgs {
    name: String,
    auth: String,
}

async fn login(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    Json(a): Json<LoginArgs>,
) -> Answer {
    let (id, name, _) = hub.check_password(from, &a.name, a.auth).await?;
    let keys = hub.store().keys(id).map_err(hub::internal)?;
    let token = hub.new_session(id)?;
    Ok(
        Json(json!({ "name": name, "token": token, "wrapped": keys.map(|k| k.wrapped) }))
            .into_response(),
    )
}

async fn logout(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    hub.store()
        .delete_session(&me.token)
        .map_err(hub::internal)?;
    hub.end_session(me.user, &me.token);
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
struct RecoverArgs {
    name: String,
    recovery_auth: String,
}

async fn recover(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    Json(a): Json<RecoverArgs>,
) -> Answer {
    let (id, name, _) = hub.check_recovery(from, &a.name, &a.recovery_auth)?;
    let keys = hub.store().keys(id).map_err(hub::internal)?;
    Ok(
        Json(json!({ "name": name, "recovery_wrapped": keys.map(|k| k.recovery_wrapped) }))
            .into_response(),
    )
}

#[derive(Deserialize)]
struct ResetArgs {
    name: String,
    /// The recovery code used now; `keys` has the next one's.
    code: String,
    keys: NewKeys,
}

async fn reset(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    Json(a): Json<ResetArgs>,
) -> Answer {
    let (auth, keys) = a.keys.checked()?;
    let (id, name, was) = hub.check_recovery(from, &a.name, &a.code)?;
    let hash = hub.hash(auth).await?;
    if !hub
        .store()
        .change_keys(id, &was, &hash, &keys, None)
        .map_err(hub::internal)?
    {
        return Err(changed_meanwhile());
    }
    hub.end_connections(id, None);
    let token = hub.new_session(id)?;
    Ok(Json(json!({ "name": name, "token": token })).into_response())
}

fn changed_meanwhile() -> Refused {
    Refused::new(
        StatusCode::CONFLICT,
        "The password was changed somewhere else just now. Sign in again.",
    )
}

#[derive(Deserialize)]
struct PasswordArgs {
    /// What signs in now.
    auth: String,
    keys: NewKeys,
}

async fn password(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    headers: HeaderMap,
    Json(a): Json<PasswordArgs>,
) -> Answer {
    let me = session(&hub, &headers)?;
    let (auth, keys) = a.keys.checked()?;
    let (_, _, was) = hub.check_password(from, &me.name, a.auth).await?;
    let hash = hub.hash(auth).await?;
    if !hub
        .store()
        .change_keys(me.user, &was, &hash, &keys, Some(&me.token))
        .map_err(hub::internal)?
    {
        return Err(changed_meanwhile());
    }
    hub.end_connections(me.user, Some(&me.token));
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
struct DeleteArgs {
    auth: String,
}

async fn delete_account(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    headers: HeaderMap,
    Json(a): Json<DeleteArgs>,
) -> Answer {
    let me = session(&hub, &headers)?;
    hub.check_password(from, &me.name, a.auth).await?;
    if hub.user_playing(me.user) {
        return Err(Refused::new(
            StatusCode::CONFLICT,
            "Finish the game you are playing first.",
        ));
    }
    // A result still being saved names the account.
    let waiting = Arc::clone(&hub);
    let _ = tokio::task::spawn_blocking(move || waiting.wait_for_saves()).await;
    hub.store().delete_user(me.user).map_err(hub::internal)?;
    hub.end_connections(me.user, None);
    if let Some(cloud) = hub.cloud() {
        let _ = tokio::fs::remove_dir_all(cloud.person_dir(me.user)).await;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn account(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    hub.store().keep_session(&me.token).map_err(hub::internal)?;
    let (used, files) = hub.store().usage(me.user).map_err(hub::internal)?;
    let keys = hub.store().keys(me.user).map_err(hub::internal)?;
    let invited = invited(&hub, me.user)?;
    Ok(Json(json!({
        "name": me.name,
        "used": used,
        "files": files,
        "limit": limit(&hub, invited),
        "invited": invited,
        "salt": keys.as_ref().map(|k| k.salt.clone()),
        "wrapped": keys.map(|k| k.wrapped),
    }))
    .into_response())
}

// ---- Files ----

async fn list(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    cloud(&hub)?;
    let invited = invited(&hub, me.user)?;
    let owner = hub.store().is_owner(me.user).map_err(hub::internal)?;
    let files = hub.store().objects(me.user).map_err(hub::internal)?;
    let (used, _) = hub.store().usage(me.user).map_err(hub::internal)?;
    Ok(Json(json!({
        "files": files,
        "used": used,
        "limit": limit(&hub, invited),
        "invited": invited,
        "owner": owner,
    }))
    .into_response())
}

// ---- Invitations ----

#[derive(Deserialize)]
struct CodeArgs {
    code: String,
}

async fn use_invitation(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Json(a): Json<CodeArgs>,
) -> Answer {
    let me = session(&hub, &headers)?;
    cloud(&hub)?;
    let code = hub::read_invitation_code(&a.code);
    if !hub
        .store()
        .accept_invitation(me.user, &code)
        .map_err(hub::internal)?
    {
        return Err(Refused::new(
            StatusCode::NOT_FOUND,
            "That invitation does not work: it was used already or taken back, or a letter is wrong.",
        ));
    }
    Ok(Json(json!({ "limit": limit(&hub, true) })).into_response())
}

fn owner(hub: &Hub, headers: &HeaderMap) -> Result<(), Refused> {
    let me = session(hub, headers)?;
    if hub.store().is_owner(me.user).map_err(hub::internal)? {
        return Ok(());
    }
    Err(Refused::new(
        StatusCode::FORBIDDEN,
        "Only the owner of this server can do that.",
    ))
}

async fn invitations(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    owner(&hub, &headers)?;
    let all = hub.store().invitations().map_err(hub::internal)?;
    Ok(Json(json!({ "invitations": all })).into_response())
}

#[derive(Deserialize)]
struct InviteArgs {
    /// Whom it is for.
    #[serde(default)]
    note: String,
}

/// A note as it is kept: one short line.
pub fn clean_note(note: &str) -> String {
    let words: Vec<&str> = note.split_whitespace().collect();
    words.join(" ").chars().take(60).collect()
}

async fn invite(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Json(a): Json<InviteArgs>,
) -> Answer {
    owner(&hub, &headers)?;
    let code = hub::invitation_code();
    if !hub
        .store()
        .invite(&code, &clean_note(&a.note), MAX_INVITATIONS)
        .map_err(hub::internal)?
    {
        return Err(Refused::new(
            StatusCode::CONFLICT,
            "There are too many invitations. Take some back first.",
        ));
    }
    Ok(Json(json!({ "code": code })).into_response())
}

async fn uninvite(State(hub): State<Arc<Hub>>, headers: HeaderMap, Path(id): Path<i64>) -> Answer {
    owner(&hub, &headers)?;
    // Already gone is as good as taken back.
    hub.store().uninvite(id).map_err(hub::internal)?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Deserialize)]
struct Was {
    /// The version the app last saw; 0 for a file that is new.
    was: u64,
}

fn no_such_file() -> Refused {
    Refused::new(StatusCode::NOT_FOUND, "There is no such file.")
}

fn moved_on(version: u64) -> Response {
    let message = "Another device changed this file.";
    (
        StatusCode::CONFLICT,
        Json(json!({ "error": message, "version": version })),
    )
        .into_response()
}

async fn download(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Answer {
    let me = session(&hub, &headers)?;
    let cloud = cloud(&hub)?;
    must_be_invited(&hub, me.user)?;
    // A new version may replace the file between looking it up and opening
    // it; then it is looked up again.
    for _ in 0..3 {
        let object = hub
            .store()
            .object(me.user, &id)
            .map_err(hub::internal)?
            .ok_or_else(no_such_file)?;
        match tokio::fs::File::open(cloud.file(me.user, &object.file)).await {
            Ok(file) => {
                cloud.send(hub.store(), object.size)?;
                return Ok(contents(file, &object));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(broken("could not open a file", e)),
        }
    }
    Err(broken("a listed file is missing", &id))
}

fn contents(file: tokio::fs::File, object: &Object) -> Response {
    let body = Body::from_stream(tokio_util::io::ReaderStream::with_capacity(file, 64 * 1024));
    (
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
            (header::CONTENT_LENGTH, object.size.to_string()),
            (
                header::HeaderName::from_static("x-version"),
                object.version.to_string(),
            ),
        ],
        body,
    )
        .into_response()
}

// ---- Sharing ----

#[derive(Deserialize)]
struct ShareArgs {
    /// The file, by its name on the server.
    file: String,
}

async fn share(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Json(a): Json<ShareArgs>,
) -> Answer {
    let me = session(&hub, &headers)?;
    cloud(&hub)?;
    must_be_invited(&hub, me.user)?;
    let id = hub
        .store()
        .share(me.user, &a.file, &hub::random_id(24), MAX_SHARES)
        .map_err(hub::internal)?;
    match id {
        Some(id) => Ok(Json(json!({ "id": id })).into_response()),
        None if hub
            .store()
            .object(me.user, &a.file)
            .map_err(hub::internal)?
            .is_none() =>
        {
            Err(no_such_file())
        }
        None => Err(Refused::new(
            StatusCode::CONFLICT,
            format!("You share {MAX_SHARES} databases already. Stop sharing one first."),
        )),
    }
}

async fn shares(State(hub): State<Arc<Hub>>, headers: HeaderMap) -> Answer {
    let me = session(&hub, &headers)?;
    cloud(&hub)?;
    let shares: Vec<_> = hub
        .store()
        .shares(me.user)
        .map_err(hub::internal)?
        .into_iter()
        .map(|(id, file)| json!({ "id": id, "file": file }))
        .collect();
    Ok(Json(json!({ "shares": shares })).into_response())
}

/// A shared file, for whoever has the link. No account is needed, so what one
/// address can fetch in a day is limited, together with the website's files.
async fn shared(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    Path(id): Path<String>,
) -> Answer {
    let cloud = cloud(&hub)?;
    let ended = || {
        Refused::new(
            StatusCode::NOT_FOUND,
            "This is no longer shared, or the link is not complete.",
        )
    };
    for _ in 0..3 {
        let (user, object) = hub
            .store()
            .shared(&id)
            .map_err(hub::internal)?
            .ok_or_else(ended)?;
        if !invited(&hub, user)? {
            return Err(ended());
        }
        match tokio::fs::File::open(cloud.file(user, &object.file)).await {
            Ok(file) => {
                if !hub.requests.allow_page(from, object.size, Instant::now()) {
                    return Err(Refused::new(
                        StatusCode::TOO_MANY_REQUESTS,
                        "Too many downloads from your network today. Try again tomorrow.",
                    ));
                }
                cloud.send(hub.store(), object.size)?;
                return Ok(contents(file, &object));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(broken("could not open a shared file", e)),
        }
    }
    Err(ended())
}

/// Deletes an upload's file unless it was kept.
struct Leftover(Option<std::path::PathBuf>);

impl Drop for Leftover {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

async fn upload(
    State(hub): State<Arc<Hub>>,
    axum::Extension(from): axum::Extension<IpKey>,
    Path(id): Path<String>,
    Query(Was { was }): Query<Was>,
    request: Request,
) -> Answer {
    let me = session(&hub, request.headers())?;
    let cloud = cloud(&hub)?;
    must_be_invited(&hub, me.user)?;
    if !valid_id(&id) {
        return Err(Refused::new(
            StatusCode::BAD_REQUEST,
            "That is not a file's name.",
        ));
    }
    let size = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or_else(|| {
            Refused::new(
                StatusCode::LENGTH_REQUIRED,
                "The upload does not say how long it is.",
            )
        })?;
    if size == 0 || size > MAX_OBJECT {
        return Err(Refused::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "That file is too large.",
        ));
    }
    let old = hub.store().object(me.user, &id).map_err(hub::internal)?;
    let version = old.as_ref().map_or(0, |o| o.version);
    if version != was {
        return Ok(moved_on(version));
    }
    if !hub.requests.allow_upload(from, size, Instant::now()) {
        return Err(Refused::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many uploads from your network today. They go on tomorrow.",
        ));
    }
    let room = cloud
        .room(hub.store(), me.user, size, old.map(|o| o.size))
        .map_err(hub::internal)??;

    let name = hub::random_id(24);
    let path = cloud.upload_path(&name);
    let mut leftover = Leftover(Some(path.clone()));
    let written = tokio::time::timeout(UPLOAD_TIME, write(&path, request.into_body(), size)).await;
    match written {
        Ok(Ok(true)) => {}
        Ok(Ok(false)) | Err(_) => {
            return Err(Refused::new(
                StatusCode::BAD_REQUEST,
                "The upload was cut off.",
            ));
        }
        Ok(Err(e)) => return Err(broken("could not write an upload", e)),
    }
    // Letters are not a version: the name only has to be new.
    let kept = format!("{id}-{name}");
    let dir = cloud.person_dir(me.user);
    let to = dir.join(&kept);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| broken("could not make a folder", e))?;
    tokio::fs::rename(&path, &to)
        .await
        .map_err(|e| broken("could not keep an upload", e))?;
    leftover.0 = Some(to);
    // The session is looked at again: the account may have been deleted, or
    // this device signed out, while the file was on its way.
    if hub
        .store()
        .session_user(&me.token)
        .map_err(hub::internal)?
        .is_none_or(|(user, _)| user != me.user)
    {
        return Err(Refused::new(
            StatusCode::UNAUTHORIZED,
            "Your session has ended. Sign in again.",
        ));
    }
    let stored = hub
        .store()
        .put_object(me.user, &id, was, size, &kept)
        .map_err(hub::internal)?;
    drop(room);
    match stored {
        Stored::Changed { version } => Ok(moved_on(version)),
        Stored::Done { old } => {
            leftover.0 = None;
            if let Some(old) = old {
                let _ = tokio::fs::remove_file(cloud.file(me.user, &old)).await;
            }
            let (used, _) = hub.store().usage(me.user).map_err(hub::internal)?;
            Ok(Json(json!({ "version": was + 1, "used": used })).into_response())
        }
    }
}

/// Writes a body of exactly `size` bytes; false if it was another length.
async fn write(path: &std::path::Path, body: Body, size: u64) -> std::io::Result<bool> {
    let mut file = tokio::fs::File::create_new(path).await?;
    let mut stream = body.into_data_stream();
    let mut got = 0u64;
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else {
            return Ok(false);
        };
        got += chunk.len() as u64;
        if got > size {
            return Ok(false);
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    file.sync_all().await?;
    Ok(got == size)
}

async fn delete_file(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(Was { was }): Query<Was>,
) -> Answer {
    let me = session(&hub, &headers)?;
    let cloud = cloud(&hub)?;
    match hub
        .store()
        .delete_object(me.user, &id, was)
        .map_err(hub::internal)?
    {
        // Already gone is as good as deleted.
        Stored::Changed { version: 0 } => {}
        Stored::Changed { version } => return Ok(moved_on(version)),
        Stored::Done { old } => {
            if let Some(old) = old {
                let _ = tokio::fs::remove_file(cloud.file(me.user, &old)).await;
            }
        }
    }
    let (used, _) = hub.store().usage(me.user).map_err(hub::internal)?;
    Ok(Json(json!({ "used": used })).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_address_cannot_use_up_everybodys_downloads() {
        let requests = Requests::default();
        let [one, other] =
            ["192.0.2.1", "192.0.2.2"].map(|a| IpKey::from(a.parse::<std::net::IpAddr>().unwrap()));
        let now = Instant::now();
        assert!(requests.allow_page(one, WEBSITE_A_DAY, now));
        assert!(!requests.allow_page(one, 1, now));
        assert!(requests.allow_page(other, 1, now));
        // It is remembered while the day lasts, and forgotten after it.
        requests.sweep(now + DAY / 2);
        assert!(!requests.allow_page(one, 1, now + DAY / 2));
        assert!(requests.allow_page(one, 1, now + DAY));
        // Answers count too, and then there are no more.
        assert!(requests.allow_answer(other, now));
        requests.answered(other, WEBSITE_A_DAY, now);
        assert!(!requests.allow_answer(other, now));
        assert!(requests.allow_answer(other, now + DAY));
    }
}
