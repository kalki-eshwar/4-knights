//! The live part of the server: who is connected, open seeks and
//! challenges, and games in progress.
//!
//! All of it sits behind one mutex that is never held across an `await`,
//! so each message is handled start to finish before the next. Clocks are
//! enforced by timers that wake when a flag would fall.
//!
//! The database is never used while that mutex is held: finished games are
//! saved (and rated) one at a time on a thread of their own, and reads
//! happen before the mutex is taken.
//!
//! Handling one message does not go through every connection, seek,
//! challenge or game: connections are indexed by account and by the game
//! they watch, seeks, challenges and games held by the accounts in them,
//! and live games by when they started. Building the lobby reads only the
//! newest `LOBBY_SEEKS` seeks and `LOBBY_GAMES` games. What still goes
//! through everything is rare or bounded: the sweep, sending the lobby
//! (once per connection), and the caps on guests, sign-in failures and
//! new-account records, which clear out old entries in one pass once they
//! are passed.
//!
//! The lobby lists the newest open seeks and live games and is sent to
//! everyone signed in and not playing, so changes to it are gathered and
//! sent at most every `LOBBY_EVERY` by a thread of its own, which also
//! forgets finished games and idle guests (see `Hub::sweep`).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak, mpsc};
use std::time::{Duration, Instant};

use axum::extract::ws::Utf8Bytes;
use rand::Rng;
use rand::distr::Alphanumeric;
use sq_rules::{Color, Ending};
use tokio::sync::mpsc::Sender;
use tokio::sync::{Notify, Semaphore};
use tokio::task::AbortHandle;

use crate::cloud::{self, Cloud};
use crate::game::{LiveGame, Player};
use crate::glicko;
use crate::limits::IpKey;
use crate::protocol::{
    Category, ChallengeInfo, ChatLine, ClientMsg, ColorChoice, GameState, LobbyChanges,
    PROTOCOL_VERSION, Profile, RatingChange, RatingInfo, SeekInfo, ServerMsg, TimeControl,
    UserInfo,
};
use crate::restart;
use crate::store::{self, GameRecord, Keys, RatedResult, Store, StoreError, UserId, unix_now};

pub type ConnId = u64;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum AccountId {
    User(UserId),
    /// Guests exist only while the server runs.
    Guest(u64),
}

#[derive(Debug, Clone)]
pub struct Account {
    pub id: AccountId,
    pub name: String,
}

impl Account {
    pub fn is_guest(&self) -> bool {
        matches!(self.id, AccountId::Guest(_))
    }

    pub fn user_id(&self) -> Option<UserId> {
        match self.id {
            AccountId::User(id) => Some(id),
            AccountId::Guest(_) => None,
        }
    }
}

pub struct Config {
    /// Shown to clients and written as the PGN `Site`.
    pub name: String,
    /// Time each side has for their first move before the game is aborted.
    pub first_move: Duration,
    /// How long finished games stay in memory for rematches and late
    /// viewers. They are in the database either way.
    pub keep_finished: Duration,
    /// Connections beyond this are turned away.
    pub max_connections: usize,
    /// Connections from one address (an IPv4 address or an IPv6 /64).
    /// Generous, as many phones can share one address behind a carrier's
    /// NAT.
    pub max_per_address: usize,
    /// New accounts from one address in an hour.
    pub accounts_per_hour: usize,
    /// Take the client's address from `X-Forwarded-For` / `X-Real-IP`.
    /// Only for a server behind a reverse proxy that sets them.
    pub trust_proxy: bool,
    /// Guests who are neither online nor in a game still held in memory
    /// (see `keep_finished`) are forgotten once they have been away this
    /// long; their session then ends.
    pub guest_idle: Duration,
    /// How often finished games, idle guests and other leftovers are
    /// cleared out.
    pub sweep_every: Duration,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            name: crate::PRODUCT_NAME.into(),
            first_move: Duration::from_secs(30),
            keep_finished: Duration::from_secs(15 * 60),
            max_connections: 10_000,
            max_per_address: 50,
            // Phone networks and schools put many people behind one address.
            accounts_per_hour: 30,
            trust_proxy: false,
            guest_idle: Duration::from_secs(3600),
            sweep_every: Duration::from_secs(30),
        }
    }
}

const MAX_SEEKS: usize = 3;
/// Open seeks the server holds, in all. Only the newest `LOBBY_SEEKS` are
/// listed to everyone; each player with older ones is sent a lobby of
/// their own (see `State::lobby_for`), so this bounds how many such copies
/// go out with each update.
const MAX_OPEN_SEEKS: usize = 1_000;
/// How long after a game ends its players may still be waiting for the
/// result (see `State::at_board`) before the sweep gives up on it.
const RESULT_WAIT: Duration = Duration::from_secs(60);
const MAX_CHALLENGES: usize = 5;
const MAX_CHAT: usize = 300;
const RECENT_GAMES: u32 = 20;
/// Guests are forgotten (oldest first, never while online or in a game
/// held in memory) once there are more than this, even before they have
/// been idle for `Config::guest_idle`.
const MAX_GUESTS: usize = 50_000;
/// The lobby goes out at most this often: a burst of sign-ins or game
/// starts is sent as one update.
pub const LOBBY_EVERY: Duration = Duration::from_millis(500);
/// Lobby updates sent per second, in bytes summed over every connection,
/// at most: with many players online the lobby goes out less often than
/// `LOBBY_EVERY`. A connection gets the lobby whole once and then what
/// changed (`ServerMsg::LobbyChanges`), usually a few hundred bytes; even
/// at the limit a whole month of it stays under what small servers may
/// send for nothing (10 TB).
const LOBBY_BYTES_PER_SEC: f64 = 2.5 * 1024.0 * 1024.0;
/// The same for apps up to 0.19, which only understand the lobby whole: a
/// full one is about 50 KB.
const OLD_LOBBY_BYTES_PER_SEC: f64 = 2.0 * 1024.0 * 1024.0;
/// What changed goes out at least this often all the same. When very many
/// arrive at once, as after a restart, the changes are as long as the lobby:
/// paid off at the rate above, they would keep new seeks from everybody for
/// a minute and more, and grow all the while.
const LOBBY_AT_LEAST: Duration = Duration::from_secs(5);
/// Once the month's traffic is used up the lobby goes out only this often.
const LOBBY_WHEN_USED_UP: Duration = Duration::from_secs(30);
/// What sending one message costs besides its text: encryption and
/// packets around it.
pub(crate) const MESSAGE_OVERHEAD: usize = 100;
/// Live games listed in the lobby: the ones started last. A list of every
/// game would make each update (to every connection) grow with the number
/// of games. Players are not sent the lobby during their own game, so
/// none needs to find their game in it.
pub const LOBBY_GAMES: usize = 100;
/// Open seeks listed in the lobby: the newest. A player whose own seeks
/// are older is sent a lobby of their own, with those added, so they can
/// still see and cancel them; `MAX_OPEN_SEEKS` bounds how many such
/// players there are.
pub const LOBBY_SEEKS: usize = 200;
/// Wrong passwords allowed for one name from one address before sign-in for
/// it from there pauses. Counted per address, so that guessing at a name
/// does not keep its owner out.
const LOGIN_TRIES: u32 = 5;
/// Wrong passwords allowed from one address, whatever the names.
const LOGIN_TRIES_ADDRESS: u32 = 30;
/// Wrong passwords allowed for one name from all addresses together: a
/// limit on guessing from many at once.
const LOGIN_TRIES_NAME: u32 = 100;
const LOGIN_PAUSE: Duration = Duration::from_secs(10 * 60);
/// Password hashes computed at once; each takes about 19 MiB.
const HASHING_AT_ONCE: usize = 4;

/// The newest lobby not yet written to one connection. Lobbies are not
/// queued with the connection's other messages: a newer one replaces one
/// still waiting, so a client on a slow link has at most one lobby
/// waiting and its moves never queue behind old ones. The writer sends
/// it once everything queued before has gone (see `next_out` in `lib.rs`).
///
/// A connection that understands changes gets those instead of the whole
/// lobby, unless it has missed some.
#[derive(Default)]
pub struct LatestLobby {
    /// Whether the app at the other end understands changes.
    changes: bool,
    waiting: Mutex<Waiting>,
    ready: Notify,
}

#[derive(Default)]
struct Waiting {
    /// One whole lobby, or changes, or one and then the other.
    texts: VecDeque<Utf8Bytes>,
    /// Whether what was sent and what waits add up to the lobby as last
    /// broadcast, so that changes to that can follow.
    up_to_date: bool,
}

impl LatestLobby {
    pub fn new(changes: bool) -> LatestLobby {
        LatestLobby {
            changes,
            ..LatestLobby::default()
        }
    }

    pub(crate) fn put(&self, text: Utf8Bytes) {
        let mut w = self.waiting();
        w.texts.clear();
        w.texts.push_back(text);
        w.up_to_date = true;
        drop(w);
        self.ready.notify_one();
    }

    /// Puts what changed, or the lobby as it is now for a connection that
    /// has missed changes or is falling behind. Returns the bytes added.
    fn put_change(&self, change: &Utf8Bytes, whole: impl FnOnce() -> Utf8Bytes) -> usize {
        let mut w = self.waiting();
        if w.up_to_date && w.texts.len() < 8 {
            w.texts.push_back(change.clone());
            drop(w);
            self.ready.notify_one();
            return change.len();
        }
        drop(w);
        let whole = whole();
        let len = whole.len();
        self.put(whole);
        len
    }

    /// The whole lobby has gone out another way.
    fn sent(&self) {
        let mut w = self.waiting();
        w.texts.clear();
        w.up_to_date = true;
    }

    /// Drops what waits. The next lobby is a whole one.
    fn clear(&self) {
        *self.waiting() = Waiting::default();
    }

    /// Takes the lobby waiting, if there is one.
    pub fn take(&self) -> Option<Utf8Bytes> {
        let mut w = self.waiting();
        let text = w.texts.pop_front();
        if !w.texts.is_empty() {
            self.ready.notify_one();
        }
        text
    }

    /// Completes when a lobby may be waiting (one put since the last
    /// time this completed). Check with [`take`](LatestLobby::take).
    pub async fn ready(&self) {
        self.ready.notified().await;
    }

    fn waiting(&self) -> MutexGuard<'_, Waiting> {
        self.waiting.lock().unwrap_or_else(|e| e.into_inner())
    }
}

struct Conn {
    /// Bounded: a client that stops reading is dropped (see `kick`) rather
    /// than queueing messages forever.
    tx: Sender<Utf8Bytes>,
    kick: Arc<Notify>,
    /// The lobby, apart from the queue. Text shared by many connections
    /// (the lobby) is one buffer, not a copy each.
    lobby: Arc<LatestLobby>,
    from: IpKey,
    account: Option<Account>,
    token: Option<String>,
    watching: HashSet<String>,
}

impl Conn {
    fn push(&self, text: Utf8Bytes) {
        if self.tx.try_send(text).is_err() {
            self.kick.notify_one();
        }
    }
}

/// An account with at least one connection signed in.
struct Online {
    account: Account,
    conns: Vec<ConnId>,
}

struct Guest {
    account: Account,
    /// Last sign-in or sign-out.
    seen: Instant,
}

/// The seeks and games a lobby lists.
#[derive(Default)]
struct Shown {
    seeks: BTreeSet<u64>,
    games: BTreeSet<String>,
}

/// The lobby as sent to everyone.
#[derive(Default)]
struct Lobby {
    text: Utf8Bytes,
    /// Seeks with a smaller id are not listed (there are more than
    /// `LOBBY_SEEKS`).
    listed_from: u64,
}

/// How every lobby message starts, up to the first seek listed. A player
/// with seeks too old to be listed gets the shared text with theirs put
/// in here (see `State::lobby_for`).
const LOBBY_HEAD: &str = r#"{"t":"lobby","seeks":["#;
/// What comes before the last thing in it, the number of people online.
const ONLINE: &str = r#","online":"#;

struct Seek {
    id: u64,
    by: Account,
    rating: Option<i32>,
    time: TimeControl,
    rated: bool,
    color: ColorChoice,
}

impl Seek {
    fn info(&self) -> SeekInfo {
        SeekInfo {
            id: self.id,
            by: self.by.name.clone(),
            rating: self.rating,
            time: self.time,
            category: self.time.category(),
            rated: self.rated,
            color: self.color,
        }
    }
}

struct Challenge {
    id: u64,
    from: Account,
    to: Account,
    time: TimeControl,
    rated: bool,
    color: ColorChoice,
    rematch_of: Option<String>,
}

impl Challenge {
    fn info(&self) -> ChallengeInfo {
        ChallengeInfo {
            id: self.id,
            from: self.from.name.clone(),
            to: self.to.name.clone(),
            time: self.time,
            category: self.time.category(),
            rated: self.rated,
            color: self.color,
            rematch_of: self.rematch_of.clone(),
        }
    }
}

#[derive(Default)]
struct State {
    conns: HashMap<ConnId, Conn>,
    /// Accounts signed in, with their connections.
    online: HashMap<AccountId, Online>,
    /// The same accounts by lower-case name.
    online_names: HashMap<String, AccountId>,
    /// Connections watching each game.
    watchers: HashMap<String, HashSet<ConnId>>,
    /// Guest session tokens.
    guests: HashMap<String, Guest>,
    /// Names of the guests in `guests`.
    guest_names: HashSet<String>,
    /// By id, which grows: oldest first.
    seeks: BTreeMap<u64, Seek>,
    /// The ids of each account's seeks, oldest first (at most
    /// `MAX_SEEKS`).
    seek_ids: HashMap<AccountId, Vec<u64>>,
    challenges: BTreeMap<u64, Challenge>,
    /// The ids of the challenges to or from each account.
    challenge_ids: HashMap<AccountId, Vec<u64>>,
    games: HashMap<String, LiveGame>,
    /// The games in `games` each account plays in.
    game_ids: HashMap<AccountId, Vec<String>>,
    /// The games in `games` not over yet, by when they started.
    live: BTreeSet<(Instant, String)>,
    /// The game each player is in, from its start until its result has
    /// been sent (see `Hub::announce_end`): the player is at the board, and
    /// is not sent the lobby. The game may have ended; see `in_game`.
    playing: HashMap<AccountId, String>,
    /// The one pending clock or first-move timer of each game.
    timers: HashMap<String, AbortHandle>,
    /// Wrong passwords: how many, and the last.
    login_failures: HashMap<Guessing, (u32, Instant)>,
    /// Ratings of users who are online or in a game held in memory, so
    /// seeks and new games can show them without asking the database.
    ratings: HashMap<(UserId, Category), glicko::Rating>,
    /// When accounts were made, per address, within the last hour.
    new_accounts: HashMap<IpKey, VecDeque<Instant>>,
    next_id: u64,
    /// What the lobby last sent as changes listed.
    shown: Shown,
    /// That lobby whole. Whoever comes in before the next changes gets
    /// this one, so that those fit.
    shown_lobby: Lobby,
    /// Seeks and games gone since then, listed or not: somebody who signed
    /// in meanwhile may have been sent them.
    gone: Shown,
    /// Seeks from this number on were made since then.
    shown_until: u64,
    /// Whether the lobby has changed since.
    lobby_dirty: bool,
    /// When the server restarts, in seconds since 1970, if that was announced.
    restart: Option<i64>,
    /// Wakes the thread that sends the lobby.
    lobby_wake: Option<mpsc::SyncSender<()>>,
}

/// What wrong passwords are counted by. The names are valid ones (see
/// `check_name`), so an entry is small.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Guessing {
    /// A lower-cased name, from an address.
    NameFrom(String, IpKey),
    /// Any name, from an address.
    From(IpKey),
    /// A lower-cased name, from anywhere.
    Name(String),
}

impl Guessing {
    fn limit(&self) -> u32 {
        match self {
            Guessing::NameFrom(..) => LOGIN_TRIES,
            Guessing::From(_) => LOGIN_TRIES_ADDRESS,
            Guessing::Name(_) => LOGIN_TRIES_NAME,
        }
    }
}

/// Somebody whose app has not asked for anything this long is not here.
const HERE: Duration = Duration::from_secs(6 * 60);

/// Whether somebody is here.
#[derive(Debug, Clone, Default)]
pub(crate) struct Presence {
    /// The app is open.
    pub here: bool,
    /// It is connected for online play, so they can be challenged.
    pub ready: bool,
    /// The game they are playing.
    pub game: Option<String>,
}

