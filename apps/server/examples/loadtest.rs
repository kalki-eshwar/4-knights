//! Load test for a running `sq-server`: many idle signed-in clients, guest
//! games played at once with real moves and clocks (half started through
//! seeks, half through challenges), spectators, chat, and sign-ins with
//! passwords. Prints message latency (a move sent until the opponent
//! receives it), lobby traffic and anything that went wrong.
//!
//! ```text
//! sq-server --port 18765 --db /tmp/load.sqlite --max-per-address 100000 &
//! cargo run --release -p sq-server --example loadtest -- \
//!     --url ws://127.0.0.1:18765/ws --idle 3000 --games 300 --watchers 300 \
//!     --users 40 --users-db /tmp/load.sqlite
//! ```
//!
//! `--users-db` creates the accounts directly in the server's database
//! before the run (the server allows only a few new accounts per address
//! an hour); pass the same file the server uses. Measure the server's
//! memory and CPU from outside (`ps -o rss,%cpu -p <pid>`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use clap::Parser;
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use serde_json::{Value, json};
use sq_rules::Position;
use tokio::net::TcpStream;
use tokio::sync::{Semaphore, mpsc};
use tokio_tungstenite::tungstenite::{Message, Utf8Bytes};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

#[derive(Parser, Clone)]
struct Args {
    #[arg(long, default_value = "ws://127.0.0.1:18765/ws")]
    url: String,
    /// Signed-in guests that only read (the lobby, mostly).
    #[arg(long, default_value_t = 1000)]
    idle: usize,
    /// Games played at once by pairs of guests.
    #[arg(long, default_value_t = 100)]
    games: usize,
    /// Guests watching a game each.
    #[arg(long, default_value_t = 100)]
    watchers: usize,
    /// Plies each game lasts before White or Black resigns.
    #[arg(long, default_value_t = 60)]
    plies: u32,
    /// Think time per move, in milliseconds (uniform up to this).
    #[arg(long, default_value_t = 1500)]
    think_ms: u64,
    /// Accounts that sign in with a password at the start.
    #[arg(long, default_value_t = 0)]
    users: usize,
    /// Create the accounts in this server database file first.
    #[arg(long)]
    users_db: Option<std::path::PathBuf>,
    /// Seconds to stay connected after the games end.
    #[arg(long, default_value_t = 5)]
    linger: u64,
}

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Default)]
struct Metrics {
    connected: AtomicU64,
    connect_failures: AtomicU64,
    disconnected_early: AtomicU64,
    errors: AtomicU64,
    lobby_msgs: AtomicU64,
    lobby_bytes: AtomicU64,
    moves_sent: AtomicU64,
    moves_seen_by_opponent: AtomicU64,
    moves_seen_by_watchers: AtomicU64,
    chat_sent: AtomicU64,
    chat_received: AtomicU64,
    games_started: AtomicU64,
    games_ended: AtomicU64,
    clock_anomalies: AtomicU64,
    latencies_us: Mutex<Vec<u64>>,
    login_ms: Mutex<Vec<u64>>,
    endings: Mutex<HashMap<String, u64>>,
    error_texts: Mutex<HashMap<String, u64>>,
}

impl Metrics {
    fn error(&self, text: &str) {
        self.errors.fetch_add(1, Relaxed);
        *self
            .error_texts
            .lock()
            .unwrap()
            .entry(text.chars().take(80).collect())
            .or_default() += 1;
    }
}

/// One connection. A task reads the socket all the time, as a real client
/// does, so the server never sees a client that stopped reading.
struct Client {
    sink: SplitSink<Ws, Message>,
    rx: mpsc::UnboundedReceiver<Utf8Bytes>,
    name: String,
    m: Arc<Metrics>,
    /// Parse lobby messages (only needed while looking for a seek).
    want_lobby: bool,
}

