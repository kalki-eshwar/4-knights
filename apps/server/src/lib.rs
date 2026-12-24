//! Online play server for 4Knights.
//!
//! Clients connect a WebSocket to `/ws` and exchange the JSON messages in
//! [`protocol`]. The server owns the truth: it checks every move, runs the
//! clocks, rates games with Glicko-2 and stores accounts and finished games
//! in SQLite. `GET /games/{id}` returns a game's PGN.
//!
//! [`accounts`] adds accounts over HTTPS with storage for people's encrypted
//! files ([`cloud`]), and `website` the app for a browser. `people` has friends
//! and profiles, `show` what a shared link opens, and `restart` announces
//! updates and ends games before them.

pub mod accounts;
pub mod clock;
pub mod cloud;
pub mod game;
pub mod glicko;
pub mod hub;
pub mod limits;
mod mail;
mod people;
pub mod protocol;
mod restart;
mod show;
pub mod store;
mod website;

use std::future::Future;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::ws::{Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::sync::{Notify, mpsc};

pub use accounts::clean_note;
pub use hub::{Config, Counts, Hub, LatestLobby, Refusal, Slot, invitation_code};
pub use restart::Waited;

/// The product's name: sent to clients in `welcome` and written as the PGN
/// `Site` (both through [`Config::name`], which defaults to it).
pub const PRODUCT_NAME: &str = "4Knights";
use protocol::ClientMsg;

/// A silent client is dropped after this long. The server pings more often,
/// and clients answer pings automatically.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const PING_EVERY: Duration = Duration::from_secs(25);
const MAX_MESSAGE: usize = 64 * 1024;
/// Room for reading from each socket. The WebSocket library's default
/// (128 KiB) is set aside for every connection when it opens: 1.3 GB for
/// 10,000 clients, whose messages are a few hundred bytes. Longer messages
/// (up to `MAX_MESSAGE`) still arrive; they are read in several steps.
const READ_BUFFER: usize = 8 * 1024;
/// Messages waiting to be written to one client. A client that falls this
/// far behind (it stopped reading) is dropped. The lobby does not count:
/// only the newest one waits, outside the queue (see `hub::LatestLobby`).
const OUTBOX: usize = 256;
/// Messages a client may send: a steady rate, with bursts up to `BURST`.
const RATE_PER_SEC: f64 = 8.0;
const BURST: f64 = 40.0;

/// Serves the router on `listener` until `shutdown` completes. Use this
/// rather than `axum::serve` with `router`: limits per address need each
/// connection's address.
pub async fn serve(
    listener: tokio::net::TcpListener,
    hub: Arc<Hub>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    axum::serve(
        listener,
        router(hub).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await
}

pub fn router(hub: Arc<Hub>) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok\n" }))
        .route("/ws", get(upgrade))
        .merge(Router::new().route("/games/{id}", get(game_pgn)).layer(
            axum::middleware::from_fn_with_state(Arc::clone(&hub), accounts::guard),
        ))
        .merge(accounts::router(Arc::clone(&hub)))
        .fallback(get(website::serve))
        .with_state(hub)
}

async fn game_pgn(State(hub): State<Arc<Hub>>, Path(id): Path<String>) -> Response {
    let id = id.trim_end_matches(".pgn");
    match hub.pgn(id) {
        Some(pgn) => (
            [(
                header::CONTENT_TYPE,
                "application/x-chess-pgn; charset=utf-8",
            )],
            pgn,
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, "There is no such game.\n").into_response(),
    }
}

#[derive(Deserialize)]
struct Wants {
    /// `changes`: this app takes the lobby as changes. Older ones say
    /// nothing and get it whole each time.
    lobby: Option<String>,
}

async fn upgrade(
    State(hub): State<Arc<Hub>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(wants): Query<Wants>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let ip = limits::client_ip(peer.ip(), &headers, hub.config().trust_proxy);
    let slot = match hub.admit(ip) {
        Ok(slot) => slot,
        Err(why) => {
            let status = match why {
                Refusal::Full => StatusCode::SERVICE_UNAVAILABLE,
                Refusal::TooManyFromAddress => StatusCode::TOO_MANY_REQUESTS,
            };
            return (status, why.message()).into_response();
        }
    };
    // The frame limit matters as much as the message limit: a frame's
    // header names its length, and without a limit of its own the socket
    // would set aside that much memory (up to 16 MiB) and wait for it.
    ws.max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .read_buffer_size(READ_BUFFER)
        .on_upgrade(move |socket| {
            let changes = wants.lobby.as_deref() == Some("changes");
            client(socket, hub, slot, LatestLobby::new(changes))
        })
}

/// A token bucket: allows `RATE_PER_SEC` messages a second on average.
struct RateLimit {
    tokens: f64,
    last: Instant,
}

impl RateLimit {
    fn new() -> RateLimit {
        RateLimit {
            tokens: BURST,
            last: Instant::now(),
        }
    }

    fn allow(&mut self) -> bool {
        let now = Instant::now();
        let refill = now.duration_since(self.last).as_secs_f64() * RATE_PER_SEC;
        self.tokens = (self.tokens + refill).min(BURST);
        self.last = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

/// The next message to write to a client: a ping when one is due, else the
/// next message queued, and only when nothing is queued the newest lobby.
/// So moves never wait behind lobbies, and a lobby queued (the one sent on
/// signing in) always goes before the newer one waiting. None once the
/// queue is closed.
async fn next_out(
    rx: &mut mpsc::Receiver<Utf8Bytes>,
    lobby: &LatestLobby,
    ping: &mut tokio::time::Interval,
) -> Option<Message> {
    loop {
        tokio::select! {
            biased;
            _ = ping.tick() => return Some(Message::Ping(Default::default())),
            msg = rx.recv() => return msg.map(Message::Text),
            () = lobby.ready() => {
                if let Some(text) = lobby.take() {
                    return Some(Message::Text(text));
                }
            }
        }
    }
}

/// Runs one connection. `slot` is its place on the server, given back
/// when this returns.
async fn client(socket: WebSocket, hub: Arc<Hub>, slot: Slot, lobby: LatestLobby) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::channel::<Utf8Bytes>(OUTBOX);
    let kick = Arc::new(Notify::new());
    let lobby = Arc::new(lobby);
    let conn = hub.connect(tx, Arc::clone(&kick), Arc::clone(&lobby), slot.from());

    let counter = Arc::clone(&hub);
    let mut writer = tokio::spawn(async move {
        let mut ping = tokio::time::interval(PING_EVERY);
        ping.tick().await;
        while let Some(msg) = next_out(&mut rx, &lobby, &mut ping).await {
            if let Message::Text(text) = &msg {
                counter.count_sent(text.len() + hub::MESSAGE_OVERHEAD);
            }
            if sink.send(msg).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });

    let reader = async {
        let mut limit = RateLimit::new();
        loop {
            let msg = match tokio::time::timeout(IDLE_TIMEOUT, stream.next()).await {
                Ok(Some(Ok(msg))) => msg,
                // Too long, or not a WebSocket frame: say why before closing.
                Ok(Some(Err(e))) => {
                    hub.reject(conn, format!("Could not read that message: {e}"));
                    break;
                }
                Ok(None) | Err(_) => break,
            };
            // Every frame counts, pings too: each one costs the server a
            // reply. Pongs answer the server's own pings, a few a minute.
            if !matches!(msg, Message::Close(_)) && !limit.allow() {
                hub.reject(conn, "Too many messages; disconnecting.".into());
                // Read (and drop) what is still coming for a moment while
                // the error goes out: closing with unread data makes the
                // OS reset the connection, and the client may lose the
                // error.
                let drain = async { while let Some(Ok(_)) = stream.next().await {} };
                let _ = tokio::time::timeout(Duration::from_secs(1), drain).await;
                break;
            }
            match msg {
                Message::Text(text) => match serde_json::from_str::<ClientMsg>(text.as_str()) {
                    Ok(msg) => hub.handle(conn, msg).await,
                    Err(e) => hub.reject(conn, format!("Could not read that message: {e}")),
                },
                Message::Binary(_) => {
                    hub.reject(conn, "Send messages as JSON text, not binary.".into());
                }
                Message::Close(_) => break,
                Message::Ping(_) | Message::Pong(_) => {}
            }
        }
    };

    let writer_done = tokio::select! {
        _ = reader => false,
        _ = &mut writer => true,
        _ = kick.notified() => false,
    };
    // Dropping the connection's sender lets the writer send what is queued
    // (such as an error saying why) and close. A client that is not reading
    // gets a moment, then is cut off.
    hub.disconnect(conn);
    if !writer_done
        && tokio::time::timeout(Duration::from_secs(2), &mut writer)
            .await
            .is_err()
    {
        writer.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn queued_messages_go_out_first_and_only_the_newest_lobby_after() {
        let (tx, mut rx) = mpsc::channel(8);
        let lobby = LatestLobby::default();
        let mut ping = tokio::time::interval(Duration::from_secs(3600));
        ping.tick().await;
        tx.send("move 1".into()).await.unwrap();
        lobby.put("lobby 1".into());
        tx.send("move 2".into()).await.unwrap();
        lobby.put("lobby 2".into());
        let mut out = Vec::new();
        for _ in 0..3 {
            match next_out(&mut rx, &lobby, &mut ping).await {
                Some(Message::Text(text)) => out.push(text.to_string()),
                other => panic!("{other:?}"),
            }
        }
        assert_eq!(out, ["move 1", "move 2", "lobby 2"]);
        // Nothing waits now; a new lobby goes out on its own.
        lobby.put("lobby 3".into());
        let next = next_out(&mut rx, &lobby, &mut ping).await;
        assert!(matches!(next, Some(Message::Text(t)) if t == "lobby 3"));
        // Once the queue closes, a lobby still waiting is not sent.
        lobby.put("lobby 4".into());
        drop(tx);
        assert!(next_out(&mut rx, &lobby, &mut ping).await.is_none());
    }
}