/// How much the server holds, for tests and monitoring.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Counts {
    pub connections: usize,
    pub online: usize,
    pub guests: usize,
    pub games: usize,
    pub live_games: usize,
    pub timers: usize,
    pub seeks: usize,
    pub challenges: usize,
    pub watched_games: usize,
    pub ratings: usize,
}

/// Connections let in: in all, and per address.
#[derive(Default)]
struct Admitted {
    total: usize,
    per_address: HashMap<IpKey, usize>,
}

/// Why a connection was turned away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    Full,
    TooManyFromAddress,
}

impl Refusal {
    pub fn message(self) -> &'static str {
        match self {
            Refusal::Full => "The server is full. Try again soon.\n",
            Refusal::TooManyFromAddress => {
                "Too many connections from your network. Close some and try again.\n"
            }
        }
    }
}

/// A connection's place on the server, held for as long as it is open.
pub struct Slot {
    hub: Arc<Hub>,
    from: IpKey,
}

impl Slot {
    pub fn from(&self) -> IpKey {
        self.from
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut admitted = self.hub.admitted();
        admitted.total = admitted.total.saturating_sub(1);
        if let Some(n) = admitted.per_address.get_mut(&self.from) {
            *n -= 1;
            if *n == 0 {
                admitted.per_address.remove(&self.from);
            }
        }
    }
}

const ACCOUNT_WINDOW: Duration = Duration::from_secs(3600);

fn to_json(msg: &ServerMsg) -> Utf8Bytes {
    serde_json::to_string(msg)
        .expect("server messages always serialise")
        .into()
}

/// The lobby message `shared` with `own` put before the seeks it lists:
/// a copy rather than encoding the whole lobby again. None if `shared`
/// does not start with `LOBBY_HEAD`.
fn with_seeks(shared: &str, own: &[&Seek]) -> Option<String> {
    let rest = shared.strip_prefix(LOBBY_HEAD)?;
    let mut text = String::with_capacity(shared.len() + 160 * own.len());
    text.push_str(LOBBY_HEAD);
    for seek in own {
        text.push_str(&serde_json::to_string(&seek.info()).ok()?);
        text.push(',');
    }
    if rest.starts_with(']') {
        text.pop();
    }
    text.push_str(rest);
    Some(text)
}

fn restart_message(at: Option<i64>) -> ServerMsg {
    ServerMsg::Restart {
        in_seconds: at.map(|at| (at - unix_now()).max(0)),
    }
}

const WRONG_PASSWORD: &str = "Wrong name or password.";
const OLD_APP: &str = "This needs a newer version of 4Knights. Update the app and try again.";

const NOT_SIGNED_IN: &str = "Sign in or play as a guest first.";

impl State {
    /// Refuses a game that could not be finished before the server restarts.
    fn time_for(&self, time: TimeControl) -> Reply {
        let left = self.restart.map(|at| at - unix_now());
        restart::too_late(left, time).map_or(Ok(()), Err)
    }

    /// Counts one more wrong password in each of `by`, or refuses (counting
    /// nothing) if one of them has reached its limit.
    fn count_guess(&mut self, by: &[Guessing], now: Instant) -> Reply {
        let tries = |st: &State, g: &Guessing| match st.login_failures.get(g) {
            Some((n, at)) if now.duration_since(*at) < LOGIN_PAUSE => *n,
            _ => 0,
        };
        if let Some(full) = by.iter().find(|g| tries(self, g) >= g.limit()) {
            return Err(match full {
                Guessing::From(_) => {
                    "Too many wrong passwords from your network. Try again in a few minutes."
                }
                _ => "Too many wrong passwords for that name. Try again in a few minutes.",
            }
            .into());
        }
        for g in by {
            let n = tries(self, g);
            self.login_failures.insert(g.clone(), (n + 1, now));
        }
        Ok(())
    }

    /// Takes back what [`count_guess`](State::count_guess) counted for a
    /// password that was right. Wrong ones for that name from that address
    /// are forgotten; the wider counts keep the other guesses, or signing in
    /// to an account of one's own would clear them.
    fn right_password(&mut self, by: &[Guessing]) {
        for g in by {
            if let Guessing::NameFrom(..) = g {
                self.login_failures.remove(g);
            } else if let Some((n, _)) = self.login_failures.get_mut(g) {
                *n = n.saturating_sub(1);
                if *n == 0 {
                    self.login_failures.remove(g);
                }
            }
        }
    }

    fn next_id(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id
    }

    fn send(&self, conn: ConnId, msg: &ServerMsg) {
        if let Some(c) = self.conns.get(&conn) {
            c.push(to_json(msg));
        }
    }

    fn conns_of(&self, id: &AccountId) -> &[ConnId] {
        self.online.get(id).map_or(&[], |o| o.conns.as_slice())
    }

    fn send_account(&self, id: &AccountId, msg: &ServerMsg) {
        let conns = self.conns_of(id);
        if conns.is_empty() {
            return;
        }
        let text = to_json(msg);
        for conn in conns {
            if let Some(c) = self.conns.get(conn) {
                c.push(text.clone());
            }
        }
    }

    /// Sends to both players, and to spectators unless `players_only`.
    fn send_game(&self, game_id: &str, msg: &ServerMsg, players_only: bool) {
        let Some(game) = self.games.get(game_id) else {
            return;
        };
        let mut to: Vec<ConnId> = game
            .players
            .iter()
            .flat_map(|p| self.conns_of(&p.account.id).iter().copied())
            .collect();
        if !players_only && let Some(watchers) = self.watchers.get(game_id) {
            to.extend(watchers.iter().copied());
            // A player may watch their own game too: one copy each.
            to.sort_unstable();
            to.dedup();
        }
        if to.is_empty() {
            return;
        }
        let text = to_json(msg);
        for conn in to {
            if let Some(c) = self.conns.get(&conn) {
                c.push(text.clone());
            }
        }
    }

    fn is_online(&self, id: &AccountId) -> bool {
        self.online.contains_key(id)
    }

    fn find_online(&self, name: &str) -> Option<Account> {
        let id = self.online_names.get(&name.to_ascii_lowercase())?;
        self.online.get(id).map(|o| o.account.clone())
    }

    /// Attaches `account` to a connection, keeping the indexes by account
    /// and name in step. Returns the account it had before.
    fn attach(&mut self, conn: ConnId, account: Account) -> Option<Account> {
        let c = self.conns.get_mut(&conn)?;
        let previous = c.account.replace(account.clone());
        if let Some(previous) = &previous {
            self.unlist(conn, &previous.id);
        }
        self.online_names
            .insert(account.name.to_ascii_lowercase(), account.id.clone());
        let online = self.online.entry(account.id.clone()).or_insert(Online {
            account,
            conns: Vec::new(),
        });
        if !online.conns.contains(&conn) {
            online.conns.push(conn);
        }
        previous
    }

    /// Takes the account off a connection (signing it out).
    fn detach(&mut self, conn: ConnId) -> Option<Account> {
        let c = self.conns.get_mut(&conn)?;
        let account = c.account.take()?;
        // A lobby still waiting is not for a connection signed out.
        c.lobby.clear();
        self.unlist(conn, &account.id);
        Some(account)
    }

    /// Whether `conn` is still signed in as `id`. A message is read, and
    /// who sent it looked up, before the lock is taken to act on it;
    /// another connection with the same session may sign out in between.
    fn signed_in_as(&self, conn: ConnId, id: &AccountId) -> bool {
        self.conns
            .get(&conn)
            .and_then(|c| c.account.as_ref())
            .is_some_and(|a| &a.id == id)
    }

    fn unlist(&mut self, conn: ConnId, id: &AccountId) {
        let Some(online) = self.online.get_mut(id) else {
            return;
        };
        online.conns.retain(|&c| c != conn);
        if online.conns.is_empty() {
            let name = online.account.name.to_ascii_lowercase();
            self.online.remove(id);
            if self.online_names.get(&name) == Some(id) {
                self.online_names.remove(&name);
            }
        }
    }

    /// Whether the account is playing a game that has not ended.
    fn in_game(&self, id: &AccountId) -> bool {
        self.playing
            .get(id)
            .and_then(|game| self.games.get(game))
            .is_some_and(|g| !g.is_over() && g.side_of(id).is_some())
    }

    /// Whether the account is at the board: in a game, or one whose result
    /// has not been sent yet. The app shows only the board then, and the
    /// lobby (50 KB) would hold up their moves or result on a slow link, so
    /// they are not sent it until the result has gone (see
    /// `Hub::announce_end`).
    fn at_board(&self, id: &AccountId) -> bool {
        self.playing.contains_key(id)
    }

    /// Drops the lobby waiting for each connection of `id`.
    fn clear_lobby_of(&self, id: &AccountId) {
        for conn in self.conns_of(id) {
            if let Some(c) = self.conns.get(conn) {
                c.lobby.clear();
            }
        }
    }

    fn unwatch(&mut self, conn: ConnId, game: &str) {
        if let Some(c) = self.conns.get_mut(&conn) {
            c.watching.remove(game);
        }
        if let Some(set) = self.watchers.get_mut(game) {
            set.remove(&conn);
            if set.is_empty() {
                self.watchers.remove(game);
            }
        }
    }

    fn insert_guest(&mut self, token: String, guest: Guest) {
        // The old name goes before the new one is taken: the same guest
        // put back under its own token keeps its name listed.
        if let Some(old) = self.guests.remove(&token) {
            self.guest_names.remove(&old.account.name);
        }
        self.guest_names.insert(guest.account.name.clone());
        self.guests.insert(token, guest);
    }

    fn remove_guest(&mut self, token: &str) {
        if let Some(g) = self.guests.remove(token) {
            self.guest_names.remove(&g.account.name);
        }
    }

    // ---- Indexes: every change to seeks, challenges and games held goes
    // through these, so the lists by account stay in step. ----

    fn add_seek(&mut self, seek: Seek) {
        self.seek_ids
            .entry(seek.by.id.clone())
            .or_default()
            .push(seek.id);
        self.seeks.insert(seek.id, seek);
    }

    fn remove_seek(&mut self, id: u64) -> Option<Seek> {
        let seek = self.seeks.remove(&id)?;
        self.gone.seeks.insert(id);
        if let Some(ids) = self.seek_ids.get_mut(&seek.by.id) {
            ids.retain(|&s| s != id);
            if ids.is_empty() {
                self.seek_ids.remove(&seek.by.id);
            }
        }
        Some(seek)
    }

    /// Withdraws every seek of `id`. Returns whether there were any.
    fn remove_seeks_of(&mut self, id: &AccountId) -> bool {
        let Some(ids) = self.seek_ids.remove(id) else {
            return false;
        };
        for seek in ids {
            self.seeks.remove(&seek);
            self.gone.seeks.insert(seek);
        }
        true
    }

    fn add_challenge(&mut self, challenge: Challenge) {
        let (from, to) = (&challenge.from.id, &challenge.to.id);
        self.challenge_ids
            .entry(from.clone())
            .or_default()
            .push(challenge.id);
        if to != from {
            self.challenge_ids
                .entry(to.clone())
                .or_default()
                .push(challenge.id);
        }
        self.challenges.insert(challenge.id, challenge);
    }

    fn remove_challenge(&mut self, id: u64) -> Option<Challenge> {
        let challenge = self.challenges.remove(&id)?;
        for account in [&challenge.from.id, &challenge.to.id] {
            if let Some(ids) = self.challenge_ids.get_mut(account) {
                ids.retain(|&c| c != id);
                if ids.is_empty() {
                    self.challenge_ids.remove(account);
                }
            }
        }
        Some(challenge)
    }

    /// The challenges to or from `id`.
    fn challenges_of(&self, id: &AccountId) -> impl Iterator<Item = &Challenge> {
        self.challenge_ids
            .get(id)
            .into_iter()
            .flatten()
            .filter_map(|c| self.challenges.get(c))
    }

    fn add_game(&mut self, game: LiveGame) {
        for p in &game.players {
            let ids = self.game_ids.entry(p.account.id.clone()).or_default();
            if !ids.contains(&game.id) {
                ids.push(game.id.clone());
            }
        }
        if !game.is_over() {
            self.live.insert((game.started, game.id.clone()));
        }
        self.games.insert(game.id.clone(), game);
    }

    /// Takes a game that has ended off the list of live games.
    fn game_over(&mut self, id: &str) {
        if let Some(game) = self.games.get(id)
            && self.live.remove(&(game.started, id.to_owned()))
        {
            self.gone.games.insert(id.to_owned());
        }
    }

    fn remove_game(&mut self, id: &str) -> Option<LiveGame> {
        let game = self.games.remove(id)?;
        if self.live.remove(&(game.started, id.to_owned())) {
            self.gone.games.insert(id.to_owned());
        }
        for p in &game.players {
            if let Some(ids) = self.game_ids.get_mut(&p.account.id) {
                ids.retain(|g| g != id);
                if ids.is_empty() {
                    self.game_ids.remove(&p.account.id);
                }
            }
        }
        Some(game)
    }

    /// Checks that the indexes match what they index. Goes through
    /// everything: for tests (see `Hub::counts`).
    #[cfg(debug_assertions)]
    fn check_indexes(&self) {
        let mut n = 0;
        for (account, ids) in &self.seek_ids {
            assert!(!ids.is_empty() && ids.is_sorted(), "{account:?}: {ids:?}");
            for id in ids {
                assert_eq!(&self.seeks[id].by.id, account);
                n += 1;
            }
        }
        assert_eq!(n, self.seeks.len(), "seeks missing from seek_ids");
        let mut n = 0;
        for (account, ids) in &self.challenge_ids {
            assert!(!ids.is_empty());
            for id in ids {
                let c = &self.challenges[id];
                assert!(&c.from.id == account || &c.to.id == account);
                n += 1;
            }
        }
        let listed: usize = self
            .challenges
            .values()
            .map(|c| if c.from.id == c.to.id { 1 } else { 2 })
            .sum();
        assert_eq!(n, listed, "challenges missing from challenge_ids");
        let mut n = 0;
        for (account, ids) in &self.game_ids {
            assert!(!ids.is_empty());
            for id in ids {
                assert!(self.games[id].side_of(account).is_some());
                n += 1;
            }
        }
        let listed: usize = self
            .games
            .values()
            .map(|g| {
                if g.players[0].account.id == g.players[1].account.id {
                    1
                } else {
                    2
                }
            })
            .sum();
        assert_eq!(n, listed, "games missing from game_ids");
        let live: BTreeSet<(Instant, String)> = self
            .games
            .values()
            .filter(|g| !g.is_over())
            .map(|g| (g.started, g.id.clone()))
            .collect();
        assert_eq!(live, self.live, "live games");
    }

    // ---- The lobby ----

    /// The lobby with `own` (seeks too old to be listed) added before the
    /// seeks everyone sees: the newest `LOBBY_SEEKS` seeks, oldest first,
    /// and the `LOBBY_GAMES` games started last, by id.
    fn lobby_msg(&self, own: &[&Seek]) -> ServerMsg {
        let mut seeks: Vec<SeekInfo> = self
            .seeks
            .values()
            .rev()
            .take(LOBBY_SEEKS)
            .map(Seek::info)
            .collect();
        seeks.extend(own.iter().rev().map(|s| s.info()));
        seeks.reverse();
        let mut games: Vec<_> = self
            .live
            .iter()
            .rev()
            .take(LOBBY_GAMES)
            .filter_map(|(_, id)| self.games.get(id))
            .map(LiveGame::info)
            .collect();
        games.sort_by(|a, b| a.id.cmp(&b.id));
        ServerMsg::Lobby {
            seeks,
            games,
            online: self.online.len(),
        }
    }

    /// The lobby as sent to everyone, encoded once.
    fn lobby(&self) -> Lobby {
        // With fewer seeks than that, every one is listed.
        let listed_from = self
            .seeks
            .keys()
            .rev()
            .nth(LOBBY_SEEKS - 1)
            .copied()
            .unwrap_or(0);
        Lobby {
            text: to_json(&self.lobby_msg(&[])),
            listed_from,
        }
    }