impl Client {
    async fn connect(url: &str, m: &Arc<Metrics>, gate: &Semaphore) -> Option<Client> {
        let _permit = gate.acquire().await.ok()?;
        let ws = match tokio::time::timeout(Duration::from_secs(30), connect_async(url)).await {
            Ok(Ok((ws, _))) => ws,
            Ok(Err(e)) => {
                m.connect_failures.fetch_add(1, Relaxed);
                m.error(&format!("connect: {e}"));
                return None;
            }
            Err(_) => {
                m.connect_failures.fetch_add(1, Relaxed);
                m.error("connect: timed out");
                return None;
            }
        };
        m.connected.fetch_add(1, Relaxed);
        let (sink, mut stream) = ws.split();
        let (tx, rx) = mpsc::unbounded_channel();
        let counts = Arc::clone(m);
        tokio::spawn(async move {
            while let Some(Ok(msg)) = stream.next().await {
                if let Message::Text(text) = msg {
                    if text.starts_with(r#"{"t":"lobby""#) {
                        counts.lobby_msgs.fetch_add(1, Relaxed);
                        counts.lobby_bytes.fetch_add(text.len() as u64, Relaxed);
                    }
                    if tx.send(text).is_err() {
                        break;
                    }
                }
            }
        });
        let mut c = Client {
            sink,
            rx,
            name: String::new(),
            m: Arc::clone(m),
            want_lobby: true,
        };
        c.expect("welcome").await?;
        Some(c)
    }

    async fn send(&mut self, v: Value) -> bool {
        self.sink
            .send(Message::Text(v.to_string().into()))
            .await
            .is_ok()
    }

    /// The next message's text, `Err` after `wait`, `Ok(None)` when closed.
    async fn next_text(&mut self, wait: Duration) -> Result<Option<Utf8Bytes>, ()> {
        tokio::time::timeout(wait, self.rx.recv())
            .await
            .map_err(|_| ())
    }