    /// The lobby for the account `id`: the shared one, with the account's
    /// own seeks added if they are too old to be listed in it.
    fn lobby_for(&self, lobby: &Lobby, id: &AccountId) -> Utf8Bytes {
        let own: Vec<&Seek> = self
            .seek_ids
            .get(id)
            .into_iter()
            .flatten()
            .filter(|&&s| s < lobby.listed_from)
            .filter_map(|s| self.seeks.get(s))
            .collect();
        if own.is_empty() {
            return lobby.text.clone();
        }
        match with_seeks(lobby.text.as_str(), &own) {
            Some(text) => text.into(),
            None => to_json(&self.lobby_msg(&own)),
        }
    }

    /// The lobby for one connection of `id` that has none or an old one.
    fn lobby_now(&self, id: &AccountId, conn: &Conn) -> Utf8Bytes {
        if !conn.lobby.changes || self.shown_lobby.text.is_empty() {
            return self.lobby_for(&self.lobby(), id);
        }
        let text = self.lobby_for(&self.shown_lobby, id);
        // How many are online now, them included.
        match text.rsplit_once(ONLINE) {
            Some((before, _)) => format!("{before}{ONLINE}{}}}", self.online.len()).into(),
            None => text,
        }
    }

    /// Notes that the lobby changed. It goes out to everyone signed in
    /// within `LOBBY_EVERY`, together with any other change made by then
    /// (see `Hub::housekeeping`). Without the sending thread (no hub), it
    /// goes out at once.
    fn broadcast_lobby(&mut self) {
        self.lobby_dirty = true;
        match &self.lobby_wake {
            // Full means a wake-up is already on its way.
            Some(wake) => {
                let _ = wake.try_send(());
            }
            None => self.send_lobby(),
        }
    }

    /// Sends the lobby to everybody now.
    fn send_lobby(&mut self) {
        self.lobby_dirty = false;
        self.send_lobby_whole();
        self.send_lobby_changes(true);
    }

    /// Sends the lobby to every connection signed in that only understands
    /// it whole, except players at the board (see `at_board`): written once
    /// and shared, apart from players with seeks too old to be listed.
    /// Returns the bytes sent, summed over the connections.
    fn send_lobby_whole(&self) -> usize {
        let mut lobby = None;
        let mut sent = 0;
        for (id, online) in &self.online {
            let mut own = None;
            for c in online.conns.iter().filter_map(|c| self.conns.get(c)) {
                if c.lobby.changes || self.at_board(id) {
                    continue;
                }
                let lobby = lobby.get_or_insert_with(|| self.lobby());
                let text = own.get_or_insert_with(|| self.lobby_for(lobby, id));
                c.lobby.put(text.clone());
                sent += text.len() + MESSAGE_OVERHEAD;
            }
        }
        sent
    }

    /// Sends what changed in the lobby since the last time to every
    /// connection signed in that understands that, except players at the
    /// board, who are sent it whole afterwards. Returns the bytes sent,
    /// summed over the connections. If only the number of people online
    /// changed that can wait: without `all` nothing is sent then (None).
    fn send_lobby_changes(&mut self, all: bool) -> Option<usize> {
        let now = Shown {
            seeks: self.seeks.keys().rev().take(LOBBY_SEEKS).copied().collect(),
            games: self
                .live
                .iter()
                .rev()
                .take(LOBBY_GAMES)
                .map(|(_, id)| id.clone())
                .collect(),
        };
        let gone = &self.gone;
        let was = &self.shown;
        let changes = LobbyChanges {
            seeks: now
                .seeks
                .difference(&was.seeks)
                .filter_map(|id| self.seeks.get(id))
                .map(Seek::info)
                .collect(),
            seeks_gone: gone.seeks.iter().copied().collect(),
            seeks_unlisted: was
                .seeks
                .iter()
                .filter(|id| !now.seeks.contains(id) && !gone.seeks.contains(id))
                .copied()
                .collect(),
            games: now
                .games
                .difference(&was.games)
                .filter_map(|id| self.games.get(id))
                .map(LiveGame::info)
                .collect(),
            games_gone: was
                .games
                .difference(&now.games)
                .chain(gone.games.difference(&was.games))
                .cloned()
                .collect(),
            online: self.online.len(),
        };
        if !all && changes.only_online() {
            return None;
        }
        // Seeks made since the last time that are already too old to be
        // listed: whoever made them needs the lobby whole to see them.
        let listed_from = now.seeks.first().copied().unwrap_or(u64::MAX);
        for (_, seek) in self
            .seeks
            .range(self.shown_until.min(listed_from)..listed_from)
        {
            self.clear_lobby_of(&seek.by.id);
        }
        self.shown_until = self.seeks.keys().next_back().map_or(0, |id| id + 1);
        self.shown = now;
        self.shown_lobby = self.lobby();
        self.gone = Shown::default();
        let change = to_json(&ServerMsg::LobbyChanges(changes));
        let mut sent = 0;
        for (id, online) in &self.online {
            let at_board = self.at_board(id);
            for c in online.conns.iter().filter_map(|c| self.conns.get(c)) {
                if !c.lobby.changes {
                    continue;
                }
                if at_board {
                    c.lobby.clear();
                    continue;
                }
                sent += MESSAGE_OVERHEAD
                    + c.lobby
                        .put_change(&change, || self.lobby_for(&self.shown_lobby, id));
            }
        }
        Some(sent)
    }

    /// Withdraws every challenge to or from `id`, telling the other side.
    fn drop_challenges_of(&mut self, id: &AccountId, reason: &str) {
        let Some(gone) = self.challenge_ids.get(id).cloned() else {
            return;
        };
        for cid in gone {
            if let Some(ch) = self.remove_challenge(cid) {
                let msg = ServerMsg::ChallengeGone {
                    id: cid,
                    reason: reason.to_owned(),
                };
                self.send_account(&ch.from.id, &msg);
                self.send_account(&ch.to.id, &msg);
            }
        }
    }

    fn account_online(&self, id: &AccountId) -> Option<Account> {
        self.online.get(id).map(|o| o.account.clone())
    }

    /// Forgets guests who have been away for `idle`, and if there are
    /// still more than `MAX_GUESTS`, the ones away longest. Guests online
    /// are kept, and so are guests in a game still held in memory, playing
    /// or finished: one away through a long game can come back to learn
    /// the result, as they could from a short one.
    fn purge_guests(&mut self, now: Instant, idle: Duration) {
        let kept = |st: &State, g: &Guest| {
            st.is_online(&g.account.id) || st.game_ids.contains_key(&g.account.id)
        };
        let gone: Vec<String> = self
            .guests
            .iter()
            .filter(|(_, g)| now.duration_since(g.seen) >= idle && !kept(self, g))
            .map(|(t, _)| t.clone())
            .collect();
        for token in gone {
            self.remove_guest(&token);
        }
        let excess = self.guests.len().saturating_sub(MAX_GUESTS * 9 / 10);
        if self.guests.len() > MAX_GUESTS && excess > 0 {
            let mut old: Vec<(Instant, String)> = self
                .guests
                .iter()
                .filter(|(_, g)| !kept(self, g))
                .map(|(t, g)| (g.seen, t.clone()))
                .collect();
            old.sort();
            for (_, token) in old.into_iter().take(excess) {
                self.remove_guest(&token);
            }
        }
    }

    /// Clears what an account leaves behind once its last connection is
    /// gone: seeks and challenges. Games carry on; the clock decides them.
    fn after_leave(&mut self, account: &Account) {
        if self.is_online(&account.id) {
            return;
        }
        self.remove_seeks_of(&account.id);
        self.drop_challenges_of(&account.id, &format!("{} went offline", account.name));
        self.forget_ratings_if_idle(&account.id);
    }

    /// Clears up after accounts that left but still have seeks or
    /// challenges, as `after_leave` does. The messages that make them
    /// check that the sender is still signed in, so this is only a safety
    /// net.
    fn drop_offline_leftovers(&mut self) {
        let mut gone: HashMap<AccountId, Account> = HashMap::new();
        for (id, seeks) in &self.seek_ids {
            if !self.is_online(id)
                && let Some(seek) = seeks.first().and_then(|s| self.seeks.get(s))
            {
                gone.insert(id.clone(), seek.by.clone());
            }
        }
        for (id, challenges) in &self.challenge_ids {
            if !self.is_online(id)
                && let Some(c) = challenges.first().and_then(|c| self.challenges.get(c))
            {
                let account = if &c.from.id == id { &c.from } else { &c.to };
                gone.insert(id.clone(), account.clone());
            }
        }
        if gone.is_empty() {
            return;
        }
        for account in gone.values() {
            self.after_leave(account);
        }
        self.broadcast_lobby();
    }

    /// A user's rating in a category, as last loaded or changed.
    fn rating(&self, user: UserId, category: Category) -> glicko::Rating {
        self.ratings
            .get(&(user, category))
            .copied()
            .unwrap_or_default()
    }

    /// Drops the cached ratings of a user who is neither online nor in a
    /// game still held in memory.
    fn forget_ratings_if_idle(&mut self, id: &AccountId) {
        let AccountId::User(user) = *id else {
            return;
        };
        if self.is_online(id) || self.game_ids.contains_key(id) {
            return;
        }
        for category in Category::ALL {
            self.ratings.remove(&(user, category));
        }
    }
}

type Reply = Result<(), String>;

pub(crate) fn internal(e: StoreError) -> String {
    eprintln!("store error: {e}");
    "Something went wrong on the server. Try again.".into()
}

pub(crate) fn new_token() -> String {
    let bytes: [u8; 32] = rand::rng().random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn random_id(len: usize) -> String {
    rand::rng()
        .sample_iter(&Alphanumeric)
        .take(len)
        .map(char::from)
        .collect()
}

/// The code of an invitation: easy to read out, and too many to guess
/// (32 letters and digits, 12 of them).
pub fn invitation_code() -> String {
    const LETTERS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut rng = rand::rng();
    let mut code = String::new();
    for i in 0..12 {
        if i == 4 || i == 8 {
            code.push('-');
        }
        code.push(char::from(LETTERS[rng.random_range(0..LETTERS.len())]));
    }
    code
}

/// A code as people type it: small letters, spaces, or an O for a 0.
pub(crate) fn read_invitation_code(text: &str) -> String {
    let plain: Vec<char> = text
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .take(13)
        .collect();
    let parts: Vec<String> = plain.chunks(4).map(|c| c.iter().collect()).collect();
    parts.join("-")
}

fn check_name(name: &str) -> Reply {
    let ok_chars = name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !(3..=20).contains(&name.len())
        || !ok_chars
        || !name.starts_with(|c: char| c.is_ascii_alphabetic())
    {
        return Err("Names are 3 to 20 letters, digits, - or _, starting with a letter.".into());
    }
    if name.to_ascii_lowercase().starts_with("guest") {
        return Err("Names starting with \"Guest\" are kept for guests.".into());
    }
    Ok(())
}

fn check_password_length(password: &str) -> Reply {
    if password.chars().count() < 8 {
        return Err("Use a password of at least 8 characters.".into());
    }
    if password.len() > 256 {
        return Err("That password is too long.".into());
    }
    Ok(())
}

/// A password hash to check against when the name does not exist, so the
/// reply takes as long as for a real account.
/// Computed on a blocking thread, like every hash.
fn dummy_hash() -> &'static str {
    static HASH: OnceLock<String> = OnceLock::new();
    HASH.get_or_init(|| store::hash_password("not a real password").unwrap_or_default())
}

/// Work for the saving thread.
type SaveJob = Box<dyn FnOnce() + Send>;

pub struct Hub {
    state: Mutex<State>,
    store: Store,
    config: Config,
    hashing: Semaphore,
    /// Finished games to save, in order.
    saves: mpsc::Sender<SaveJob>,
    admitted: Mutex<Admitted>,
    /// Storage for people's files, if this server offers it.
    cloud: Option<Cloud>,
    pub(crate) requests: crate::accounts::Requests,
    /// Bytes sent and not yet counted towards the month's (see `count_sent`).
    sent: AtomicU64,
    /// When each account last asked for something over HTTP: the app does
    /// every few minutes, also while it is not connected for online play.
    seen: Mutex<HashMap<UserId, Instant>>,
}

impl Hub {
    pub fn new(store: Store, config: Config) -> Arc<Hub> {
        Hub::build(store, config, None)
    }

    /// A server that also keeps people's files for them.
    pub fn with_cloud(
        store: Store,
        config: Config,
        settings: cloud::Settings,
    ) -> std::io::Result<Arc<Hub>> {
        let cloud = Cloud::open(settings, &store)?;
        Ok(Hub::build(store, config, Some(cloud)))
    }

    fn build(store: Store, config: Config, cloud: Option<Cloud>) -> Arc<Hub> {
        let (saves, jobs) = mpsc::channel::<SaveJob>();
        // Ends when the hub is dropped and the queue is empty.
        std::thread::Builder::new()
            .name("sq-save".into())
            .spawn(move || {
                for job in jobs {
                    if std::panic::catch_unwind(AssertUnwindSafe(job)).is_err() {
                        eprintln!("saving a game failed unexpectedly");
                    }
                }
            })
            .expect("start the thread that saves games");
        let (wake, woken) = mpsc::sync_channel::<()>(1);
        let hub = Arc::new(Hub {
            state: Mutex::new(State {
                lobby_wake: Some(wake),
                ..State::default()
            }),
            store,
            config,
            hashing: Semaphore::new(HASHING_AT_ONCE),
            saves,
            admitted: Mutex::new(Admitted::default()),
            cloud,
            requests: Default::default(),
            sent: AtomicU64::new(0),
            seen: Mutex::default(),
        });
        let weak = Arc::downgrade(&hub);
        let every = hub.config.sweep_every;
        // Ends when the hub is dropped (the wake-up sender goes with it).
        std::thread::Builder::new()
            .name("sq-lobby".into())
            .spawn(move || Hub::housekeeping(&weak, &woken, every))
            .expect("start the thread that sends the lobby");
        if let Err(e) = hub.store.started(unix_now()) {
            eprintln!("store error: {e}");
        }
        let weak = Arc::downgrade(&hub);
        std::thread::Builder::new()
            .name("sq-restart".into())
            .spawn(move || restart::watch(&weak))
            .expect("start the thread that looks for a restart");
        hub
    }

    /// Sends the lobby when it has changed, at most every `LOBBY_EVERY` (or
    /// less often, to keep within `LOBBY_BYTES_PER_SEC`), and runs `sweep`
    /// every `sweep_every`.
    fn housekeeping(hub: &Weak<Hub>, woken: &mpsc::Receiver<()>, sweep_every: Duration) {
        let start = Instant::now();
        // When each may go out next, and whether it is to.
        let (mut next_changes, mut changed) = (start, false);
        let (mut next_whole, mut whole_changed) = (start, false);
        // When to send the number of people online even if only that changed.
        let mut count_due = None;
        let mut last_sweep = start;
        loop {
            let next_sweep = last_sweep + sweep_every;
            let until = [
                Some(next_sweep),
                changed.then_some(next_changes),
                whole_changed.then_some(next_whole),
                count_due,
            ];
            let until = until.into_iter().flatten().min().unwrap_or(next_sweep);
            match woken.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(()) => (changed, whole_changed) = (true, true),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
            let Some(hub) = hub.upgrade() else {
                return;
            };
            let least = if hub.traffic_used_up() {
                LOBBY_WHEN_USED_UP
            } else {
                LOBBY_EVERY
            };
            let now = Instant::now();
            let count_now = count_due.is_some_and(|at| now >= at);
            if (changed || count_now) && now >= next_changes {
                changed = false;
                let mut st = hub.lock();
                st.lobby_dirty = false;
                let sent = st.send_lobby_changes(count_now);
                let online = st.online.len();
                drop(st);
                if let Some(bytes) = sent {
                    count_due = None;
                    let wait = changes_wait(bytes);
                    next_changes = Instant::now() + wait.max(least);
                } else {
                    // The more people, the less one more matters.
                    let wait = (online as u64 * 5).clamp(500, 10_000);
                    count_due.get_or_insert(now + Duration::from_millis(wait));
                    next_changes = now + LOBBY_EVERY;
                }
            }
            if whole_changed && now >= next_whole {
                whole_changed = false;
                let bytes = hub.lock().send_lobby_whole();
                next_whole = Instant::now() + lobby_wait(bytes, OLD_LOBBY_BYTES_PER_SEC).max(least);
            }
            if now >= next_sweep {
                hub.sweep(now);
                hub.look_after_cloud();
                last_sweep = now;
            }
        }
    }

    /// Clears out what is no longer needed, so memory goes back down once
    /// players leave: games that ended `keep_finished` ago, guests away for
    /// `guest_idle`, and old records of sign-in failures and new accounts.
    /// Also withdraws any seek or challenge left by an account that is no
    /// longer online, as its last connection leaving would have.
    pub fn sweep(&self, now: Instant) {
        let mut st = self.lock();
        self.purge_finished(&mut st, now);
        self.seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|_, t| now.saturating_duration_since(*t) < HERE);
        st.drop_offline_leftovers();
        st.purge_guests(now, self.config.guest_idle);
        st.login_failures
            .retain(|_, (_, at)| now.duration_since(*at) < LOGIN_PAUSE);
        st.new_accounts.retain(|_, times| {
            times
                .back()
                .is_some_and(|t| now.duration_since(*t) < ACCOUNT_WINDOW)
        });
        let State {
            conns,
            online,
            online_names,
            watchers,
            guests,
            guest_names,
            seek_ids,
            challenge_ids,
            game_ids,
            games,
            timers,
            playing,
            login_failures,
            new_accounts,
            ratings,
            ..
        } = &mut *st;
        // A result is sent within moments of the end, but if saving a
        // rated game failed unexpectedly it never is: its players get the
        // lobby again after a while all the same.
        let at_board = playing.len();
        playing.retain(|_, game| {
            games.get(game).is_some_and(|g| {
                g.ended_at
                    .is_none_or(|t| now.duration_since(t) < RESULT_WAIT)
            })
        });
        // Give back the room a crowd needed, once it has gone.
        fn shrink<K: std::hash::Hash + Eq, V>(map: &mut HashMap<K, V>) {
            if map.capacity() > 64 && map.len() < map.capacity() / 4 {
                map.shrink_to_fit();
            }
        }
        shrink(conns);
        shrink(online);
        shrink(online_names);
        shrink(watchers);
        shrink(guests);
        shrink(seek_ids);
        shrink(challenge_ids);
        shrink(game_ids);
        shrink(games);
        shrink(timers);
        shrink(playing);
        shrink(login_failures);
        shrink(new_accounts);
        shrink(ratings);
        if guest_names.capacity() > 64 && guest_names.len() < guest_names.capacity() / 4 {
            guest_names.shrink_to_fit();
        }
        let released = st.playing.len() < at_board;
        if released {
            st.broadcast_lobby();
        }
        drop(st);
        self.debug_check();
    }

    /// How much the server holds now. Debug builds (tests) also check that
    /// the indexes match what they index.
    pub fn counts(&self) -> Counts {
        let st = self.lock();
        #[cfg(debug_assertions)]
        {
            // A check that failed on another thread poisons the lock.
            assert!(
                !self.state.is_poisoned(),
                "an earlier index check or handler panicked"
            );
            st.check_indexes();
        }
        Counts {
            connections: st.conns.len(),
            online: st.online.len(),
            guests: st.guests.len(),
            games: st.games.len(),
            live_games: st.live.len(),
            timers: st.timers.len(),
            seeks: st.seeks.len(),
            challenges: st.challenges.len(),
            watched_games: st.watchers.len(),
            ratings: st.ratings.len(),
        }
    }

    /// Waits until every game that has ended so far is saved. Blocks; for
    /// shutting down.
    pub fn wait_for_saves(&self) {
        let (done, wait) = mpsc::channel();
        let marker: SaveJob = Box::new(move || {
            let _ = done.send(());
        });
        if self.saves.send(marker).is_ok() {
            let _ = wait.recv();
        }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    pub fn cloud(&self) -> Option<&Cloud> {
        self.cloud.as_ref()
    }

    /// Counts bytes sent that are not refused when the month's are used up:
    /// games go on. (Downloads and the website: `Cloud::send`.)
    pub(crate) fn count_sent(&self, bytes: usize) {
        self.sent.fetch_add(bytes as u64, Relaxed);
    }

    /// Whether as much was sent this month as may be.
    pub(crate) fn traffic_used_up(&self) -> bool {
        self.cloud.as_ref().is_some_and(Cloud::used_up)
    }

    /// Writes down what was sent, and says in the log when the
    /// storage or the month's downloads are filling up.
    fn look_after_cloud(&self) {
        self.requests.sweep(Instant::now());
        let Some(cloud) = &self.cloud else {
            return;
        };
        cloud.count(self.sent.swap(0, Relaxed));
        cloud.flush(&self.store);
        match cloud.fullness(&self.store) {
            Ok(full) if self.requests.should_warn(full) => eprintln!(
                "warning: cloud storage is {}% full, and {}% of this month's traffic is used",
                full.storage, full.month
            ),
            Ok(_) => {}
            Err(e) => eprintln!("store error: {e}"),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn admitted(&self) -> MutexGuard<'_, Admitted> {
        self.admitted.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Lets a connection from `ip` in, if there is room for it on the
    /// server and for its address. The place is given back when the
    /// returned slot is dropped.
    pub fn admit(self: &Arc<Self>, ip: IpAddr) -> Result<Slot, Refusal> {
        let from = IpKey::from(ip);
        let mut admitted = self.admitted();
        if admitted.total >= self.config.max_connections {
            return Err(Refusal::Full);
        }
        let n = admitted.per_address.entry(from).or_insert(0);
        if *n >= self.config.max_per_address {
            return Err(Refusal::TooManyFromAddress);
        }
        *n += 1;
        admitted.total += 1;
        Ok(Slot {
            hub: Arc::clone(self),
            from,
        })
    }

    /// Adds a connection. Messages for it go into `tx` in order, apart
    /// from the lobby, which goes into `lobby`; if `tx` is full, `kick` is
    /// notified.
    pub fn connect(
        &self,
        tx: Sender<Utf8Bytes>,
        kick: Arc<Notify>,
        lobby: Arc<LatestLobby>,
        from: IpKey,
    ) -> ConnId {
        let mut st = self.lock();
        let id = st.next_id();
        st.conns.insert(
            id,
            Conn {
                tx,
                kick,
                lobby,
                from,
                account: None,
                token: None,
                watching: HashSet::new(),
            },
        );
        st.send(
            id,
            &ServerMsg::Welcome {
                server: self.config.name.clone(),
                protocol: PROTOCOL_VERSION,
            },
        );
        if let Some(at) = st.restart {
            st.send(id, &restart_message(Some(at)));
        }
        id
    }

    // ---- Restarting (see restart.rs) ----

    /// Takes in when the server restarts, and tells everybody if that is new.
    pub(crate) fn set_restart(&self, at: Option<i64>) {
        let mut st = self.lock();
        if st.restart == at {
            return;
        }
        st.restart = at;
        let text = to_json(&restart_message(at));
        for c in st.conns.values() {
            c.push(text.clone());
        }
    }

    /// Seconds until the server restarts, if it will.
    pub(crate) fn restart_in(&self, now: i64) -> Option<i64> {
        self.lock().restart.map(|at| (at - now).max(0))
    }

    pub(crate) fn nobody_here(&self) -> bool {
        self.lock().conns.is_empty()
    }

    /// Ends every game going on without a result, so nobody's rating
    /// changes, and waits until the games that ended before are saved. No
    /// new one starts. Blocks.
    pub fn end_all_games(self: &Arc<Self>) {
        {
            let mut st = self.lock();
            st.restart.get_or_insert_with(unix_now);
            let going: Vec<String> = st.live.iter().map(|(_, id)| id.clone()).collect();
            for id in going {
                let ended = st
                    .games
                    .get_mut(&id)
                    .is_some_and(|g| g.finish(Ending::aborted(), Instant::now()));
                if ended {
                    self.after_end(&mut st, &id);
                }
            }
        }
        self.wait_for_saves();
    }

    // ---- For people.rs and show.rs ----

    pub(crate) fn saw(&self, user: UserId) {
        self.seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(user, Instant::now());
    }

    fn seen_lately(&self, user: UserId) -> bool {
        let seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        seen.get(&user).is_some_and(|t| t.elapsed() < HERE)
    }

    /// For each account whether it is here, and what it is doing.
    pub(crate) fn presence(&self, users: &[UserId]) -> Vec<Presence> {
        let recent: Vec<bool> = users.iter().map(|&u| self.seen_lately(u)).collect();
        let st = self.lock();
        users
            .iter()
            .zip(recent)
            .map(|(&u, recent)| {
                let id = AccountId::User(u);
                let ready = st.is_online(&id);
                Presence {
                    here: ready || recent,
                    ready,
                    game: st.playing.get(&id).filter(|_| st.in_game(&id)).cloned(),
                }
            })
            .collect()
    }

    pub(crate) fn ratings_of(&self, user: UserId) -> Vec<RatingInfo> {
        Self::rating_infos(&self.load_ratings(user))
    }

    /// A game held in memory, as somebody watching sees it.
    pub(crate) fn game_state(&self, id: &str) -> Option<GameState> {
        let st = self.lock();
        let game = st.games.get(id)?;
        Some(game.state(Instant::now(), None, self.config.first_move))
    }

    /// Refuses a game between two accounts of which one blocks the other.
    fn may_meet(&self, me: &Account, other: &Account) -> Reply {
        match (me.user_id(), other.user_id()) {
            (Some(a), Some(b)) if self.store.blocked_between(a, b).unwrap_or(false) => {
                Err(format!("You cannot play {}.", other.name))
            }
            _ => Ok(()),
        }
    }

    pub fn disconnect(&self, conn: ConnId) {
        let mut st = self.lock();
        let account = st.detach(conn);
        let Some(c) = st.conns.remove(&conn) else {
            return;
        };
        for game in &c.watching {
            if let Some(set) = st.watchers.get_mut(game) {
                set.remove(&conn);
                if set.is_empty() {
                    st.watchers.remove(game);
                }
            }
        }
        if let Some(token) = &c.token
            && let Some(g) = st.guests.get_mut(token)
        {
            g.seen = Instant::now();
        }
        if let Some(account) = account {
            st.after_leave(&account);
            st.broadcast_lobby();
        }
        drop(st);
        self.debug_check();
    }

    /// Replies with an error, for messages that could not be read.
    pub fn reject(&self, conn: ConnId, message: String) {
        self.lock().send(conn, &ServerMsg::Error { message });
    }

    pub async fn handle(self: &Arc<Self>, conn: ConnId, msg: ClientMsg) {
        let result = match msg {
            ClientMsg::Register { name, password } => self.register(conn, name, password).await,
            ClientMsg::Login { name, password } => self.login(conn, name, password).await,
            ClientMsg::Guest => self.guest(conn),
            ClientMsg::Resume { token } => self.resume(conn, token),
            ClientMsg::Logout => self.logout(conn),
            ClientMsg::Ping => {
                self.lock().send(conn, &ServerMsg::Pong);
                Ok(())
            }
            ClientMsg::Profile { name } => self.profile(conn, &name),
            ClientMsg::Pgn { game } => self.send_pgn(conn, &game),
            ClientMsg::Watch { game } => self.watch(conn, game),
            ClientMsg::Unwatch { game } => {
                self.lock().unwatch(conn, &game);
                Ok(())
            }
            other => {
                // The lock is let go before acting on the message, so
                // handlers that leave something behind for the account
                // (a seek, a challenge, a game) check again that it is
                // still signed in here (`State::signed_in_as`).
                let account = self.lock().conns.get(&conn).and_then(|c| c.account.clone());
                match account {
                    Some(account) => self.handle_signed_in(conn, account, other),
                    None => Err(NOT_SIGNED_IN.into()),
                }
            }
        };
        if let Err(message) = result {
            self.reject(conn, message);
        }
        self.debug_check();
    }

    /// In debug builds (tests), checks that the indexes match what they
    /// index (see `State::check_indexes`). Run after everything that
    /// changes the state from outside: a message, a disconnection, a
    /// timer, a sweep and a save.
    fn debug_check(&self) {
        #[cfg(debug_assertions)]
        self.lock().check_indexes();
    }

    fn handle_signed_in(self: &Arc<Self>, conn: ConnId, me: Account, msg: ClientMsg) -> Reply {
        match msg {
            ClientMsg::Seek { time, rated, color } => self.seek(conn, me, time, rated, color),
            ClientMsg::CancelSeek { id } => {
                let mut st = self.lock();
                if st.seeks.get(&id).is_some_and(|s| s.by.id == me.id) {
                    st.remove_seek(id);
                    st.broadcast_lobby();
                }
                Ok(())
            }
            ClientMsg::AcceptSeek { id } => self.accept_seek(conn, me, id),
            ClientMsg::Challenge {
                to,
                time,
                rated,
                color,
            } => self.challenge(conn, me, &to, time, rated, color),
            ClientMsg::AcceptChallenge { id } => self.accept_challenge(conn, &me, id),
            ClientMsg::DeclineChallenge { id } => self.drop_challenge(&me, id, true),
            ClientMsg::CancelChallenge { id } => self.drop_challenge(&me, id, false),
            ClientMsg::Move { game, uci, ply } => self.play(&me, &game, &uci, ply),
            ClientMsg::Resign { game } => self.resign(&me, &game),
            ClientMsg::Abort { game } => self.abort(&me, &game),
            ClientMsg::OfferDraw { game } => self.offer_draw(&me, &game),
            ClientMsg::DeclineDraw { game } => self.decline_draw(&me, &game),
            ClientMsg::Rematch { game } => self.rematch(conn, me, &game),
            ClientMsg::Chat { game, text } => self.chat(&me, &game, &text),
            // Handled before sign-in is checked.
            ClientMsg::Register { .. }
            | ClientMsg::Login { .. }
            | ClientMsg::Guest
            | ClientMsg::Resume { .. }
            | ClientMsg::Logout
            | ClientMsg::Ping
            | ClientMsg::Profile { .. }
            | ClientMsg::Pgn { .. }
            | ClientMsg::Watch { .. }
            | ClientMsg::Unwatch { .. } => Ok(()),
        }
    }

    // ---- Accounts ----

    async fn register(self: &Arc<Self>, conn: ConnId, name: String, password: String) -> Reply {
        // With cloud storage the password must never come here: only what
        // the app makes from it (see accounts.rs), over /api.
        if self.cloud.is_some() {
            return Err(OLD_APP.into());
        }
        let Some(from) = self.lock().conns.get(&conn).map(|c| c.from) else {
            return Ok(());
        };
        let (id, name) = self.open_account(from, &name, password, None).await?;
        let token = self.new_session(id)?;
        self.sign_in(
            conn,
            Account {
                id: AccountId::User(id),
                name,
            },
            token,
        );
        Ok(())
    }

    /// Makes an account for someone at `from`. Returns its id and name.
    pub(crate) async fn open_account(
        &self,
        from: IpKey,
        name: &str,
        password: String,
        keys: Option<Keys>,
    ) -> Result<(UserId, String), String> {
        let name = name.trim().to_owned();
        check_name(&name)?;
        check_password_length(&password)?;
        // The place is taken now, not once the account exists: hashing
        // takes a while, and registrations sent at once from many
        // connections would otherwise all pass the check.
        let Some(at) = self.reserve_account(from) else {
            return Err("Too many new accounts from your network. Try again later.".into());
        };
        let made = async {
            let hash = self.hash(password).await?;
            match self.store.create_account(&name, &hash, keys.as_ref()) {
                Ok(id) => Ok(id),
                Err(StoreError::NameTaken) => Err("That name is taken.".into()),
                Err(e) => Err(internal(e)),
            }
        }
        .await;
        match made {
            Ok(id) => Ok((id, name)),
            Err(message) => {
                self.release_account(from, at);
                Err(message)
            }
        }
    }

    pub(crate) fn new_session(&self, user: UserId) -> Result<String, String> {
        let token = new_token();
        self.store.create_session(&token, user).map_err(internal)?;
        Ok(token)
    }

    pub(crate) async fn hash(&self, password: String) -> Result<String, String> {
        let _permit = self.hashing.acquire().await.map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || store::hash_password(&password))
            .await
            .map_err(|e| e.to_string())?
            .map_err(internal)
    }

    /// Takes one of the address's places for a new account this hour, if
    /// one is free. Returns when it was taken, to give it back with
    /// [`release_account`](Hub::release_account) if no account is made.
    fn reserve_account(&self, from: IpKey) -> Option<Instant> {
        let mut st = self.lock();
        let now = Instant::now();
        if st.new_accounts.len() > 10_000 {
            st.new_accounts.retain(|_, times| {
                times
                    .back()
                    .is_some_and(|t| now.duration_since(*t) < ACCOUNT_WINDOW)
            });
        }
        let times = st.new_accounts.entry(from).or_default();
        while times
            .front()
            .is_some_and(|t| now.duration_since(*t) >= ACCOUNT_WINDOW)
        {
            times.pop_front();
        }
        if times.len() >= self.config.accounts_per_hour {
            return None;
        }
        times.push_back(now);
        Some(now)
    }

    fn release_account(&self, from: IpKey, at: Instant) {
        let mut st = self.lock();
        if let Some(times) = st.new_accounts.get_mut(&from)
            && let Some(i) = times.iter().position(|t| *t == at)
        {
            times.remove(i);
        }
    }

    async fn login(self: &Arc<Self>, conn: ConnId, name: String, password: String) -> Reply {
        let Some(from) = self.lock().conns.get(&conn).map(|c| c.from) else {
            return Ok(());
        };
        // An app from before cloud storage would send the password itself.
        if let Some((id, ..)) = self.known_user(&name)?
            && self.store.keys(id).map_err(internal)?.is_some()
        {
            return Err(OLD_APP.into());
        }
        let (id, name, _) = self.check_password(from, &name, password).await?;
        let token = self.new_session(id)?;
        self.sign_in(
            conn,
            Account {
                id: AccountId::User(id),
                name,
            },
            token,
        );
        Ok(())
    }

    /// The user with this name, with the password's hash. No account has a
    /// name that could not be registered.
    pub(crate) fn known_user(
        &self,
        name: &str,
    ) -> Result<Option<(UserId, String, String)>, String> {
        if check_name(name.trim()).is_err() {
            return Ok(None);
        }
        self.store.user_by_name(name.trim()).map_err(internal)
    }

    /// Checks a password sent from `from`. Returns the account's id, name
    /// and password hash.
    pub(crate) async fn check_password(
        &self,
        from: IpKey,
        name: &str,
        password: String,
    ) -> Result<(UserId, String, String), String> {
        // Nothing is remembered about a name that cannot be an account's:
        // it could be of any length.
        if password.len() > 256 || check_name(name.trim()).is_err() {
            return Err(WRONG_PASSWORD.into());
        }
        let counted = self.count_try(name, from)?;
        let user = self.known_user(name)?;
        let hash = user.as_ref().map(|(_, _, h)| h.clone());
        let ok = {
            let _permit = self.hashing.acquire().await.map_err(|e| e.to_string())?;
            tokio::task::spawn_blocking(move || {
                let hash = hash.unwrap_or_else(|| dummy_hash().to_owned());
                store::verify_password(&password, &hash)
            })
            .await
            .unwrap_or(false)
        };
        let Some(user) = user.filter(|_| ok) else {
            // Already counted.
            return Err(WRONG_PASSWORD.into());
        };
        self.lock().right_password(&counted);
        Ok(user)
    }

    /// Checks what a recovery code proves itself with, like a password.
    pub(crate) fn check_recovery(
        &self,
        from: IpKey,
        name: &str,
        auth: &str,
    ) -> Result<(UserId, String, String), String> {
        const WRONG: &str = "Wrong name or recovery code.";
        if check_name(name.trim()).is_err() {
            return Err(WRONG.into());
        }
        let counted = self.count_try(name, from)?;
        let Some(user) = self.known_user(name)? else {
            return Err(WRONG.into());
        };
        if !self
            .store
            .recovery_matches(user.0, auth)
            .map_err(internal)?
        {
            return Err(WRONG.into());
        }
        self.lock().right_password(&counted);
        Ok(user)
    }

    /// Counted as wrong until it proves right. Checking takes a while, and
    /// attempts sent at once from many connections must not all get through
    /// before the first one has failed.
    fn count_try(&self, name: &str, from: IpKey) -> Result<[Guessing; 3], String> {
        let key = name.trim().to_ascii_lowercase();
        let counted = [
            Guessing::NameFrom(key.clone(), from),
            Guessing::From(from),
            Guessing::Name(key),
        ];
        self.lock().count_guess(&counted, Instant::now())?;
        Ok(counted)
    }

    /// Whether the user is playing a game now.
    pub(crate) fn user_playing(&self, user: UserId) -> bool {
        self.lock().in_game(&AccountId::User(user))
    }

    /// Signs out the user's connections of one session.
    pub(crate) fn end_session(&self, user: UserId, token: &str) {
        let conn = {
            let st = self.lock();
            st.conns_of(&AccountId::User(user))
                .iter()
                .copied()
                .find(|c| {
                    st.conns
                        .get(c)
                        .is_some_and(|c| c.token.as_deref() == Some(token))
                })
        };
        if let Some(conn) = conn {
            self.sign_out(conn);
        }
    }

    /// Signs out the user's connections whose sessions have ended: all but
    /// those of session `keep`.
    pub(crate) fn end_connections(&self, user: UserId, keep: Option<&str>) {
        let conns: Vec<ConnId> = {
            let st = self.lock();
            st.conns_of(&AccountId::User(user))
                .iter()
                .copied()
                .filter(|c| {
                    let token = st.conns.get(c).and_then(|c| c.token.as_deref());
                    keep.is_none() || token != keep
                })
                .collect()
        };
        for conn in conns {
            self.sign_out(conn);
        }
    }

    fn guest(&self, conn: ConnId) -> Reply {
        let token = new_token();
        // The name is picked and taken under one lock, so two guests
        // arriving at once cannot be given the same name.
        let account = {
            let mut st = self.lock();
            let id = st.next_id();
            let now = Instant::now();
            if st.guests.len() > MAX_GUESTS {
                st.purge_guests(now, self.config.guest_idle);
            }
            // A few random tries; then a name from the unique id, outside
            // the random range so it cannot clash.
            let name = (0..20)
                .map(|_| format!("Guest{}", rand::rng().random_range(1000..1_000_000)))
                .find(|n| !st.guest_names.contains(n) && st.find_online(n).is_none())
                .unwrap_or_else(|| format!("Guest{}", 1_000_000 + id));
            let account = Account {
                id: AccountId::Guest(id),
                name,
            };
            st.insert_guest(
                token.clone(),
                Guest {
                    account: account.clone(),
                    seen: now,
                },
            );
            account
        };
        self.sign_in(conn, account, token);
        Ok(())
    }

    fn resume(&self, conn: ConnId, token: String) -> Reply {
        let guest = self.lock().guests.get_mut(&token).map(|g| {
            g.seen = Instant::now();
            g.account.clone()
        });
        let account = match guest {
            Some(account) => account,
            None => match self.store.session_user(&token).map_err(internal)? {
                Some((id, name)) => Account {
                    id: AccountId::User(id),
                    name,
                },
                None => return Err("Your session has ended. Sign in again.".into()),
            },
        };
        self.sign_in(conn, account, token);
        Ok(())
    }

    fn logout(&self, conn: ConnId) -> Reply {
        let ended = self.sign_out(conn);
        // The session row goes after the lock is released.
        if let Some(token) = ended
            && let Err(e) = self.store.delete_session(&token)
        {
            eprintln!("store error: {e}");
        }
        Ok(())
    }

    /// Signs a connection out, with every other connection that used the
    /// same session. Returns an account's session token to delete.
    fn sign_out(&self, conn: ConnId) -> Option<String> {
        let mut st = self.lock();
        let token = st.conns.get_mut(&conn)?.token.take();
        let account = st.detach(conn);
        let mut ended = None;
        if let (Some(account), Some(token)) = (account, token) {
            if account.is_guest() {
                st.remove_guest(&token);
            } else {
                ended = Some(token.clone());
            }
            // Other connections that resumed with the same token end too.
            // They are signed in to the same account.
            let others: Vec<ConnId> = st
                .conns_of(&account.id)
                .iter()
                .copied()
                .filter(|other| {
                    st.conns
                        .get(other)
                        .is_some_and(|c| c.token.as_deref() == Some(token.as_str()))
                })
                .collect();
            for other in others {
                st.detach(other);
                if let Some(c) = st.conns.get_mut(&other) {
                    c.token = None;
                }
                st.send(other, &ServerMsg::LoggedOut);
            }
            st.after_leave(&account);
            st.broadcast_lobby();
        }
        st.send(conn, &ServerMsg::LoggedOut);
        ended
    }

    /// A user's ratings in every category, from the database.
    fn load_ratings(&self, user: UserId) -> Vec<(Category, glicko::Rating, u32)> {
        self.store.ratings(user).unwrap_or_else(|e| {
            eprintln!("store error: {e}");
            Vec::new()
        })
    }

    fn rating_infos(list: &[(Category, glicko::Rating, u32)]) -> Vec<RatingInfo> {
        list.iter()
            .map(|&(category, r, games)| RatingInfo {
                category,
                rating: r.shown(),
                provisional: r.provisional(),
                games,
            })
            .collect()
    }

    /// Attaches an account to a connection and brings it up to date: the
    /// lobby, games it is playing, and challenges to or from it.
    fn sign_in(&self, conn: ConnId, account: Account, token: String) {
        let ratings = account.user_id().map(|id| (id, self.load_ratings(id)));
        let user = UserInfo {
            name: account.name.clone(),
            guest: account.is_guest(),
            ratings: ratings
                .as_ref()
                .map(|(_, list)| Self::rating_infos(list))
                .unwrap_or_default(),
        };
        let mut st = self.lock();
        if !st.conns.contains_key(&conn) {
            return;
        }
        // A rating already held is as new as the database's or newer (a
        // game of theirs may be saving right now).
        if let Some((id, list)) = &ratings {
            for &(category, r, _) in list {
                st.ratings.entry((*id, category)).or_insert(r);
            }
        }
        let previous = st.attach(conn, account.clone());
        if let Some(c) = st.conns.get_mut(&conn) {
            c.token = Some(token.clone());
        }
        if let Some(previous) = previous
            && previous.id != account.id
        {
            st.after_leave(&previous);
        }
        st.send(conn, &ServerMsg::Session { user, token });
        // The lobby as it is now for this connection, queued right after
        // the session (a lobby still waiting is older, so it goes); the
        // others hear of the change (one more online) with the next lobby
        // update. Not for a player at the board: they come back to their
        // game (below), and get the lobby once its result has gone.
        if let Some(c) = st.conns.get(&conn) {
            c.lobby.clear();
        }
        if !st.at_board(&account.id)
            && let Some(c) = st.conns.get(&conn)
        {
            c.push(st.lobby_now(&account.id, c));
            c.lobby.sent();
        }
        st.broadcast_lobby();
        // Games in progress, and games that ended while this player was
        // away, so they learn the result.
        let now = Instant::now();
        let mine: Vec<(String, Color)> = st
            .game_ids
            .get(&account.id)
            .into_iter()
            .flatten()
            .filter_map(|id| {
                let g = st.games.get(id)?;
                let side = g.side_of(&account.id)?;
                (!g.is_over() || !g.end_seen[side.index()]).then(|| (g.id.clone(), side))
            })
            .collect();
        for (id, side) in mine {
            let Some(game) = st.games.get_mut(&id) else {
                continue;
            };
            if game.is_over() {
                game.end_seen[side.index()] = true;
            }
            let state = game.state(now, Some(side), self.config.first_move);
            st.send(
                conn,
                &ServerMsg::Game {
                    game: Box::new(state),
                },
            );
        }
        for ch in st.challenges_of(&account.id) {
            st.send(
                conn,
                &ServerMsg::Challenge {
                    challenge: ch.info(),
                },
            );
        }
    }

    fn profile(&self, conn: ConnId, name: &str) -> Reply {
        let online = self.lock().find_online(name);
        let profile = match self.store.user_by_name(name).map_err(internal)? {
            Some((id, name, _)) => Profile {
                online: online.is_some() && !self.store.is_hidden(id).unwrap_or(false),
                ratings: Self::rating_infos(&self.load_ratings(id)),
                games: self
                    .store
                    .recent_games(id, RECENT_GAMES)
                    .map_err(internal)?,
                name,
            },
            None => match online {
                Some(guest) => Profile {
                    name: guest.name,
                    online: true,
                    ratings: Vec::new(),
                    games: Vec::new(),
                },
                None => return Err(format!("There is no player called {name}.")),
            },
        };
        self.lock().send(conn, &ServerMsg::Profile { profile });
        Ok(())
    }

    // ---- Lobby: seeks and challenges ----

    fn seek(
        self: &Arc<Self>,
        conn: ConnId,
        me: Account,
        time: TimeControl,
        rated: bool,
        color: ColorChoice,
    ) -> Reply {
        time.validate()?;
        if rated && me.is_guest() {
            return Err("Sign in to play rated games.".into());
        }
        let mut st = self.lock();
        // Signed out since the message was read: the seek would outlive
        // the account's last connection, which takes its seeks with it.
        if !st.signed_in_as(conn, &me.id) {
            return Err(NOT_SIGNED_IN.into());
        }
        st.time_for(time)?;
        let rating = me
            .user_id()
            .map(|id| st.rating(id, time.category()).shown());
        if st.in_game(&me.id) {
            return Err("Finish your current game first.".into());
        }
        // A second tap on the button is not a second seek.
        let mine = st.seek_ids.get(&me.id).map_or(&[][..], Vec::as_slice);
        if mine
            .iter()
            .filter_map(|id| st.seeks.get(id))
            .any(|s| s.time == time && s.rated == rated && s.color == color)
        {
            return Ok(());
        }
        if mine.len() >= MAX_SEEKS {
            return Err(format!("You can have at most {MAX_SEEKS} open seeks."));
        }
        if st.seeks.len() >= MAX_OPEN_SEEKS {
            return Err(
                "There are too many open seeks right now. Accept one, or try again soon.".into(),
            );
        }
        let id = st.next_id();
        st.add_seek(Seek {
            id,
            by: me,
            rating,
            time,
            rated,
            color,
        });
        st.broadcast_lobby();
        Ok(())
    }

    fn accept_seek(self: &Arc<Self>, conn: ConnId, me: Account, id: u64) -> Reply {
        let game_id = self.new_game_id();
        let by = self.lock().seeks.get(&id).map(|s| s.by.clone());
        if let Some(by) = by {
            self.may_meet(&me, &by)?;
        }
        let mut st = self.lock();
        // A game would start for someone no longer here.
        if !st.signed_in_as(conn, &me.id) {
            return Err(NOT_SIGNED_IN.into());
        }
        let Some(seek) = st.seeks.get(&id) else {
            return Err("That seek has gone.".into());
        };
        if seek.by.id == me.id {
            return Err("That is your own seek.".into());
        }
        if seek.rated && me.is_guest() {
            return Err("Sign in to play rated games.".into());
        }
        if st.in_game(&me.id) {
            return Err("Finish your current game first.".into());
        }
        st.time_for(seek.time)?;
        let seek = st.remove_seek(id).expect("seek checked above");
        let game = (seek.by, seek.color, me, seek.time, seek.rated);
        self.start_game(&mut st, game_id, game);
        Ok(())
    }

    fn challenge(
        self: &Arc<Self>,
        conn: ConnId,
        me: Account,
        to: &str,
        time: TimeControl,
        rated: bool,
        color: ColorChoice,
    ) -> Reply {
        let there = self.lock().find_online(to.trim());
        let Some(to) = there else {
            return Err(format!("{} is not online.", to.trim()));
        };
        self.may_meet(&me, &to)?;
        let mut st = self.lock();
        if !st.signed_in_as(conn, &me.id) {
            return Err(NOT_SIGNED_IN.into());
        }
        if !st.is_online(&to.id) {
            return Err(format!("{} is not online.", to.name));
        }
        Self::challenge_account(&mut st, me, to, time, rated, color, None)
    }

    #[allow(clippy::too_many_arguments)]
    fn challenge_account(
        st: &mut State,
        me: Account,
        to: Account,
        time: TimeControl,
        rated: bool,
        color: ColorChoice,
        rematch_of: Option<String>,
    ) -> Reply {
        time.validate()?;
        st.time_for(time)?;
        if rated && me.is_guest() {
            return Err("Sign in to play rated games.".into());
        }
        if st.in_game(&me.id) {
            return Err("Finish your current game first.".into());
        }
        if to.id == me.id {
            return Err("You cannot challenge yourself.".into());
        }
        if rated && to.is_guest() {
            return Err(format!(
                "{} is a guest, so the game cannot be rated.",
                to.name
            ));
        }
        if st
            .challenges_of(&me.id)
            .filter(|c| c.from.id == me.id)
            .count()
            >= MAX_CHALLENGES
        {
            return Err("You have too many open challenges.".into());
        }
        let id = st.next_id();
        let challenge = Challenge {
            id,
            from: me,
            to,
            time,
            rated,
            color,
            rematch_of,
        };
        let msg = ServerMsg::Challenge {
            challenge: challenge.info(),
        };
        st.send_account(&challenge.from.id, &msg);
        st.send_account(&challenge.to.id, &msg);
        st.add_challenge(challenge);
        Ok(())
    }

    fn accept_challenge(self: &Arc<Self>, conn: ConnId, me: &Account, id: u64) -> Reply {
        let game_id = self.new_game_id();
        let mut st = self.lock();
        if !st.signed_in_as(conn, &me.id) {
            return Err(NOT_SIGNED_IN.into());
        }
        let Some(ch) = st.challenges.get(&id) else {
            return Err("That challenge has gone.".into());
        };
        if ch.to.id != me.id {
            return Err("That challenge is not for you.".into());
        }
        if st.in_game(&ch.from.id) || st.in_game(&me.id) {
            return Err("Finish the game in progress first.".into());
        }
        st.time_for(ch.time)?;
        let ch = st.remove_challenge(id).expect("challenge checked above");
        let gone = ServerMsg::ChallengeGone {
            id,
            reason: "accepted".into(),
        };
        st.send_account(&ch.from.id, &gone);
        st.send_account(&ch.to.id, &gone);
        let game = (ch.from, ch.color, ch.to, ch.time, ch.rated);
        self.start_game(&mut st, game_id, game);
        Ok(())
    }

    fn drop_challenge(&self, me: &Account, id: u64, decline: bool) -> Reply {
        let mut st = self.lock();
        let Some(ch) = st.challenges.get(&id) else {
            return Ok(());
        };
        let allowed = if decline { &ch.to.id } else { &ch.from.id };
        if allowed != &me.id {
            return Err("That challenge is not yours to change.".into());
        }
        let ch = st.remove_challenge(id).expect("challenge checked above");
        let gone = ServerMsg::ChallengeGone {
            id,
            reason: if decline { "declined" } else { "cancelled" }.into(),
        };
        st.send_account(&ch.from.id, &gone);
        st.send_account(&ch.to.id, &gone);
        Ok(())
    }

    /// A new game id: random, and not used by any saved game. Asks the
    /// database, so call it before taking the lock.
    fn new_game_id(&self) -> String {
        loop {
            let id = random_id(8);
            // If the database cannot be asked, the check when the game
            // starts (against games in memory) has to do.
            if !self.store.game_exists(&id).unwrap_or(false) {
                return id;
            }
        }
    }

    /// Starts a game between `a`, who asked for `a_color`, and `b`.
    fn start_game(
        self: &Arc<Self>,
        st: &mut State,
        id: String,
        (a, a_color, b, time, rated): (Account, ColorChoice, Account, TimeControl, bool),
    ) {
        let a_white = match a_color {
            ColorChoice::White => true,
            ColorChoice::Black => false,
            ColorChoice::Random => rand::rng().random_bool(0.5),
        };
        let (white, black) = if a_white { (a, b) } else { (b, a) };
        let player = |account: Account| Player {
            rating: account.user_id().map(|id| st.rating(id, time.category())),
            account,
        };
        let (white, black) = (player(white), player(black));
        // Ids are random over 62^8, so this almost never loops.
        let mut id = id;
        while st.games.contains_key(&id) {
            id = random_id(8);
        }
        // Finished games are cleared out by the sweep, not here: that
        // would go through every game held each time one starts.
        let now = Instant::now();
        let players = [white.account.id.clone(), black.account.id.clone()];
        for p in &players {
            st.remove_seeks_of(p);
            st.drop_challenges_of(p, "started another game");
        }
        st.add_game(LiveGame::new(id.clone(), white, black, time, rated, now));
        for p in &players {
            st.playing.insert(p.clone(), id.clone());
            // A lobby still waiting would go out after the game's first
            // messages, during play.
            st.clear_lobby_of(p);
        }
        let game = &st.games[&id];
        for color in Color::ALL {
            let state = game.state(now, Some(color), self.config.first_move);
            st.send_account(
                &players[color.index()],
                &ServerMsg::Game {
                    game: Box::new(state),
                },
            );
        }
        st.broadcast_lobby();
        self.schedule(st, &id, 0, now + self.config.first_move);
    }

    fn purge_finished(&self, st: &mut State, now: Instant) {
        let keep = self.config.keep_finished;
        let gone: Vec<String> = st
            .games
            .values()
            .filter(|g| g.ended_at.is_some_and(|t| now.duration_since(t) >= keep))
            .map(|g| g.id.clone())
            .collect();
        let mut players = Vec::new();
        for id in gone {
            if let Some(game) = st.remove_game(&id) {
                players.extend(game.players.map(|p| p.account.id));
            }
        }
        let State {
            games,
            timers,
            watchers,
            conns,
            ..
        } = st;
        timers.retain(|id, _| games.contains_key(id));
        watchers.retain(|game, set| {
            let kept = games.contains_key(game);
            if !kept {
                for conn in set.iter() {
                    if let Some(c) = conns.get_mut(conn) {
                        c.watching.remove(game);
                    }
                }
            }
            kept
        });
        for id in players {
            st.forget_ratings_if_idle(&id);
        }
    }

    // ---- Games ----

    /// Wakes up when a flag could fall or a first move is overdue. Each
    /// game has one timer; scheduling again replaces it.
    fn schedule(self: &Arc<Self>, st: &mut State, game: &str, ply: u32, at: Instant) {
        let hub = Arc::clone(self);
        let id = game.to_owned();
        let task = tokio::spawn(async move {
            tokio::time::sleep_until(at.into()).await;
            hub.on_timer(&id, ply);
        });
        if let Some(old) = st.timers.insert(game.to_owned(), task.abort_handle()) {
            old.abort();
        }
    }

    fn cancel_timer(st: &mut State, game: &str) {
        if let Some(old) = st.timers.remove(game) {
            old.abort();
        }
    }

    fn on_timer(self: &Arc<Self>, game_id: &str, ply: u32) {
        let mut st = self.lock();
        let now = Instant::now();
        let Some(game) = st.games.get_mut(game_id) else {
            return;
        };
        if game.is_over() || game.ply() != ply {
            return;
        }
        if game.check_time(now, self.config.first_move) {
            self.after_end(&mut st, game_id);
        } else if let Some(at) = game.next_deadline(self.config.first_move) {
            self.schedule(&mut st, game_id, ply, at);
        }
        drop(st);
        self.debug_check();
    }

    /// The game `me` is playing, and their colour in it.
    fn my_game<'a>(
        st: &'a mut State,
        me: &Account,
        game_id: &str,
    ) -> Result<(&'a mut LiveGame, Color), String> {
        let game = st.games.get_mut(game_id).ok_or("There is no such game.")?;
        let side = game
            .side_of(&me.id)
            .ok_or("You are not playing in that game.")?;
        Ok((game, side))
    }

    /// The game `me` is playing and their colour in it, to act on: refused
    /// once the game is over. The clocks are applied first, so a flag that
    /// has fallen (or a first move that is overdue) ends the game before
    /// anything a later message asks for; the timers would end it a moment
    /// later anyway.
    fn live_game<'a>(
        self: &Arc<Self>,
        st: &'a mut State,
        me: &Account,
        game_id: &str,
        now: Instant,
    ) -> Result<(&'a mut LiveGame, Color), String> {
        let (game, _) = Self::my_game(st, me, game_id)?;
        if !game.is_over() && game.check_time(now, self.config.first_move) {
            self.after_end(st, game_id);
        }
        let (game, side) = Self::my_game(st, me, game_id)?;
        if game.is_over() {
            return Err("That game is over.".into());
        }
        Ok((game, side))
    }

    fn play(self: &Arc<Self>, me: &Account, game_id: &str, uci: &str, ply: u32) -> Reply {
        let mut st = self.lock();
        let now = Instant::now();
        let (game, side) = Self::my_game(&mut st, me, game_id)?;
        if game.is_over() {
            return Err("That game is over.".into());
        }
        // The timers end these games, but a move can arrive first.
        let to_move = game.pos().turn();
        if game.check_time(now, self.config.first_move) {
            let aborted = game.ending().is_some_and(Ending::is_aborted);
            self.after_end(&mut st, game_id);
            return if aborted {
                Err("The game was aborted: the first move took too long.".into())
            } else if to_move == side {
                Err("Your time ran out.".into())
            } else {
                Ok(())
            };
        }
        game.play(side, uci, ply, now)
            .map_err(|e| e.message().to_string())?;
        let msg = ServerMsg::Moved {
            game: game_id.to_owned(),
            uci: game.moves.last().cloned().unwrap_or_default(),
            san: game.sans.last().cloned().unwrap_or_default(),
            ply: game.ply(),
            fen: game.fens.last().cloned().unwrap_or_default(),
            clock: game.clock.state(now),
            draw_offer: game.draw_offer.map(Into::into),
        };
        let over = game.is_over();
        let next_ply = game.ply();
        let wake = game.next_deadline(self.config.first_move);
        st.send_game(game_id, &msg, false);
        if over {
            self.after_end(&mut st, game_id);
        } else if let Some(at) = wake {
            self.schedule(&mut st, game_id, next_ply, at);
        }
        Ok(())
    }

    /// `me` resigns. Only ever for themselves: the side comes from who
    /// sent it, never from the message.
    fn resign(self: &Arc<Self>, me: &Account, game_id: &str) -> Reply {
        let mut st = self.lock();
        let now = Instant::now();
        let (game, side) = self.live_game(&mut st, me, game_id, now)?;
        // Before both sides have moved there is nothing to rate: resigning
        // aborts, so zero-move games cannot be used to farm rating.
        let ending = if game.ply() < 2 {
            Ending::aborted()
        } else {
            Ending::resignation(side)
        };
        game.finish(ending, now);
        self.after_end(&mut st, game_id);
        Ok(())
    }

    fn abort(self: &Arc<Self>, me: &Account, game_id: &str) -> Reply {
        let mut st = self.lock();
        let now = Instant::now();
        let (game, _) = self.live_game(&mut st, me, game_id, now)?;
        if game.ply() >= 2 {
            return Err("Too late to abort once both sides have moved; resign instead.".into());
        }
        game.finish(Ending::aborted(), now);
        self.after_end(&mut st, game_id);
        Ok(())
    }

    fn offer_draw(self: &Arc<Self>, me: &Account, game_id: &str) -> Reply {
        let mut st = self.lock();
        let now = Instant::now();
        let (game, side) = self.live_game(&mut st, me, game_id, now)?;
        // As with resigning: a draw agreed before both sides have moved
        // would be rated, so until then the way out is to abort.
        if game.ply() < 2 {
            return Err("Make your first moves before offering a draw; abort instead.".into());
        }
        match game.draw_offer {
            Some(by) if by == side.other() => {
                game.finish(Ending::agreement(), now);
                self.after_end(&mut st, game_id);
            }
            // Already offered: only the opponent can accept.
            Some(_) => {}
            None => {
                game.draw_offer = Some(side);
                let msg = ServerMsg::DrawOffer {
                    game: game_id.to_owned(),
                    by: side.into(),
                };
                st.send_game(game_id, &msg, false);
            }
        }
        Ok(())
    }

    fn decline_draw(&self, me: &Account, game_id: &str) -> Reply {
        let mut st = self.lock();
        let (game, side) = Self::my_game(&mut st, me, game_id)?;
        if game.draw_offer == Some(side.other()) {
            game.draw_offer = None;
            let msg = ServerMsg::DrawDeclined {
                game: game_id.to_owned(),
            };
            st.send_game(game_id, &msg, false);
        }
        Ok(())
    }

    fn rematch(self: &Arc<Self>, conn: ConnId, me: Account, game_id: &str) -> Reply {
        let mut st = self.lock();
        if !st.signed_in_as(conn, &me.id) {
            return Err(NOT_SIGNED_IN.into());
        }
        let (opponent, time, rated, my_side) = {
            let (game, side) = Self::my_game(&mut st, &me, game_id)?;
            if !game.is_over() {
                return Err("The game is still going.".into());
            }
            let opponent = game.player(side.other()).account.clone();
            let (time, rated) = (game.time, game.rated);
            // Accept theirs if they asked first.
            let theirs = st
                .challenges_of(&me.id)
                .find(|c| {
                    c.from.id == opponent.id
                        && c.to.id == me.id
                        && c.rematch_of.as_deref() == Some(game_id)
                })
                .map(|c| c.id);
            if let Some(id) = theirs {
                drop(st);
                return self.accept_challenge(conn, &me, id);
            }
            if st.in_game(&me.id) || st.in_game(&opponent.id) {
                return Err("A new game has already started.".into());
            }
            let mine = st
                .challenges_of(&me.id)
                .any(|c| c.from.id == me.id && c.rematch_of.as_deref() == Some(game_id));
            if mine {
                return Ok(());
            }
            (opponent, time, rated, side)
        };
        let color = match my_side {
            Color::White => ColorChoice::Black,
            Color::Black => ColorChoice::White,
        };
        // By account, not name: a guest's name can belong to someone else
        // by now.
        let Some(opponent) = st.account_online(&opponent.id) else {
            return Err(format!("{} is not online.", opponent.name));
        };
        Self::challenge_account(
            &mut st,
            me,
            opponent,
            time,
            rated,
            color,
            Some(game_id.to_owned()),
        )
    }

    fn chat(&self, me: &Account, game_id: &str, text: &str) -> Reply {
        let text = text.trim();
        if text.is_empty() {
            return Ok(());
        }
        if text.chars().count() > MAX_CHAT {
            return Err(format!("Keep messages under {MAX_CHAT} characters."));
        }
        let mut st = self.lock();
        let (game, _) = Self::my_game(&mut st, me, game_id)?;
        let line = ChatLine {
            from: me.name.clone(),
            text: text.to_owned(),
        };
        game.add_chat(line.clone());
        let msg = ServerMsg::Chat {
            game: game_id.to_owned(),
            line,
        };
        st.send_game(game_id, &msg, true);
        Ok(())
    }

    fn watch(&self, conn: ConnId, game_id: String) -> Reply {
        let mut st = self.lock();
        let Some(game) = st.games.get(&game_id) else {
            return Err("That game is not being played now.".into());
        };
        let you = st
            .conns
            .get(&conn)
            .and_then(|c| c.account.as_ref())
            .and_then(|a| game.side_of(&a.id));
        let state = game.state(Instant::now(), you, self.config.first_move);
        st.send(
            conn,
            &ServerMsg::Game {
                game: Box::new(state),
            },
        );
        if let Some(c) = st.conns.get_mut(&conn) {
            c.watching.insert(game_id.clone());
            st.watchers.entry(game_id).or_default().insert(conn);
        }
        Ok(())
    }

    /// A game's PGN: from memory while it is recent, else from the database.
    pub fn pgn(&self, game_id: &str) -> Option<String> {
        if let Some(game) = self.lock().games.get(game_id) {
            return Some(game.pgn(&self.config.name));
        }
        self.store.game_pgn(game_id).ok().flatten()
    }

    fn send_pgn(&self, conn: ConnId, game_id: &str) -> Reply {
        let pgn = self
            .pgn(game_id)
            .ok_or_else(|| "There is no such game.".to_string())?;
        self.lock().send(
            conn,
            &ServerMsg::Pgn {
                game: game_id.to_owned(),
                pgn,
            },
        );
        Ok(())
    }

    /// Announces, saves and (for a rated game) rates a game that has just
    /// ended. Saving happens on the saving thread; a rated game's result
    /// goes out once its new ratings are known.
    fn after_end(self: &Arc<Self>, st: &mut State, game_id: &str) {
        Self::cancel_timer(st, game_id);
        st.game_over(game_id);
        st.broadcast_lobby();
        let Some(game) = st.games.get(game_id) else {
            return;
        };
        let Some(ending) = game.ending() else {
            return;
        };
        if ending.is_aborted() {
            Self::announce_end(st, game_id);
            return;
        }
        let rated = match (
            game.rated,
            ending.white_score(),
            game.players[0].account.user_id(),
            game.players[1].account.user_id(),
        ) {
            (true, Some(white_score), Some(white), Some(black)) => Some(RatedResult {
                white,
                black,
                category: game.time.category(),
                white_score,
            }),
            _ => None,
        };
        let record = SavedGame {
            id: game.id.clone(),
            white: game.players[0].account.name.clone(),
            black: game.players[1].account.name.clone(),
            white_user: game.players[0].account.user_id(),
            black_user: game.players[1].account.user_id(),
            rated: game.rated,
            time: game.time,
            ending,
            moves: game.moves.join(" "),
            pgn: game.pgn(&self.config.name),
        };
        if rated.is_none() {
            Self::announce_end(st, game_id);
        }
        let hub = Arc::clone(self);
        let job: SaveJob = Box::new(move || {
            let saved = hub.store.save_finished(&record.as_record(), rated.as_ref());
            let new = saved.unwrap_or_else(|e| {
                eprintln!("could not save game {}: {e}", record.id);
                None
            });
            let Some(rated) = rated else {
                return;
            };
            let mut st = hub.lock();
            if let Some(new) = new {
                let category = rated.category;
                st.ratings.insert((rated.white, category), new.white.1);
                st.ratings.insert((rated.black, category), new.black.1);
                if let Some(game) = st.games.get_mut(&record.id) {
                    game.ratings = Some(RatingChange {
                        white: new.white.1.shown(),
                        black: new.black.1.shown(),
                        white_diff: new.white.1.shown() - new.white.0.shown(),
                        black_diff: new.black.1.shown() - new.black.0.shown(),
                    });
                }
                // Keep the cache to users who are around.
                st.forget_ratings_if_idle(&AccountId::User(rated.white));
                st.forget_ratings_if_idle(&AccountId::User(rated.black));
            }
            Self::announce_end(&mut st, &record.id);
            drop(st);
            hub.debug_check();
        });
        if self.saves.send(job).is_err() {
            eprintln!("could not save game {game_id}: the saving thread has stopped");
            if rated.is_some() {
                Self::announce_end(st, game_id);
            }
        }
    }

    /// Sends the result of a finished game to its players and watchers.
    /// Players who are online now see it; others get it when they come
    /// back (see `sign_in`).
    fn announce_end(st: &mut State, game_id: &str) {
        let Some(game) = st.games.get(game_id) else {
            return;
        };
        let Some(ending) = game.ending() else {
            return;
        };
        let seen = game.players.each_ref().map(|p| st.is_online(&p.account.id));
        let msg = ServerMsg::Ended {
            game: game.id.clone(),
            result: ending.result_str().into(),
            reason: ending.termination().code().into(),
            clock: game.clock.state(Instant::now()),
            ratings: game.ratings,
        };
        let players = game.players.each_ref().map(|p| p.account.id.clone());
        if let Some(game) = st.games.get_mut(game_id) {
            game.end_seen = seen;
        }
        st.send_game(game_id, &msg, false);
        // The players leave the board (unless a new game has started), and
        // get the lobby they were not sent during the game, after the
        // result: the writer sends what is queued before a lobby.
        let mut back = Vec::new();
        for p in players {
            if st.playing.get(&p).map(String::as_str) == Some(game_id) {
                st.playing.remove(&p);
                if st.is_online(&p) {
                    back.push(p);
                }
            }
        }
        for p in &back {
            for c in st.conns_of(p).iter().filter_map(|c| st.conns.get(c)) {
                c.lobby.put(st.lobby_now(p, c));
            }
        }
    }
}