    /// The next JSON message. None when closed.
    async fn next(&mut self, wait: Duration) -> Option<Value> {
        let until = Instant::now() + wait;
        let text = loop {
            let left = until.saturating_duration_since(Instant::now());
            match self.next_text(left).await {
                Ok(Some(text)) if !self.want_lobby && text.starts_with(r#"{"t":"lobby""#) => {}
                Ok(text) => break text?,
                Err(()) => return Some(json!({"t": "timeout"})),
            }
        };
        let v: Value = serde_json::from_str(text.as_str()).ok()?;
        if v["t"] == "error" {
            self.m.error(v["message"].as_str().unwrap_or("?"));
        }
        Some(v)
    }

    /// The next message of type `t`, within 60 s in all (other messages,
    /// such as lobbies, keep coming meanwhile).
    async fn expect(&mut self, t: &str) -> Option<Value> {
        let until = Instant::now() + Duration::from_secs(60);
        loop {
            let v = self
                .next(until.saturating_duration_since(Instant::now()))
                .await?;
            if v["t"] == t {
                return Some(v);
            }
            if v["t"] == "timeout" {
                self.m.error(&format!("no {t} within 60 s"));
                return None;
            }
        }
    }

    async fn guest(url: &str, m: &Arc<Metrics>, gate: &Semaphore) -> Option<Client> {
        let mut c = Client::connect(url, m, gate).await?;
        c.send(json!({"t": "guest"})).await;
        let s = c.expect("session").await?;
        c.name = s["user"]["name"].as_str()?.to_owned();
        Some(c)
    }

    /// Reads until the connection closes or `stop` is set.
    async fn drain(mut self, stop: Arc<AtomicBool>) {
        while !stop.load(Relaxed) {
            match self.next_text(Duration::from_millis(500)).await {
                Ok(None) => {
                    self.m.disconnected_early.fetch_add(1, Relaxed);
                    return;
                }
                Ok(Some(text)) if text.starts_with(r#"{"t":"moved""#) => {
                    self.m.moves_seen_by_watchers.fetch_add(1, Relaxed);
                }
                Ok(Some(text)) if text.starts_with(r#"{"t":"error""#) => {
                    let v: Value = serde_json::from_str(text.as_str()).unwrap_or_default();
                    self.m.error(v["message"].as_str().unwrap_or("?"));
                }
                _ => {}
            }
        }
        let _ = self.sink.close().await;
    }
}

/// What both players of one game share, for measuring latency.
#[derive(Default)]
struct Shared {
    /// Ply of the move just sent, and when.
    sent: Mutex<Option<(u32, Instant)>>,
}

struct ClockSeen {
    white: i64,
    black: i64,
}

async fn play_side(
    mut c: Client,
    game: Value,
    shared: Arc<Shared>,
    args: Args,
    until: Instant,
) -> Client {
    let m = Arc::clone(&c.m);
    let id = game["game"]["id"].as_str().unwrap_or_default().to_owned();
    let me = game["game"]["you"].as_str().unwrap_or_default().to_owned();
    let inc_ms = game["game"]["time"]["increment"].as_i64().unwrap_or(0) * 1000;
    let mut fen = game["game"]["fen"].as_str().unwrap_or_default().to_owned();
    let mut ply = game["game"]["moves"].as_array().map_or(0, |v| v.len()) as u32;
    let mut last_clock: Option<ClockSeen> = None;
    m.games_started.fetch_add(1, Relaxed);
    let mut deadline: Option<Instant> = None;
    // A move (or resignation) sent and not yet answered: wait for it
    // rather than move again from the same position.
    let mut sent = false;
    loop {
        let pos = Position::from_fen(&fen).ok();
        let my_turn = pos
            .as_ref()
            .is_some_and(|p| (p.turn() == sq_rules::Color::White) == (me == "white"));
        if my_turn && deadline.is_none() && !sent {
            let think = rand::rng().random_range(50..args.think_ms.max(51));
            deadline = Some(Instant::now() + Duration::from_millis(think));
        }
        let wait = deadline
            .map(|d| d.saturating_duration_since(Instant::now()))
            .unwrap_or(Duration::from_secs(90));
        let msg = c.next(wait.max(Duration::from_millis(1))).await;
        let Some(msg) = msg else {
            m.disconnected_early.fetch_add(1, Relaxed);
            return c;
        };
        match msg["t"].as_str().unwrap_or("") {
            "timeout" if deadline.is_some() => {
                deadline = None;
                let pos = pos.expect("my turn implies a position");
                sent = true;
                if ply >= args.plies || Instant::now() > until {
                    c.send(json!({"t": "resign", "game": id})).await;
                    continue;
                }
                if ply % 10 == 4 {
                    c.send(json!({"t": "chat", "game": id, "text": format!("ply {ply}")}))
                        .await;
                    m.chat_sent.fetch_add(1, Relaxed);
                }
                let moves = pos.legal_moves();
                let mv = moves[rand::rng().random_range(0..moves.len())];
                let uci = pos.uci(mv);
                *shared.sent.lock().unwrap() = Some((ply, Instant::now()));
                c.send(json!({"t": "move", "game": id, "uci": uci, "ply": ply}))
                    .await;
                m.moves_sent.fetch_add(1, Relaxed);
            }
            "timeout" => {
                m.error("player heard nothing for 90 s");
                return c;
            }
            "error" => sent = false,
            "moved" if msg["game"] == id.as_str() => {
                let new_ply = msg["ply"].as_u64().unwrap_or(0) as u32;
                let mover_white = new_ply % 2 == 1;
                let i_moved = mover_white == (me == "white");
                if !i_moved
                    && let Some((p, at)) = *shared.sent.lock().unwrap()
                    && p + 1 == new_ply
                {
                    m.latencies_us
                        .lock()
                        .unwrap()
                        .push(at.elapsed().as_micros() as u64);
                    m.moves_seen_by_opponent.fetch_add(1, Relaxed);
                }
                // The clock of the side that did not move must not have
                // changed; the mover's can only have gained the increment.
                let now_clock = ClockSeen {
                    white: msg["clock"]["white"].as_i64().unwrap_or(-1),
                    black: msg["clock"]["black"].as_i64().unwrap_or(-1),
                };
                if let Some(prev) = &last_clock
                    && new_ply > 2
                {
                    let (mover_before, mover_after, other_before, other_after) = if mover_white {
                        (prev.white, now_clock.white, prev.black, now_clock.black)
                    } else {
                        (prev.black, now_clock.black, prev.white, now_clock.white)
                    };
                    if mover_after > mover_before + inc_ms + 5
                        || (other_after - other_before).abs() > 5
                        || mover_after < 0
                    {
                        m.clock_anomalies.fetch_add(1, Relaxed);
                    }
                }
                last_clock = Some(now_clock);
                ply = new_ply;
                fen = msg["fen"].as_str().unwrap_or_default().to_owned();
                deadline = None;
                sent = false;
            }
            "chat" if msg["game"] == id.as_str() => {
                if msg["line"]["from"] != c.name.as_str() {
                    m.chat_received.fetch_add(1, Relaxed);
                }
            }
            "ended" if msg["game"] == id.as_str() => {
                if me == "white" {
                    m.games_ended.fetch_add(1, Relaxed);
                    *m.endings
                        .lock()
                        .unwrap()
                        .entry(msg["reason"].as_str().unwrap_or("?").to_owned())
                        .or_default() += 1;
                }
                return c;
            }
            _ => {}
        }
    }
}

/// Starts one game between two fresh guests (through a seek or a
/// challenge) and plays it out.
async fn pair(
    n: usize,
    args: Args,
    m: Arc<Metrics>,
    gate: Arc<Semaphore>,
    games: Arc<Mutex<Vec<String>>>,
    until: Instant,
) -> Vec<Client> {
    let (Some(mut a), Some(mut b)) = (
        Client::guest(&args.url, &m, &gate).await,
        Client::guest(&args.url, &m, &gate).await,
    ) else {
        return Vec::new();
    };
    let time = json!({"initial": 300, "increment": 2});
    if n.is_multiple_of(2) {
        a.send(json!({"t": "seek", "time": time, "color": "white"}))
            .await;
        // Find a's seek in the lobby. Lobbies keep coming whether or not
        // it is listed, so give up after a while rather than wait forever.
        let until = Instant::now() + Duration::from_secs(60);
        let seek = loop {
            let left = until.saturating_duration_since(Instant::now());
            let lobby = match b.next(left).await {
                Some(msg) if msg["t"] == "lobby" => msg,
                Some(msg) if msg["t"] != "timeout" => continue,
                Some(_) => {
                    m.error("seek not in the lobby within 60 s");
                    return Vec::new();
                }
                None => {
                    m.disconnected_early.fetch_add(1, Relaxed);
                    return Vec::new();
                }
            };
            if let Some(s) = lobby["seeks"]
                .as_array()
                .and_then(|s| s.iter().find(|s| s["by"] == a.name.as_str()))
            {
                break s["id"].as_u64().unwrap_or(0);
            }
        };
        b.send(json!({"t": "accept_seek", "id": seek})).await;
    } else {
        a.send(json!({"t": "challenge", "to": b.name, "time": time, "color": "white"}))
            .await;
        let Some(ch) = b.expect("challenge").await else {
            return Vec::new();
        };
        b.send(json!({"t": "accept_challenge", "id": ch["challenge"]["id"]}))
            .await;
    }
    a.want_lobby = false;
    b.want_lobby = false;
    let (Some(ga), Some(gb)) = (a.expect("game").await, b.expect("game").await) else {
        return Vec::new();
    };
    games
        .lock()
        .unwrap()
        .push(ga["game"]["id"].as_str().unwrap_or_default().to_owned());
    let shared = Arc::new(Shared::default());
    let ta = tokio::spawn(play_side(a, ga, Arc::clone(&shared), args.clone(), until));
    let tb = tokio::spawn(play_side(b, gb, shared, args, until));
    let mut out = Vec::new();
    for t in [ta, tb] {
        if let Ok(c) = t.await {
            out.push(c);
        }
    }
    out
}

fn percentile(sorted: &[u64], p: f64) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    sorted[((sorted.len() - 1) as f64 * p).round() as usize]
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    let m = Arc::new(Metrics::default());
    let gate = Arc::new(Semaphore::new(200));
    let t0 = Instant::now();
    let stamp = move || format!("{:>7.1}s", t0.elapsed().as_secs_f64());