/// A finished game, owned, on its way to the saving thread.
struct SavedGame {
    id: String,
    white: String,
    black: String,
    white_user: Option<UserId>,
    black_user: Option<UserId>,
    rated: bool,
    time: TimeControl,
    ending: Ending,
    moves: String,
    pgn: String,
}

impl SavedGame {
    fn as_record(&self) -> GameRecord<'_> {
        GameRecord {
            id: &self.id,
            white: &self.white,
            black: &self.black,
            white_user: self.white_user,
            black_user: self.black_user,
            rated: self.rated,
            time: self.time,
            ending: self.ending,
            moves: &self.moves,
            pgn: &self.pgn,
        }
    }
}

/// How long to wait after sending so much, to stay within a rate.
fn lobby_wait(bytes: usize, per_sec: f64) -> Duration {
    Duration::from_secs_f64(bytes as f64 / per_sec)
}

/// The same after sending what changed, which must not wait too long.
fn changes_wait(bytes: usize) -> Duration {
    lobby_wait(bytes, LOBBY_BYTES_PER_SEC).min(LOBBY_AT_LEAST)
}

#[cfg(test)]
mod tests {
    #[test]
    fn invitations_are_read_as_people_type_them() {
        let code = invitation_code();
        assert_eq!(code.len(), 14);
        assert_eq!(read_invitation_code(&code), code);
        let typed = code.to_lowercase().replace('-', " ").replace('0', "o");
        assert_eq!(read_invitation_code(&format!("  {typed}\n")), code);
        assert_ne!(read_invitation_code(&format!("{code}7")), code);
        assert_eq!(read_invitation_code("é-?"), "");
    }

    #[test]
    fn a_crowd_arriving_does_not_silence_the_lobby() {
        // A few hundred bytes for a hundred people: no reason to wait.
        assert!(changes_wait(100 * 400) < LOBBY_EVERY);
        // All of the lobby for thousands.
        assert_eq!(changes_wait(5_000 * 40_000), LOBBY_AT_LEAST);
    }

    use super::*;

    fn guest(id: u64) -> Account {
        Account {
            id: AccountId::Guest(id),
            name: format!("Guest{id}"),
        }
    }

    #[test]
    fn wrong_passwords_are_counted_by_name_and_address() {
        let from = |n: u8| IpKey::V4([10, 0, 0, n].into());
        let by = |name: &str, n: u8| {
            [
                Guessing::NameFrom(name.into(), from(n)),
                Guessing::From(from(n)),
                Guessing::Name(name.into()),
            ]
        };
        let now = Instant::now();
        let mut st = State::default();
        // Guessing at a name stops the guesser, not its owner elsewhere.
        for _ in 0..LOGIN_TRIES {
            st.count_guess(&by("alice", 1), now).unwrap();
        }
        assert!(st.count_guess(&by("alice", 1), now).is_err());
        st.count_guess(&by("alice", 2), now).unwrap();
        st.right_password(&by("alice", 2));
        // What was refused, or right, is not counted.
        assert_eq!(
            st.login_failures[&Guessing::Name("alice".into())].0,
            LOGIN_TRIES
        );
        // One address trying many names is stopped too. Signing in to an
        // account of its own does not start its count again.
        for i in LOGIN_TRIES..LOGIN_TRIES_ADDRESS {
            st.count_guess(&by(&format!("name{i}"), 1), now).unwrap();
            if i == 20 {
                st.count_guess(&by("mallory", 1), now).unwrap();
                st.right_password(&by("mallory", 1));
            }
        }
        let refused = st.count_guess(&by("bob", 1), now).unwrap_err();
        assert!(refused.contains("your network"), "{refused}");
        st.count_guess(&by("bob", 2), now).unwrap();
        // So is one name tried from many addresses.
        let mut n = 10;
        while st.count_guess(&by("alice", n), now).is_ok() {
            n += 1;
        }
        assert_eq!(u32::from(n - 10), LOGIN_TRIES_NAME - LOGIN_TRIES);
        // After the pause all may try again.
        let later = now + LOGIN_PAUSE;
        st.count_guess(&by("alice", 1), later).unwrap();
        assert_eq!(st.login_failures[&Guessing::Name("alice".into())].0, 1);
    }