    if let Some(db) = &args.users_db {
        let store = sq_server::store::Store::open(db).expect("open the server database");
        let hash = sq_server::store::hash_password("load-test-password").expect("hash");
        for i in 0..args.users {
            let _ = store.create_user(&format!("load{i}"), &hash);
        }
    }

    // Idle clients.
    let mut idle = Vec::new();
    for _ in 0..args.idle {
        let (url, m, gate) = (args.url.clone(), Arc::clone(&m), Arc::clone(&gate));
        idle.push(tokio::spawn(
            async move { Client::guest(&url, &m, &gate).await },
        ));
    }
    let mut idle_clients = Vec::new();
    for t in idle {
        if let Ok(Some(c)) = t.await {
            idle_clients.push(c);
        }
    }
    println!("{} {} idle guests signed in", stamp(), idle_clients.len());
    let game_time = Duration::from_millis(args.think_ms * u64::from(args.plies) / 2 + 60_000);
    let until = Instant::now() + game_time;
    let stop = Arc::new(AtomicBool::new(false));
    let readers: Vec<_> = idle_clients
        .into_iter()
        .map(|c| tokio::spawn(c.drain(Arc::clone(&stop))))
        .collect();

    // Password sign-ins, all at once.
    let mut logins = Vec::new();
    for i in 0..args.users {
        let (url, m, gate) = (args.url.clone(), Arc::clone(&m), Arc::clone(&gate));
        logins.push(tokio::spawn(async move {
            let mut c = Client::connect(&url, &m, &gate).await?;
            let started = Instant::now();
            c.send(
                json!({"t": "login", "name": format!("load{i}"), "password": "load-test-password"}),
            )
            .await;
            c.expect("session").await?;
            m.login_ms
                .lock()
                .unwrap()
                .push(started.elapsed().as_millis() as u64);
            Some(c)
        }));
    }