    #[test]
    fn signing_in_with_a_name_nobody_can_have_leaves_nothing_behind() {
        let hub = quiet_hub();
        let fake = Fake::new(&hub);
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        for name in ["x".repeat(50_000), String::new(), "Guest1234".into()] {
            let reply = rt.block_on(hub.login(fake.conn, name, "a password".into()));
            assert_eq!(reply.unwrap_err(), "Wrong name or password.");
        }
        assert!(hub.lock().login_failures.is_empty());
    }

    #[test]
    fn a_guest_put_back_under_its_token_keeps_its_name() {
        let mut st = State::default();
        let guest = |name: &str| Guest {
            account: Account {
                id: AccountId::Guest(1),
                name: name.into(),
            },
            seen: Instant::now(),
        };
        st.insert_guest("t".into(), guest("Guest1234"));
        st.insert_guest("t".into(), guest("Guest1234"));
        assert!(st.guest_names.contains("Guest1234"));
        st.insert_guest("t".into(), guest("Guest5678"));
        assert!(!st.guest_names.contains("Guest1234"));
        assert!(st.guest_names.contains("Guest5678"));
        st.remove_guest("t");
        assert!(st.guest_names.is_empty() && st.guests.is_empty());
    }

    #[test]
    fn the_lobby_lists_the_newest_games_and_seeks() {
        let mut st = State::default();
        let t0 = Instant::now();
        let time = TimeControl {
            initial: 60,
            increment: 0,
        };
        for i in 0..150u64 {
            let player = |id| Player {
                account: guest(id),
                rating: None,
            };
            let id = format!("g{i:03}");
            let started = t0 + Duration::from_secs(i);
            let game = LiveGame::new(id, player(2 * i), player(2 * i + 1), time, false, started);
            st.add_game(game);
        }
        for i in 0..250u64 {
            st.add_seek(Seek {
                id: i,
                by: guest(1000 + i),
                rating: None,
                time,
                rated: false,
                color: ColorChoice::Random,
            });
        }
        let ServerMsg::Lobby { seeks, games, .. } = st.lobby_msg(&[]) else {
            unreachable!()
        };
        let ids: Vec<&str> = games.iter().map(|g| g.id.as_str()).collect();
        let newest: Vec<String> = (50..150).map(|i| format!("g{i:03}")).collect();
        assert_eq!(ids, newest);
        assert_eq!(
            seeks.iter().map(|s| s.id).collect::<Vec<_>>(),
            (50..250).collect::<Vec<u64>>()
        );
    }

    const BLITZ: TimeControl = TimeControl {
        initial: 180,
        increment: 0,
    };

    /// A hub whose lobby goes out only when a test sends it (and with no
    /// sweeps): the thread that would do it stops once its wake-up sender
    /// is replaced.
    fn quiet_hub() -> Arc<Hub> {
        let hub = Hub::new(Store::open_in_memory().unwrap(), Config::default());
        hub.lock().lobby_wake = Some(mpsc::sync_channel(1).0);
        hub
    }

    /// A connection without a socket: what the hub queues for it, and
    /// its lobby slot.
    struct Fake {
        conn: ConnId,
        rx: tokio::sync::mpsc::Receiver<Utf8Bytes>,
        lobby: Arc<LatestLobby>,
        kick: Arc<Notify>,
    }

    impl Fake {
        fn new(hub: &Hub) -> Fake {
            Fake::with(hub, LatestLobby::default())
        }

        fn with(hub: &Hub, lobby: LatestLobby) -> Fake {
            let (tx, rx) = tokio::sync::mpsc::channel(8);
            let lobby = Arc::new(lobby);
            let kick = Arc::new(Notify::new());
            let from = IpKey::from(IpAddr::from([127, 0, 0, 1]));
            let conn = hub.connect(tx, Arc::clone(&kick), Arc::clone(&lobby), from);
            Fake {
                conn,
                rx,
                lobby,
                kick,
            }
        }

        fn guest(hub: &Hub) -> (Fake, Account) {
            let fake = Fake::new(hub);
            hub.guest(fake.conn).unwrap();
            let account = hub.lock().conns[&fake.conn].account.clone().unwrap();
            (fake, account)
        }

        /// The messages queued so far.
        fn queued(&mut self) -> Vec<serde_json::Value> {
            let mut out = Vec::new();
            while let Ok(text) = self.rx.try_recv() {
                out.push(serde_json::from_str(text.as_str()).unwrap());
            }
            out
        }

        /// The lobby waiting in the slot, taken.
        fn lobby(&self) -> Option<serde_json::Value> {
            self.lobby
                .take()
                .map(|text| serde_json::from_str(text.as_str()).unwrap())
        }

        /// Whether the hub asked for the connection to be dropped.
        fn kicked(&self) -> bool {
            let notified = self.kick.notified();
            tokio::pin!(notified);
            notified.as_mut().enable()
        }
    }

    fn seek_ids(lobby: &serde_json::Value) -> Vec<u64> {
        lobby["seeks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_u64().unwrap())
            .collect()
    }

    #[test]
    fn a_player_with_seeks_too_old_to_list_gets_them_added() {
        let mut st = State::default();
        for i in 1..=LOBBY_SEEKS as u64 + 5 {
            // Guest 1 has the oldest seek and one listed; guest 2 two of
            // the oldest.
            let by = match i {
                1 | 210 => guest(1),
                2 | 3 => guest(2),
                _ => guest(100 + i),
            };
            st.add_seek(Seek {
                id: i,
                by,
                rating: None,
                time: BLITZ,
                rated: false,
                color: ColorChoice::Random,
            });
        }
        st.check_indexes();
        let lobby = st.lobby();
        assert!(lobby.text.as_str().starts_with(LOBBY_HEAD));
        assert_eq!(lobby.listed_from, 6);
        // Everyone else gets the shared text itself.
        let other = st.lobby_for(&lobby, &guest(150).id);
        assert_eq!(other.as_str().as_ptr(), lobby.text.as_str().as_ptr());
        for (who, own) in [(1, vec![1]), (2, vec![2, 3])] {
            let text = st.lobby_for(&lobby, &guest(who).id);
            let got: serde_json::Value = serde_json::from_str(text.as_str()).unwrap();
            // The same as encoding the whole lobby with them added.
            let own_seeks: Vec<&Seek> = own.iter().map(|id| &st.seeks[id]).collect();
            let whole = serde_json::to_value(st.lobby_msg(&own_seeks)).unwrap();
            assert_eq!(got, whole);
            let mut want = own.clone();
            want.extend(6..=LOBBY_SEEKS as u64 + 5);
            assert_eq!(seek_ids(&got), want);
        }
        // With no seeks listed at all, the seek is added alone.
        let empty = Lobby {
            text: to_json(&ServerMsg::Lobby {
                seeks: Vec::new(),
                games: Vec::new(),
                online: 3,
            }),
            listed_from: 4,
        };
        let text = st.lobby_for(&empty, &guest(2).id);
        let got: serde_json::Value = serde_json::from_str(text.as_str()).unwrap();
        assert_eq!(seek_ids(&got), vec![2, 3]);
        assert_eq!(got["online"], 3);
    }

    #[test]
    fn only_the_newest_lobby_waits_and_other_messages_keep_their_place() {
        let hub = quiet_hub();
        let (mut a, _) = Fake::guest(&hub);
        let queued = a.queued();
        let kinds: Vec<&str> = queued.iter().map(|m| m["t"].as_str().unwrap()).collect();
        // The lobby on sign-in is queued right after the session.
        assert_eq!(kinds, ["welcome", "session", "lobby"]);
        let (_b, b) = Fake::guest(&hub);
        // Many more lobby updates than the queue holds, while `a` reads
        // nothing.
        for i in 0..40 {
            let mut st = hub.lock();
            let id = st.next_id();
            st.remove_seeks_of(&b.id);
            st.add_seek(Seek {
                id,
                by: b.clone(),
                rating: None,
                time: BLITZ,
                rated: false,
                color: ColorChoice::Random,
            });
            st.send_lobby();
            if i == 20 {
                st.send(a.conn, &ServerMsg::Pong);
            }
        }
        assert!(!a.kicked(), "lobbies filled the queue");
        let queued = a.queued();
        assert_eq!(queued.len(), 1, "{queued:?}");
        assert_eq!(queued[0]["t"], "pong");
        let newest = hub.lock().seeks.keys().copied().collect::<Vec<_>>();
        assert_eq!(seek_ids(&a.lobby().unwrap()), newest);
        assert!(a.lobby().is_none());
        // Signing out drops a lobby still waiting.
        hub.lock().send_lobby();
        hub.logout(a.conn).unwrap();
        assert!(a.lobby().is_none());
        assert_eq!(a.queued()[0]["t"], "logged_out");
    }

    /// What an app that takes changes makes of the messages it gets.
    fn follow(view: &mut serde_json::Value, me: &str, msg: serde_json::Value) {
        match msg["t"].as_str().unwrap() {
            "lobby" => *view = msg,
            "lobby_changes" => {
                let has = |list: &str, id: &serde_json::Value| {
                    msg[list].as_array().is_some_and(|l| l.contains(id))
                };
                for (kind, gone) in [("seeks", "seeks_gone"), ("games", "games_gone")] {
                    let new = msg[kind].as_array().cloned().unwrap_or_default();
                    let list = view[kind].as_array_mut().unwrap();
                    list.retain(|x| {
                        !has(gone, &x["id"])
                            && !new.iter().any(|n| n["id"] == x["id"])
                            && (x["by"] == me || !has("seeks_unlisted", &x["id"]))
                    });
                    list.extend(new);
                    list.sort_by_key(|x| (x["id"].as_u64(), x["id"].as_str().map(str::to_owned)));
                }
                view["online"] = msg["online"].clone();
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn changes_add_up_to_the_lobby() {
        let (mut whole, mut changes) = (0, 0);
        for seed in 0..5 {
            let sent = changes_add_up(seed);
            (whole, changes) = (whole + sent.0, changes + sent.1);
        }
        assert!(
            whole > 100 && changes > whole,
            "{whole} whole, {changes} changes"
        );
    }

    fn changes_add_up(seed: u64) -> (u32, u32) {
        use rand::{Rng, SeedableRng, rngs::StdRng};
        let hub = quiet_hub();
        let mut rng = StdRng::seed_from_u64(seed);
        let sign_in = || {
            let mut fake = Fake::with(&hub, LatestLobby::new(true));
            hub.guest(fake.conn).unwrap();
            let account = hub.lock().conns[&fake.conn].account.clone().unwrap();
            let mut view = serde_json::Value::Null;
            for msg in fake.queued() {
                follow(&mut view, &account.name, msg);
            }
            (fake, account, view)
        };
        let mut people: Vec<_> = (0..12).map(|_| sign_in()).collect();
        let (mut whole, mut changes) = (0, 0);
        for round in 0..600 {
            // Now and then more seeks than are listed, all at once.
            let burst = if round % 90 == 50 {
                LOBBY_SEEKS + 20
            } else {
                1
            };
            for _ in 0..rng.random_range(0..4) * burst {
                let by = people[rng.random_range(0..people.len())].1.clone();
                let mut st = hub.lock();
                let id = st.next_id();
                st.add_seek(Seek {
                    id,
                    by,
                    rating: None,
                    time: BLITZ,
                    rated: false,
                    color: ColorChoice::Random,
                });
            }
            for _ in 0..rng.random_range(0..4) * burst {
                let mut st = hub.lock();
                let n = rng.random_range(0..st.seeks.len().max(1));
                if let Some(id) = st.seeks.keys().nth(n).copied() {
                    st.remove_seek(id);
                }
            }
            match rng.random_range(0..6) {
                0 => people.push(sign_in()),
                1 if people.len() > 6 => {
                    let gone = people.swap_remove(rng.random_range(0..people.len()));
                    hub.disconnect(gone.0.conn);
                }
                2 => {
                    let mut st = hub.lock();
                    let free: Vec<_> = people
                        .iter()
                        .filter(|p| !st.at_board(&p.1.id))
                        .map(|p| p.1.clone())
                        .take(2)
                        .collect();
                    if let Ok([a, b]) = <[Account; 2]>::try_from(free) {
                        hub.start_game(
                            &mut st,
                            format!("g{round:04}"),
                            (a, ColorChoice::White, b, BLITZ, false),
                        );
                    }
                }
                3 | 4 => {
                    let playing = hub
                        .lock()
                        .playing
                        .iter()
                        .next()
                        .map(|(p, g)| (p.clone(), g.clone()));
                    if let Some((id, game)) = playing {
                        let me = people.iter().find(|p| p.1.id == id).map(|p| p.1.clone());
                        if let Some(me) = me {
                            hub.resign(&me, &game).unwrap();
                        }
                    }
                }
                _ => {}
            }
            if rng.random_range(0..3) > 0 {
                continue;
            }
            hub.lock().send_lobby();
            for (fake, me, view) in &mut people {
                fake.queued();
                // Some are slow to read.
                if rng.random_range(0..4) == 0 {
                    continue;
                }
                while let Some(msg) = fake.lobby() {
                    if msg["t"] == "lobby" {
                        whole += 1
                    } else {
                        changes += 1
                    }
                    follow(view, &me.name, msg);
                }
                let st = hub.lock();
                if st.at_board(&me.id) {
                    continue;
                }
                let now = st.lobby_for(&st.lobby(), &me.id);
                let now: serde_json::Value = serde_json::from_str(now.as_str()).unwrap();
                let ids = |v: &serde_json::Value, kind: &str| -> Vec<serde_json::Value> {
                    v[kind]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|x| x["id"].clone())
                        .collect()
                };
                for kind in ["seeks", "games"] {
                    assert_eq!(ids(view, kind), ids(&now, kind), "{kind} in round {round}");
                }
                assert_eq!(view["online"], now["online"]);
            }
        }
        (whole, changes)
    }

    #[tokio::test]
    async fn one_more_online_can_wait_but_a_new_seek_cannot() {
        let hub = quiet_hub();
        let mut a = Fake::with(&hub, LatestLobby::new(true));
        hub.guest(a.conn).unwrap();
        assert_eq!(a.queued().len(), 3);
        let (b, b_acc) = Fake::guest(&hub);
        assert_eq!(hub.lock().send_lobby_changes(false), None);
        assert!(a.lobby().is_none());
        hub.seek(b.conn, b_acc, BLITZ, false, ColorChoice::Random)
            .unwrap();
        assert!(hub.lock().send_lobby_changes(false).is_some());
        let msg = a.lobby().unwrap();
        assert_eq!(msg["t"], "lobby_changes");
        assert_eq!(msg["seeks"].as_array().unwrap().len(), 1);
        assert_eq!(msg["online"], 2);
        // The app from before gets it whole, and only that way.
        assert!(b.lobby().is_none());
        hub.lock().send_lobby_whole();
        assert_eq!(b.lobby().unwrap()["t"], "lobby");
        assert!(a.lobby().is_none());
    }

    #[tokio::test]
    async fn players_get_the_lobby_when_their_game_ends_not_during_it() {
        let hub = quiet_hub();
        let (mut a, a_acc) = Fake::guest(&hub);
        let (mut b, b_acc) = Fake::guest(&hub);
        let (c, c_acc) = Fake::guest(&hub);
        hub.seek(a.conn, a_acc.clone(), BLITZ, false, ColorChoice::White)
            .unwrap();
        let seek = *hub.lock().seeks.keys().next().unwrap();
        hub.accept_seek(b.conn, b_acc, seek).unwrap();
        let game = a.queued().into_iter().find(|m| m["t"] == "game").unwrap()["game"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        b.queued();
        for f in [&a, &b, &c] {
            f.lobby.clear();
        }
        hub.seek(c.conn, c_acc, BLITZ, false, ColorChoice::Random)
            .unwrap();
        hub.lock().send_lobby();
        assert!(a.lobby().is_none() && b.lobby().is_none());
        let seen = c.lobby().unwrap();
        assert_eq!(seen["games"].as_array().unwrap().len(), 1);
        assert_eq!(seen["seeks"].as_array().unwrap().len(), 1);
        // White resigns (before both have moved, so it aborts): both get
        // the lobby at once, without waiting for the next update.
        hub.resign(&a_acc, &game).unwrap();
        for f in [&a, &b] {
            let lobby = f.lobby().expect("no lobby when the game ended");
            assert_eq!(lobby["games"].as_array().unwrap().len(), 0);
            assert_eq!(seek_ids(&lobby), seek_ids(&seen));
        }
        assert!(a.queued().iter().any(|m| m["t"] == "ended"));
        hub.counts();
    }

    #[test]
    fn seeks_and_challenges_need_the_sender_still_signed_in() {
        let hub = quiet_hub();
        let (a, me) = Fake::guest(&hub);
        let (mut d, d_acc) = Fake::guest(&hub);
        hub.seek(d.conn, d_acc.clone(), BLITZ, false, ColorChoice::Random)
            .unwrap();
        let theirs = *hub.lock().seeks.keys().next().unwrap();
        // `a`'s message was read while signed in; then another connection
        // with the same session signed out.
        hub.lock().detach(a.conn);
        let refused = Err(NOT_SIGNED_IN.to_owned());
        assert_eq!(
            hub.seek(a.conn, me.clone(), BLITZ, false, ColorChoice::Random),
            refused
        );
        assert_eq!(hub.accept_seek(a.conn, me.clone(), theirs), refused);
        assert_eq!(
            hub.challenge(
                a.conn,
                me.clone(),
                &d_acc.name,
                BLITZ,
                false,
                ColorChoice::Random
            ),
            refused
        );
        assert_eq!(hub.counts().seeks, 1);
        assert_eq!(hub.counts().challenges, 0);
        assert_eq!(hub.counts().live_games, 0);

        // Leftovers of an account gone (as the race used to leave) are
        // cleared by the sweep, as leaving would have.
        {
            let mut st = hub.lock();
            let id = st.next_id();
            st.add_seek(Seek {
                id,
                by: me.clone(),
                rating: None,
                time: BLITZ,
                rated: false,
                color: ColorChoice::Random,
            });
            let id = st.next_id();
            st.add_challenge(Challenge {
                id,
                from: me.clone(),
                to: d_acc.clone(),
                time: BLITZ,
                rated: false,
                color: ColorChoice::Random,
                rematch_of: None,
            });
        }
        d.queued();
        hub.lock().lobby_dirty = false;
        hub.sweep(Instant::now());
        let counts = hub.counts();
        assert_eq!((counts.seeks, counts.challenges), (1, 0));
        assert!(hub.lock().seeks.contains_key(&theirs));
        let gone = d.queued();
        assert_eq!(gone.len(), 1, "{gone:?}");
        assert_eq!(gone[0]["t"], "challenge_gone");
        assert!(hub.lock().lobby_dirty);
    }

    /// The first queued message of type `t`.
    fn find(msgs: &[serde_json::Value], t: &str) -> Option<serde_json::Value> {
        msgs.iter().find(|m| m["t"] == t).cloned()
    }

    #[tokio::test]
    async fn rated_results_go_out_before_the_lobby() {
        let hub = quiet_hub();
        let mut players = Vec::new();
        for name in ["alice", "bob"] {
            let id = hub.store.create_user(name, "x").unwrap();
            let fake = Fake::new(&hub);
            let account = Account {
                id: AccountId::User(id),
                name: name.into(),
            };
            hub.sign_in(fake.conn, account.clone(), format!("token-{name}"));
            players.push((fake, account));
        }
        let [(mut a, alice), (mut b, bob)] = <[_; 2]>::try_from(players).ok().unwrap();
        hub.seek(a.conn, alice.clone(), BLITZ, true, ColorChoice::White)
            .unwrap();
        let seek = *hub.lock().seeks.keys().next().unwrap();
        hub.accept_seek(b.conn, bob.clone(), seek).unwrap();
        let game = find(&a.queued(), "game").unwrap()["game"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        hub.play(&alice, &game, "e2e4", 0).unwrap();
        hub.play(&bob, &game, "e7e5", 1).unwrap();
        // Hold up the saving thread: the result waits for the new ratings.
        let (release, held) = mpsc::channel::<()>();
        hub.saves
            .send(Box::new(move || {
                let _ = held.recv();
            }))
            .unwrap();
        hub.resign(&bob, &game).unwrap();
        hub.lock().send_lobby();
        for f in [&mut a, &mut b] {
            assert!(find(&f.queued(), "ended").is_none());
            assert!(f.lobby().is_none(), "the lobby came before the result");
        }
        release.send(()).unwrap();
        hub.wait_for_saves();
        for f in [&mut a, &mut b] {
            let ended = find(&f.queued(), "ended").expect("no result");
            assert!(ended["ratings"].is_object(), "{ended}");
            assert!(f.lobby().is_some(), "no lobby after the result");
        }
        hub.counts();
    }

    #[tokio::test]
    async fn a_player_at_the_board_is_not_sent_the_lobby_on_starting_or_coming_back() {
        let hub = quiet_hub();
        let (mut a, a_acc) = Fake::guest(&hub);
        let token = find(&a.queued(), "session").unwrap()["token"]
            .as_str()
            .unwrap()
            .to_owned();
        let (mut b, b_acc) = Fake::guest(&hub);
        hub.seek(a.conn, a_acc.clone(), BLITZ, false, ColorChoice::White)
            .unwrap();
        // A lobby waits for both when the game starts; it is dropped.
        hub.lock().send_lobby();
        let seek = *hub.lock().seeks.keys().next().unwrap();
        hub.accept_seek(b.conn, b_acc, seek).unwrap();
        assert!(a.lobby().is_none() && b.lobby().is_none());
        b.queued();
        // White's app reconnects mid-game: the board, and no lobby before
        // it or waiting.
        let mut back = Fake::new(&hub);
        hub.resume(back.conn, token.clone()).unwrap();
        let kinds: Vec<String> = back
            .queued()
            .iter()
            .map(|m| m["t"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(kinds, ["welcome", "session", "game"]);
        hub.lock().send_lobby();
        assert!(back.lobby().is_none());
        // Once the result has gone, a sign-in gets the lobby again.
        let game = find(&a.queued(), "game").unwrap()["game"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        hub.resign(&a_acc, &game).unwrap();
        assert!(find(&back.queued(), "ended").is_some());
        assert!(back.lobby().is_some());
        let again = Fake::new(&hub);
        let mut again = again;
        hub.resume(again.conn, token).unwrap();
        let kinds: Vec<String> = again
            .queued()
            .iter()
            .map(|m| m["t"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(kinds, ["welcome", "session", "lobby"]);
    }

    #[tokio::test]
    async fn the_same_seek_again_is_not_another() {
        let hub = quiet_hub();
        let (a, acc) = Fake::guest(&hub);
        let seek = |color| hub.seek(a.conn, acc.clone(), BLITZ, false, color);
        for _ in 0..5 {
            seek(ColorChoice::Random).unwrap();
        }
        assert_eq!(hub.lock().seeks.len(), 1);
        seek(ColorChoice::White).unwrap();
        assert_eq!(hub.lock().seeks.len(), 2);
    }

    #[tokio::test]
    async fn open_seeks_are_capped_in_all() {
        let hub = quiet_hub();
        let (a, a_acc) = Fake::guest(&hub);
        let (b, b_acc) = Fake::guest(&hub);
        hub.seek(a.conn, a_acc.clone(), BLITZ, false, ColorChoice::Random)
            .unwrap();
        {
            let mut st = hub.lock();
            for i in 0..MAX_OPEN_SEEKS as u64 - 1 {
                let id = st.next_id();
                st.add_seek(Seek {
                    id,
                    by: guest(10_000 + i),
                    rating: None,
                    time: BLITZ,
                    rated: false,
                    color: ColorChoice::Random,
                });
            }
        }
        let refused = hub.seek(b.conn, b_acc.clone(), BLITZ, false, ColorChoice::Random);
        assert!(refused.unwrap_err().contains("too many open seeks"));
        assert_eq!(hub.lock().seeks.len(), MAX_OPEN_SEEKS);
        // The oldest seek is far too old to be listed, but its owner still
        // sees it, and cancelling it makes room.
        let own = hub.lock().seek_ids[&a_acc.id][0];
        let lobby = hub.lock().lobby();
        let everyone: serde_json::Value = serde_json::from_str(lobby.text.as_str()).unwrap();
        assert!(!seek_ids(&everyone).contains(&own));
        let text = hub.lock().lobby_for(&lobby, &a_acc.id);
        let mine: serde_json::Value = serde_json::from_str(text.as_str()).unwrap();
        assert!(seek_ids(&mine).contains(&own));
        hub.handle(a.conn, ClientMsg::CancelSeek { id: own }).await;
        hub.seek(b.conn, b_acc, BLITZ, false, ColorChoice::Random)
            .unwrap();
    }

    #[cfg(debug_assertions)]
    #[test]
    #[should_panic(expected = "seeks missing from seek_ids")]
    fn a_broken_index_is_caught_after_a_sweep() {
        let hub = quiet_hub();
        hub.lock().seeks.insert(
            1,
            Seek {
                id: 1,
                by: guest(1),
                rating: None,
                time: BLITZ,
                rated: false,
                color: ColorChoice::Random,
            },
        );
        hub.sweep(Instant::now());
    }
}