    // Games.
    let games = Arc::new(Mutex::new(Vec::new()));
    let mut pairs = Vec::new();
    for n in 0..args.games {
        pairs.push(tokio::spawn(pair(
            n,
            args.clone(),
            Arc::clone(&m),
            Arc::clone(&gate),
            Arc::clone(&games),
            until,
        )));
    }
    let mut user_clients = Vec::new();
    for t in logins {
        if let Ok(Some(c)) = t.await {
            user_clients.push(c);
        }
    }

    // Spectators, once games are going.
    tokio::time::sleep(Duration::from_secs(5)).await;
    let ids = games.lock().unwrap().clone();
    println!(
        "{} {} games started, {} password sign-ins",
        stamp(),
        ids.len(),
        user_clients.len()
    );
    let mut watchers = Vec::new();
    for w in 0..args.watchers {
        if ids.is_empty() {
            break;
        }
        let id = ids[w % ids.len()].clone();
        let (url, m, gate) = (args.url.clone(), Arc::clone(&m), Arc::clone(&gate));
        let stop = Arc::clone(&stop);
        watchers.push(tokio::spawn(async move {
            let mut c = Client::guest(&url, &m, &gate).await?;
            c.send(json!({"t": "watch", "game": id})).await;
            c.drain(stop).await;
            Some(())
        }));
    }

    let mut finished = Vec::new();
    for t in pairs {
        if let Ok(cs) = t.await {
            finished.extend(cs);
        }
    }
    println!("{} games over", stamp());
    tokio::time::sleep(Duration::from_secs(args.linger)).await;
    stop.store(true, Relaxed);
    for w in watchers {
        let _ = w.await;
    }
    for r in readers {
        let _ = r.await;
    }
    drop(finished);
    drop(user_clients);

    let mut lat = std::mem::take(&mut *m.latencies_us.lock().unwrap());
    lat.sort_unstable();
    let mut logins = std::mem::take(&mut *m.login_ms.lock().unwrap());
    logins.sort_unstable();
    println!("{} done", stamp());
    println!(
        "connections {} (failed {}), dropped early {}",
        m.connected.load(Relaxed),
        m.connect_failures.load(Relaxed),
        m.disconnected_early.load(Relaxed)
    );
    println!(
        "games started {} (sides), ended {}: {:?}",
        m.games_started.load(Relaxed),
        m.games_ended.load(Relaxed),
        m.endings.lock().unwrap()
    );
    println!(
        "moves sent {}, seen by opponent {}, seen by watchers {}; chat sent {}, received {}",
        m.moves_sent.load(Relaxed),
        m.moves_seen_by_opponent.load(Relaxed),
        m.moves_seen_by_watchers.load(Relaxed),
        m.chat_sent.load(Relaxed),
        m.chat_received.load(Relaxed)
    );
    println!(
        "move latency (send -> opponent receives): p50 {:.2} ms, p90 {:.2} ms, p99 {:.2} ms, max {:.2} ms",
        percentile(&lat, 0.5) as f64 / 1e3,
        percentile(&lat, 0.9) as f64 / 1e3,
        percentile(&lat, 0.99) as f64 / 1e3,
        lat.last().copied().unwrap_or(0) as f64 / 1e3
    );
    println!(
        "password sign-in: p50 {} ms, p90 {} ms, max {} ms ({} done)",
        percentile(&logins, 0.5),
        percentile(&logins, 0.9),
        logins.last().copied().unwrap_or(0),
        logins.len()
    );
    println!(
        "lobby messages received: {} ({:.1} MB)",
        m.lobby_msgs.load(Relaxed),
        m.lobby_bytes.load(Relaxed) as f64 / 1e6
    );
    println!(
        "clock anomalies {}, errors {}: {:?}",
        m.clock_anomalies.load(Relaxed),
        m.errors.load(Relaxed),
        m.error_texts.lock().unwrap()
    );
}
