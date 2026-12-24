//! End-to-end tests: a real server on a local port and WebSocket clients
//! playing through it.

use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use sq_server::store::Store;
use sq_server::{Config, Counts, Hub};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

struct Server {
    addr: String,
    /// The hub, when the server runs in this process.
    hub: Option<Arc<Hub>>,
}

async fn start(config: Config) -> Server {
    let hub = Hub::new(Store::open_in_memory().unwrap(), config);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    let serving = Arc::clone(&hub);
    tokio::spawn(async move {
        sq_server::serve(listener, serving, std::future::pending())
            .await
            .unwrap();
    });
    Server {
        addr,
        hub: Some(hub),
    }
}

async fn start_default() -> Server {
    start(Config::default()).await
}

impl Server {
    async fn client(&self) -> Client {
        self.client_from("127.0.0.1").await
    }

    /// A client whose address a proxy gives (see `Config::trust_proxy`).
    async fn client_from(&self, address: &str) -> Client {
        let mut request = format!("ws://{}/ws", self.addr)
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("x-forwarded-for", address.parse().unwrap());
        let (ws, _) = connect_async(request).await.unwrap();
        let mut client = Client {
            ws,
            name: String::new(),
            token: String::new(),
        };
        client.expect("welcome").await;
        client
    }

    async fn guest(&self) -> Client {
        let mut c = self.client().await;
        c.send(json!({"t": "guest"})).await;
        c.signed_in().await;
        c
    }

    /// Waits (up to 5 s) until the server's counts pass `ok`.
    async fn wait_until(&self, ok: impl Fn(&Counts) -> bool) -> Counts {
        let hub = self.hub.as_ref().expect("a server in this process");
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let counts = hub.counts();
            if ok(&counts) {
                return counts;
            }
            assert!(Instant::now() < deadline, "still {counts:?}");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    async fn http_get(&self, path: &str) -> String {
        let mut stream = TcpStream::connect(&self.addr).await.unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    }
}

/// Each test ends by checking the hub's indexes (in debug builds).
impl Drop for Server {
    fn drop(&mut self) {
        if let Some(hub) = &self.hub
            && !std::thread::panicking()
        {
            hub.counts();
        }
    }
}

struct Client {
    ws: WebSocketStream<MaybeTlsStream<TcpStream>>,
    name: String,
    token: String,
}

impl Client {
    async fn send(&mut self, msg: Value) {
        self.ws
            .send(Message::Text(msg.to_string().into()))
            .await
            .unwrap();
    }

    async fn next(&mut self) -> Value {
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(5), self.ws.next())
                .await
                .expect("no message within 5 s")
                .expect("connection closed")
                .unwrap();
            if let Message::Text(text) = msg {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }

    /// Skips other messages until one of type `t` arrives; fails on errors.
    async fn expect(&mut self, t: &str) -> Value {
        loop {
            let msg = self.next().await;
            if msg["t"] == t {
                return msg;
            }
            assert!(
                msg["t"] != "error" || t == "error",
                "{} got {msg} waiting for {t}",
                self.name
            );
        }
    }

    async fn error(&mut self) -> String {
        self.expect("error").await["message"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    async fn signed_in(&mut self) -> Value {
        let session = self.expect("session").await;
        self.name = session["user"]["name"].as_str().unwrap().to_owned();
        self.token = session["token"].as_str().unwrap().to_owned();
        session
    }

    /// Waits for a lobby listing at least `n` seeks and returns the first.
    async fn seek_in_lobby(&mut self) -> u64 {
        loop {
            let lobby = self.expect("lobby").await;
            if let Some(seek) = lobby["seeks"].as_array().and_then(|s| s.first()) {
                return seek["id"].as_u64().unwrap();
            }
        }
    }
}

/// Starts a game between `white` and `black` through a seek. Returns its id.
async fn start_game(
    white: &mut Client,
    black: &mut Client,
    initial: u32,
    increment: u32,
    rated: bool,
) -> String {
    white
        .send(json!({"t": "seek", "time": {"initial": initial, "increment": increment}, "rated": rated, "color": "white"}))
        .await;
    let seek = black.seek_in_lobby().await;
    black.send(json!({"t": "accept_seek", "id": seek})).await;
    let w = white.expect("game").await;
    let b = black.expect("game").await;
    assert_eq!(w["game"]["you"], "white");
    assert_eq!(b["game"]["you"], "black");
    assert_eq!(w["game"]["id"], b["game"]["id"]);
    w["game"]["id"].as_str().unwrap().to_owned()
}

async fn play(mover: &mut Client, other: &mut Client, game: &str, uci: &str, ply: u32) -> Value {
    mover
        .send(json!({"t": "move", "game": game, "uci": uci, "ply": ply}))
        .await;
    let moved = mover.expect("moved").await;
    other.expect("moved").await;
    moved
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn guests_play_to_checkmate_while_someone_watches() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let mut watcher = server.guest().await;
    assert!(a.name.starts_with("Guest") && a.name != b.name);

    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    loop {
        let lobby = watcher.expect("lobby").await;
        if lobby["games"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == game.as_str())
        {
            break;
        }
    }
    watcher.send(json!({"t": "watch", "game": game})).await;
    let state = watcher.expect("game").await;
    assert_eq!(state["game"]["you"], Value::Null);

    play(&mut a, &mut b, &game, "f2f3", 0).await;
    play(&mut b, &mut a, &game, "e7e5", 1).await;
    play(&mut a, &mut b, &game, "g2g4", 2).await;
    let mate = play(&mut b, &mut a, &game, "d8h4", 3).await;
    assert_eq!(mate["san"], "Qh4#");
    for c in [&mut a, &mut b] {
        let ended = c.expect("ended").await;
        assert_eq!(
            (ended["result"].as_str(), ended["reason"].as_str()),
            (Some("0-1"), Some("checkmate"))
        );
        assert_eq!(ended["ratings"], Value::Null);
    }
    for _ in 0..4 {
        watcher.expect("moved").await;
    }
    assert_eq!(watcher.expect("ended").await["result"], "0-1");

    a.send(json!({"t": "pgn", "game": game})).await;
    let pgn = a.expect("pgn").await["pgn"].as_str().unwrap().to_owned();
    assert!(pgn.contains("1. f3 e5 2. g4 Qh4# 0-1"), "{pgn}");
    assert!(pgn.contains(&format!("[White \"{}\"]", a.name)), "{pgn}");

    let http = server.http_get(&format!("/games/{game}")).await;
    assert!(http.starts_with("HTTP/1.1 200"), "{http}");
    assert!(http.contains("Qh4# 0-1"), "{http}");
    assert!(
        server
            .http_get("/games/nope")
            .await
            .starts_with("HTTP/1.1 404")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bad_moves_are_refused_and_chat_reaches_the_opponent() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;

    b.send(json!({"t": "move", "game": game, "uci": "e7e5", "ply": 0}))
        .await;
    assert_eq!(b.error().await, "It is not your turn.");
    a.send(json!({"t": "move", "game": game, "uci": "e2e5", "ply": 0}))
        .await;
    assert_eq!(a.error().await, "That move is not legal.");
    a.send(json!({"t": "move", "game": game, "uci": "e2e4", "ply": 4}))
        .await;
    assert_eq!(a.error().await, "That move was for an earlier position.");
    a.send(json!({"t": "move", "game": game, "uci": "e2e4", "ply": 0}))
        .await;
    a.expect("moved").await;

    let mut stranger = server.guest().await;
    stranger.send(json!({"t": "resign", "game": game})).await;
    assert_eq!(stranger.error().await, "You are not playing in that game.");
    a.send(json!({"t": "seek", "time": {"initial": 60, "increment": 0}}))
        .await;
    assert_eq!(a.error().await, "Finish your current game first.");

    a.send(json!({"t": "chat", "game": game, "text": "  good luck  "}))
        .await;
    let chat = b.expect("chat").await;
    assert_eq!(
        (chat["line"]["from"].as_str(), chat["line"]["text"].as_str()),
        (Some(a.name.as_str()), Some("good luck"))
    );

    let mut nobody = server.client().await;
    nobody
        .send(json!({"t": "seek", "time": {"initial": 60, "increment": 0}}))
        .await;
    assert_eq!(nobody.error().await, "Sign in or play as a guest first.");
    nobody.send(json!({"t": "nonsense"})).await;
    assert!(
        nobody
            .error()
            .await
            .starts_with("Could not read that message")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rated_games_change_ratings_and_accounts_persist() {
    let server = start_default().await;
    let mut alice = server.client().await;
    alice
        .send(json!({"t": "register", "name": "alice", "password": "short"}))
        .await;
    assert_eq!(
        alice.error().await,
        "Use a password of at least 8 characters."
    );
    alice
        .send(json!({"t": "register", "name": "Guesty", "password": "long enough"}))
        .await;
    assert!(alice.error().await.contains("kept for guests"));
    alice
        .send(json!({"t": "register", "name": "alice", "password": "alice's password"}))
        .await;
    let session = alice.signed_in().await;
    assert_eq!(session["user"]["guest"], false);
    assert_eq!(session["user"]["ratings"][1]["rating"], 1500);

    let mut bob = server.client().await;
    bob.send(json!({"t": "register", "name": "ALICE", "password": "another password"}))
        .await;
    assert_eq!(bob.error().await, "That name is taken.");
    bob.send(json!({"t": "register", "name": "bob", "password": "bob's password"}))
        .await;
    bob.signed_in().await;

    let mut guest = server.guest().await;
    guest
        .send(json!({"t": "seek", "time": {"initial": 180, "increment": 0}, "rated": true}))
        .await;
    assert_eq!(guest.error().await, "Sign in to play rated games.");

    let game = start_game(&mut alice, &mut bob, 180, 0, true).await;
    play(&mut alice, &mut bob, &game, "e2e4", 0).await;
    play(&mut bob, &mut alice, &game, "e7e5", 1).await;
    bob.send(json!({"t": "resign", "game": game})).await;
    let ended = alice.expect("ended").await;
    assert_eq!(
        (ended["result"].as_str(), ended["reason"].as_str()),
        (Some("1-0"), Some("resignation"))
    );
    let ratings = &ended["ratings"];
    assert!(ratings["white_diff"].as_i64().unwrap() > 0, "{ratings}");
    assert!(ratings["black_diff"].as_i64().unwrap() < 0, "{ratings}");

    alice.send(json!({"t": "profile", "name": "BOB"})).await;
    let profile = alice.expect("profile").await["profile"].clone();
    assert_eq!(profile["name"], "bob");
    let blitz = profile["ratings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["category"] == "blitz")
        .unwrap();
    assert_eq!(blitz["games"], 1);
    assert_eq!(blitz["rating"], ratings["black"]);
    assert_eq!(profile["games"].as_array().unwrap().len(), 1);
    assert_eq!(profile["games"][0]["result"], "1-0");

    // Signing in again: wrong password, right password, and a saved token.
    let mut again = server.client().await;
    again
        .send(json!({"t": "login", "name": "alice", "password": "wrong password"}))
        .await;
    assert_eq!(again.error().await, "Wrong name or password.");
    again
        .send(json!({"t": "login", "name": "nobody", "password": "wrong password"}))
        .await;
    assert_eq!(again.error().await, "Wrong name or password.");
    again
        .send(json!({"t": "login", "name": "Alice", "password": "alice's password"}))
        .await;
    let session = again.signed_in().await;
    assert_eq!(session["user"]["name"], "alice");
    let blitz = session["user"]["ratings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["category"] == "blitz")
        .unwrap()
        .clone();
    assert_eq!(blitz["rating"], ratings["white"]);

    let mut resumed = server.client().await;
    resumed
        .send(json!({"t": "resume", "token": alice.token}))
        .await;
    assert_eq!(resumed.signed_in().await["user"]["name"], "alice");
    resumed.send(json!({"t": "logout"})).await;
    resumed.expect("logged_out").await;
    let mut late = server.client().await;
    late.send(json!({"t": "resume", "token": alice.token}))
        .await;
    assert_eq!(late.error().await, "Your session has ended. Sign in again.");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_server_clock_decides_games() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 1, 0, false).await;
    let first = play(&mut a, &mut b, &game, "e2e4", 0).await;
    assert_eq!(first["clock"]["running"], Value::Null);
    let second = play(&mut b, &mut a, &game, "e7e5", 1).await;
    assert_eq!(second["clock"]["running"], "white");
    // White has one second and does not move.
    let ended = a.expect("ended").await;
    assert_eq!(
        (ended["result"].as_str(), ended["reason"].as_str()),
        (Some("0-1"), Some("timeout"))
    );
    assert_eq!(ended["clock"]["white"], 0);
    assert_eq!(ended["clock"]["black"], 1000);
    b.expect("ended").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn games_without_a_first_move_are_aborted() {
    let server = start(Config {
        first_move: Duration::from_millis(300),
        ..Config::default()
    })
    .await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    let ended = b.expect("ended").await;
    assert_eq!(
        (ended["result"].as_str(), ended["reason"].as_str()),
        (Some("*"), Some("aborted"))
    );
    a.expect("ended").await;
    a.send(json!({"t": "pgn", "game": game})).await;
    a.expect("pgn").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn draws_by_agreement_and_rematches_swap_colours() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "d2d4", 0).await;
    play(&mut b, &mut a, &game, "d7d5", 1).await;
    a.send(json!({"t": "offer_draw", "game": game})).await;
    assert_eq!(b.expect("draw_offer").await["by"], "white");
    b.send(json!({"t": "decline_draw", "game": game})).await;
    a.expect("draw_declined").await;
    b.send(json!({"t": "offer_draw", "game": game})).await;
    assert_eq!(a.expect("draw_offer").await["by"], "black");
    a.send(json!({"t": "offer_draw", "game": game})).await;
    let ended = b.expect("ended").await;
    assert_eq!(
        (ended["result"].as_str(), ended["reason"].as_str()),
        (Some("1/2-1/2"), Some("agreement"))
    );
    assert_eq!(ended["game"], game.as_str());

    b.send(json!({"t": "rematch", "game": game})).await;
    let offer = a.expect("challenge").await;
    assert_eq!(offer["challenge"]["rematch_of"], game.as_str());
    assert_eq!(offer["challenge"]["color"], "white");
    a.send(json!({"t": "rematch", "game": game})).await;
    let new_a = a.expect("game").await;
    let new_b = b.expect("game").await;
    assert_ne!(new_a["game"]["id"], game.as_str());
    assert_eq!(new_a["game"]["you"], "black");
    assert_eq!(new_b["game"]["you"], "white");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn challenges_by_name_and_reconnecting_mid_game() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;

    a.send(json!({"t": "challenge", "to": b.name.to_lowercase(), "time": {"initial": 600, "increment": 5}})).await;
    let offer = b.expect("challenge").await;
    assert_eq!(offer["challenge"]["from"], a.name.as_str());
    assert_eq!(offer["challenge"]["category"], "rapid");
    let id = offer["challenge"]["id"].as_u64().unwrap();
    b.send(json!({"t": "decline_challenge", "id": id})).await;
    assert_eq!(a.expect("challenge_gone").await["reason"], "declined");

    a.send(json!({"t": "challenge", "to": b.name, "time": {"initial": 600, "increment": 5}, "color": "white"})).await;
    let id = b.expect("challenge").await["challenge"]["id"]
        .as_u64()
        .unwrap();
    b.send(json!({"t": "accept_challenge", "id": id})).await;
    let game = a.expect("game").await["game"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    b.expect("game").await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;

    // White's app closes and opens again.
    let token = a.token.clone();
    drop(a);
    let mut back = server.client().await;
    back.send(json!({"t": "resume", "token": token})).await;
    back.signed_in().await;
    let state = back.expect("game").await["game"].clone();
    assert_eq!(state["id"], game.as_str());
    assert_eq!(state["you"], "white");
    assert_eq!(state["moves"], json!(["e2e4"]));
    assert_eq!(
        state["fens"][0],
        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    );
    play(&mut b, &mut back, &game, "c7c5", 1).await;
    play(&mut back, &mut b, &game, "g1f3", 2).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn games_with_no_base_time_get_the_increment() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 0, 2, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    let second = play(&mut b, &mut a, &game, "e7e5", 1).await;
    assert_eq!(second["clock"]["running"], "white");
    assert!(
        second["clock"]["white"].as_u64().unwrap() > 1500,
        "{second}"
    );
    // White used to lose on time here, before moving again.
    play(&mut a, &mut b, &game, "g1f3", 2).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resigning_before_both_sides_move_aborts() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    b.send(json!({"t": "resign", "game": game})).await;
    let ended = a.expect("ended").await;
    assert_eq!(
        (ended["result"].as_str(), ended["reason"].as_str()),
        (Some("*"), Some("aborted"))
    );
    assert_eq!(ended["game"], game.as_str());

    // Before any move at all, too.
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    a.send(json!({"t": "resign", "game": game})).await;
    let ended = b.expect("ended").await;
    assert_eq!(
        (
            ended["game"].as_str(),
            ended["result"].as_str(),
            ended["reason"].as_str()
        ),
        (Some(game.as_str()), Some("*"), Some("aborted"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_player_who_was_away_learns_the_result() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    play(&mut b, &mut a, &game, "e7e5", 1).await;

    let token = a.token.clone();
    drop(a);
    // Wait until the server has noticed White is gone. (Not from Black's
    // lobby: players are not sent it during their game.)
    server.wait_until(|c| c.online == 1).await;
    b.send(json!({"t": "resign", "game": game})).await;
    b.expect("ended").await;

    let mut back = server.client().await;
    back.send(json!({"t": "resume", "token": token})).await;
    back.signed_in().await;
    let state = back.expect("game").await["game"].clone();
    assert_eq!(state["id"], game.as_str());
    assert_eq!(state["status"], "ended");
    assert_eq!(state["result"], "1-0");

    // Told once: the next sign-in does not bring the old game back.
    let mut again = server.client().await;
    again.send(json!({"t": "resume", "token": token})).await;
    again.signed_in().await;
    again.send(json!({"t": "ping"})).await;
    let next = loop {
        let msg = again.next().await;
        if msg["t"] != "lobby" {
            break msg;
        }
    };
    assert_eq!(next["t"], "pong", "{next}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starting_a_game_withdraws_other_challenges() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let mut c = server.guest().await;
    a.send(json!({"t": "challenge", "to": c.name, "time": {"initial": 300, "increment": 0}}))
        .await;
    c.expect("challenge").await;
    start_game(&mut a, &mut b, 60, 0, false).await;
    let gone = c.expect("challenge_gone").await;
    assert_eq!(gone["reason"], "started another game");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flooding_clients_are_disconnected() {
    let server = start_default().await;
    let mut a = server.client().await;
    for _ in 0..80 {
        a.send(json!({"t": "ping"})).await;
    }
    assert_eq!(a.error().await, "Too many messages; disconnecting.");
    let closed = loop {
        match tokio::time::timeout(Duration::from_secs(5), a.ws.next()).await {
            Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => break true,
            Ok(Some(Ok(_))) => continue,
            Err(_) => break false,
        }
    };
    assert!(closed, "the server kept the connection open");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_address_cannot_take_every_connection() {
    let server = start(Config {
        max_per_address: 2,
        ..Config::default()
    })
    .await;
    let a = server.client().await;
    let _b = server.client().await;
    let url = format!("ws://{}/ws", server.addr);
    match connect_async(&url).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            assert_eq!(response.status(), 429);
        }
        Err(e) => panic!("refused the wrong way: {e}"),
        Ok(_) => panic!("a third connection from one address was let in"),
    }
    // Closing one makes room again.
    drop(a);
    let mut let_in = false;
    for _ in 0..50 {
        if connect_async(&url).await.is_ok() {
            let_in = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(let_in, "the closed connection's place was not given back");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_accounts_per_address_are_limited() {
    let server = start(Config {
        accounts_per_hour: 1,
        ..Config::default()
    })
    .await;
    let mut a = server.client().await;
    a.send(json!({"t": "register", "name": "first", "password": "long enough"}))
        .await;
    a.signed_in().await;
    let mut b = server.client().await;
    b.send(json!({"t": "register", "name": "second", "password": "long enough"}))
        .await;
    assert!(b.error().await.contains("Too many new accounts"));
    // Signing in to an existing account is not affected.
    b.send(json!({"t": "login", "name": "first", "password": "long enough"}))
        .await;
    b.signed_in().await;
}

/// Everything the server sends `c` until it answers a ping. The server
/// handles a connection's messages in order, so whatever an earlier
/// message caused has been sent by then.
async fn drain(c: &mut Client) -> Vec<Value> {
    c.send(json!({"t": "ping"})).await;
    let mut seen = Vec::new();
    loop {
        let msg = c.next().await;
        if msg["t"] == "pong" {
            return seen;
        }
        seen.push(msg);
    }
}

fn assert_no_ending(who: &str, msgs: &[Value]) {
    assert!(
        msgs.iter().all(|m| m["t"] != "ended"),
        "{who} was told a game ended: {msgs:?}"
    );
}

/// Waits for `ended` and checks it is for `game`, with this result and
/// reason.
async fn expect_ended(c: &mut Client, game: &str, result: &str, reason: &str) -> Value {
    let ended = c.expect("ended").await;
    assert_eq!(
        (
            ended["game"].as_str(),
            ended["result"].as_str(),
            ended["reason"].as_str()
        ),
        (Some(game), Some(result), Some(reason)),
        "{ended}"
    );
    ended
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resigning_loses_for_the_resigner_only() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let mut watcher = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    watcher.send(json!({"t": "watch", "game": game})).await;
    watcher.expect("game").await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    play(&mut b, &mut a, &game, "e7e5", 1).await;

    // A spectator cannot resign for either player, and the game goes on.
    watcher.send(json!({"t": "resign", "game": game})).await;
    assert_eq!(watcher.error().await, "You are not playing in that game.");
    play(&mut a, &mut b, &game, "g1f3", 2).await;
    assert_no_ending("White", &drain(&mut a).await);

    // Naming the other side in the message changes nothing: White resigns
    // for White.
    a.send(json!({"t": "resign", "game": game, "side": "black"}))
        .await;
    for c in [&mut a, &mut b, &mut watcher] {
        expect_ended(c, &game, "0-1", "resignation").await;
    }

    // And Black resigning is a win for White.
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "d2d4", 0).await;
    play(&mut b, &mut a, &game, "d7d5", 1).await;
    b.send(json!({"t": "resign", "game": game})).await;
    expect_ended(&mut a, &game, "1-0", "resignation").await;
    expect_ended(&mut b, &game, "1-0", "resignation").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_finished_game_stays_finished() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    for (i, uci) in ["f2f3", "e7e5", "g2g4"].into_iter().enumerate() {
        if i % 2 == 0 {
            play(&mut a, &mut b, &game, uci, i as u32).await;
        } else {
            play(&mut b, &mut a, &game, uci, i as u32).await;
        }
    }
    play(&mut b, &mut a, &game, "d8h4", 3).await;
    expect_ended(&mut a, &game, "0-1", "checkmate").await;
    expect_ended(&mut b, &game, "0-1", "checkmate").await;

    for (white, msg) in [
        (true, json!({"t": "resign", "game": game})),
        (false, json!({"t": "resign", "game": game})),
        (true, json!({"t": "offer_draw", "game": game})),
        (true, json!({"t": "abort", "game": game})),
        (
            true,
            json!({"t": "move", "game": game, "uci": "a2a3", "ply": 4}),
        ),
    ] {
        let c = if white { &mut a } else { &mut b };
        c.send(msg.clone()).await;
        assert_eq!(c.error().await, "That game is over.", "{msg}");
    }
    assert_no_ending("White", &drain(&mut a).await);
    assert_no_ending("Black", &drain(&mut b).await);

    // The result is still the checkmate.
    a.send(json!({"t": "watch", "game": game})).await;
    let state = a.expect("game").await["game"].clone();
    assert_eq!(
        (state["result"].as_str(), state["reason"].as_str()),
        (Some("0-1"), Some("checkmate"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn draw_offers_are_accepted_only_by_the_opponent() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;

    // Not before both sides have moved: that would be a rated draw at move
    // nought. Abort instead.
    a.send(json!({"t": "offer_draw", "game": game})).await;
    assert!(a.error().await.contains("abort instead"));
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    b.send(json!({"t": "offer_draw", "game": game})).await;
    assert!(b.error().await.contains("abort instead"));
    play(&mut b, &mut a, &game, "e7e5", 1).await;

    a.send(json!({"t": "offer_draw", "game": game})).await;
    assert_eq!(b.expect("draw_offer").await["by"], "white");
    // Offering again is not accepting one's own offer.
    a.send(json!({"t": "offer_draw", "game": game})).await;
    assert_no_ending("White", &drain(&mut a).await);
    assert_no_ending("Black", &drain(&mut b).await);

    // Declining clears the offer: Black offering now is a new offer, not
    // an acceptance.
    b.send(json!({"t": "decline_draw", "game": game})).await;
    a.expect("draw_declined").await;
    b.send(json!({"t": "offer_draw", "game": game})).await;
    assert_eq!(a.expect("draw_offer").await["by"], "black");
    assert_no_ending("White", &drain(&mut a).await);

    // Moving declines it too.
    let moved = play(&mut a, &mut b, &game, "g1f3", 2).await;
    assert_eq!(moved["draw_offer"], Value::Null);
    a.send(json!({"t": "watch", "game": game})).await;
    assert_eq!(a.expect("game").await["game"]["draw_offer"], Value::Null);

    // White offers; Black accepts.
    a.send(json!({"t": "offer_draw", "game": game})).await;
    b.expect("draw_offer").await;
    b.send(json!({"t": "offer_draw", "game": game})).await;
    expect_ended(&mut a, &game, "1/2-1/2", "agreement").await;
    expect_ended(&mut b, &game, "1/2-1/2", "agreement").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn threefold_repetition_draws_online() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    // The start position comes back twice, by two different routes.
    let moves = [
        "g1f3", "g8f6", "f3g1", "f6g8", "b1c3", "b8c6", "c3b1", "c6b8",
    ];
    for (i, uci) in moves.into_iter().enumerate() {
        if i % 2 == 0 {
            play(&mut a, &mut b, &game, uci, i as u32).await;
        } else {
            play(&mut b, &mut a, &game, uci, i as u32).await;
        }
        if i == 3 {
            // Twice is not yet a draw.
            assert_no_ending("White", &drain(&mut a).await);
        }
    }
    expect_ended(&mut a, &game, "1/2-1/2", "threefold_repetition").await;
    expect_ended(&mut b, &game, "1/2-1/2", "threefold_repetition").await;
    a.send(json!({"t": "pgn", "game": game})).await;
    let pgn = a.expect("pgn").await["pgn"].as_str().unwrap().to_owned();
    assert!(pgn.contains("[Result \"1/2-1/2\"]"), "{pgn}");
    assert!(pgn.contains("[Termination \"normal\"]"), "{pgn}");
    assert!(pgn.contains("[Site \"4Knights\"]"), "{pgn}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn abort_only_until_both_sides_have_moved() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let mut stranger = server.guest().await;

    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    play(&mut b, &mut a, &game, "c7c5", 1).await;
    for c in [&mut a, &mut b] {
        c.send(json!({"t": "abort", "game": game})).await;
        assert_eq!(
            c.error().await,
            "Too late to abort once both sides have moved; resign instead."
        );
    }
    assert_no_ending("White", &drain(&mut a).await);
    play(&mut a, &mut b, &game, "g1f3", 2).await;
    a.send(json!({"t": "resign", "game": game})).await;
    expect_ended(&mut b, &game, "0-1", "resignation").await;

    // Before then either player may, but nobody else.
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    stranger.send(json!({"t": "abort", "game": game})).await;
    assert_eq!(stranger.error().await, "You are not playing in that game.");
    b.send(json!({"t": "abort", "game": game})).await;
    expect_ended(&mut a, &game, "*", "aborted").await;
    expect_ended(&mut b, &game, "*", "aborted").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ended_messages_name_their_own_game() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let first = start_game(&mut a, &mut b, 60, 0, false).await;
    // Signed in after the first seek has gone, so they cannot pick it up.
    let mut c = server.guest().await;
    let mut d = server.guest().await;
    let second = start_game(&mut c, &mut d, 60, 0, false).await;
    assert_ne!(first, second);
    play(&mut a, &mut b, &first, "e2e4", 0).await;
    play(&mut c, &mut d, &second, "d2d4", 0).await;
    play(&mut b, &mut a, &first, "e7e5", 1).await;
    play(&mut d, &mut c, &second, "d7d5", 1).await;

    // The second game ends; the first one's players hear nothing of it.
    c.send(json!({"t": "resign", "game": second})).await;
    expect_ended(&mut c, &second, "0-1", "resignation").await;
    expect_ended(&mut d, &second, "0-1", "resignation").await;
    assert_no_ending("White in the first game", &drain(&mut a).await);
    assert_no_ending("Black in the first game", &drain(&mut b).await);

    // A rematch is a new game with its own ending.
    d.send(json!({"t": "rematch", "game": second})).await;
    c.expect("challenge").await;
    c.send(json!({"t": "rematch", "game": second})).await;
    let rematch = c.expect("game").await["game"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    d.expect("game").await;
    assert_ne!(rematch, second);
    // d asked for the rematch and so has White now.
    play(&mut d, &mut c, &rematch, "e2e4", 0).await;
    play(&mut c, &mut d, &rematch, "e7e5", 1).await;
    d.send(json!({"t": "resign", "game": rematch})).await;
    expect_ended(&mut c, &rematch, "0-1", "resignation").await;
    expect_ended(&mut d, &rematch, "0-1", "resignation").await;

    // The first game is still going.
    play(&mut a, &mut b, &first, "g1f3", 2).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ordinary_moves_never_end_a_game() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 120, 0, false).await;
    // Captures, checks and castling, but nothing that ends a game.
    let moves = [
        "e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5c6", "d7c6", "e1g1", "f7f6", "d2d4",
        "e5d4", "f3d4", "c6c5", "d4e2", "d8d1", "f1d1", "c8g4", "d1d8",
    ];
    for (i, uci) in moves.into_iter().enumerate() {
        let (mover, other) = if i % 2 == 0 {
            (&mut a, &mut b)
        } else {
            (&mut b, &mut a)
        };
        play(mover, other, &game, uci, i as u32).await;
        assert_no_ending("the mover", &drain(mover).await);
        assert_no_ending("the other player", &drain(other).await);
    }
    a.send(json!({"t": "watch", "game": game})).await;
    let state = a.expect("game").await["game"].clone();
    assert_eq!(state["status"], "started");
    assert_eq!(state["reason"], Value::Null);
}

/// Opens a WebSocket by hand, to send frames a WebSocket library would not.
async fn raw_socket(addr: &str) -> TcpStream {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let request = format!(
        "GET /ws HTTP/1.1\r\nHost: {addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).await.unwrap();
        head.push(byte[0]);
    }
    assert!(
        head.starts_with(b"HTTP/1.1 101"),
        "{}",
        String::from_utf8_lossy(&head)
    );
    stream
}

/// Waits until `c` is closed by the server.
async fn closed(c: &mut Client) -> bool {
    loop {
        match tokio::time::timeout(Duration::from_secs(5), c.ws.next()).await {
            Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => return true,
            Ok(Some(Ok(_))) => continue,
            Err(_) => return false,
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_frame_too_long_is_refused_from_its_header() {
    let server = start_default().await;
    let mut raw = raw_socket(&server.addr).await;
    // A masked text frame whose header claims 8 MiB, and nothing after it.
    let mut header = vec![0x81, 0x80 | 127];
    header.extend_from_slice(&(8u64 << 20).to_be_bytes());
    header.extend_from_slice(&[1, 2, 3, 4]);
    raw.write_all(&header).await.unwrap();
    // The server gives up on it at once; it used to set the 8 MiB aside
    // and wait for them.
    let mut rest = Vec::new();
    let read = tokio::time::timeout(Duration::from_secs(3), raw.read_to_end(&mut rest)).await;
    assert!(read.is_ok(), "the server waited for the rest of the frame");
    let text = String::from_utf8_lossy(&rest);
    assert!(text.contains("Could not read that message"), "{text}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protocol_mistakes_are_explained() {
    let server = start_default().await;
    let mut a = server.client().await;
    a.send(json!({"t": "move", "game": "x"})).await;
    assert!(a.error().await.starts_with("Could not read that message"));
    a.ws.send(Message::Text("{not json".into())).await.unwrap();
    assert!(a.error().await.starts_with("Could not read that message"));
    // Binary frames used to be dropped without a word.
    a.ws.send(Message::Binary(vec![1, 2, 3].into()))
        .await
        .unwrap();
    assert_eq!(a.error().await, "Send messages as JSON text, not binary.");
    a.send(json!({"t": "ping"})).await;
    a.expect("pong").await;

    // A message over the size limit: the reason, then the door.
    a.send(json!({"t": "chat", "game": "x", "text": "a".repeat(100_000)}))
        .await;
    assert!(a.error().await.starts_with("Could not read that message"));
    assert!(closed(&mut a).await, "the server kept the connection open");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ping_frames_count_towards_the_flood_limit() {
    let server = start_default().await;
    let mut a = server.client().await;
    // Each WebSocket ping makes the server answer; they used to be free.
    for _ in 0..80 {
        a.ws.send(Message::Ping(Default::default())).await.unwrap();
    }
    assert_eq!(a.error().await, "Too many messages; disconnecting.");
    assert!(closed(&mut a).await, "the server kept the connection open");
}

/// The first `session` or `error` that `c` receives.
async fn session_or_error(c: &mut Client) -> Value {
    loop {
        let msg = c.next().await;
        if msg["t"] == "session" || msg["t"] == "error" {
            return msg;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn accounts_registered_at_once_count_against_the_limit() {
    let server = start(Config {
        accounts_per_hour: 2,
        ..Config::default()
    })
    .await;
    let mut clients = Vec::new();
    for _ in 0..6 {
        clients.push(server.client().await);
    }
    // All sent before any password is hashed: each used to pass the check.
    for (i, c) in clients.iter_mut().enumerate() {
        c.send(json!({"t": "register", "name": format!("racer{i}"), "password": "long enough"}))
            .await;
    }
    let mut made = 0;
    for c in &mut clients {
        let msg = session_or_error(c).await;
        if msg["t"] == "session" {
            made += 1;
        } else {
            assert!(
                msg["message"]
                    .as_str()
                    .unwrap()
                    .contains("Too many new accounts"),
                "{msg}"
            );
        }
    }
    assert_eq!(made, 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_name_does_not_use_up_an_account() {
    let server = start(Config {
        accounts_per_hour: 2,
        ..Config::default()
    })
    .await;
    let mut a = server.client().await;
    a.send(json!({"t": "register", "name": "alice", "password": "long enough"}))
        .await;
    a.signed_in().await;
    let mut b = server.client().await;
    b.send(json!({"t": "register", "name": "ALICE", "password": "long enough"}))
        .await;
    assert_eq!(b.error().await, "That name is taken.");
    // The second place is still free.
    b.send(json!({"t": "register", "name": "bob", "password": "long enough"}))
        .await;
    b.signed_in().await;
    let mut c = server.client().await;
    c.send(json!({"t": "register", "name": "carol", "password": "long enough"}))
        .await;
    assert!(c.error().await.contains("Too many new accounts"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_passwords_sent_at_once_are_still_limited() {
    let server = start_default().await;
    let mut owner = server.client().await;
    owner
        .send(json!({"t": "register", "name": "victim", "password": "the right one"}))
        .await;
    owner.signed_in().await;
    let mut guessers = Vec::new();
    for _ in 0..9 {
        guessers.push(server.client().await);
    }
    // All sent before the first has been checked: each used to get a try.
    for c in &mut guessers {
        c.send(json!({"t": "login", "name": "Victim", "password": "a guess"}))
            .await;
    }
    let (mut wrong, mut paused) = (0, 0);
    for c in &mut guessers {
        let message = c.error().await;
        if message == "Wrong name or password." {
            wrong += 1;
        } else {
            assert!(message.starts_with("Too many wrong passwords"), "{message}");
            paused += 1;
        }
    }
    assert_eq!((wrong, paused), (5, 4));
    // From here the right password waits too, for now.
    let mut late = server.client().await;
    late.send(json!({"t": "login", "name": "victim", "password": "the right one"}))
        .await;
    assert!(late.error().await.starts_with("Too many wrong passwords"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn guessing_at_a_name_does_not_keep_its_owner_out() {
    let server = start(Config {
        trust_proxy: true,
        ..Config::default()
    })
    .await;
    let mut owner = server.client_from("203.0.113.1").await;
    owner
        .send(json!({"t": "register", "name": "victim", "password": "the right one"}))
        .await;
    owner.signed_in().await;
    let mut guesser = server.client_from("203.0.113.2").await;
    for _ in 0..5 {
        guesser
            .send(json!({"t": "login", "name": "victim", "password": "a guess"}))
            .await;
        assert_eq!(guesser.error().await, "Wrong name or password.");
    }
    guesser
        .send(json!({"t": "login", "name": "victim", "password": "the right one"}))
        .await;
    assert!(
        guesser
            .error()
            .await
            .starts_with("Too many wrong passwords")
    );
    let mut again = server.client_from("203.0.113.1").await;
    again
        .send(json!({"t": "login", "name": "victim", "password": "the right one"}))
        .await;
    again.signed_in().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn guests_arriving_together_get_different_names() {
    let server = start_default().await;
    let mut clients = Vec::new();
    for _ in 0..30 {
        clients.push(server.client().await);
    }
    for c in &mut clients {
        c.send(json!({"t": "guest"})).await;
    }
    let mut names = std::collections::HashSet::new();
    for c in &mut clients {
        c.signed_in().await;
        assert!(names.insert(c.name.clone()), "{} given twice", c.name);
    }
}

/// The real binary, stopped the way service managers stop a server.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sigterm_stops_the_server_once_games_are_saved() {
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    let db = std::env::temp_dir().join(format!("sq-server-sigterm-{}.sqlite", std::process::id()));
    let mut child = Command::new(env!("CARGO_BIN_EXE_sq-server"))
        .args(["--port", "0", "--db"])
        .arg(&db)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // "4Knights online play on ws://127.0.0.1:PORT/ws (database …)"
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let addr = line
        .split("ws://")
        .nth(1)
        .and_then(|rest| rest.split("/ws").next())
        .unwrap_or_else(|| panic!("no address in {line:?}"))
        .to_owned();
    let server = Server { addr, hub: None };

    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    play(&mut b, &mut a, &game, "e7e5", 1).await;
    a.send(json!({"t": "resign", "game": game})).await;
    expect_ended(&mut b, &game, "0-1", "resignation").await;

    let pid = child.id().to_string();
    assert!(
        Command::new("kill")
            .args(["-TERM", &pid])
            .status()
            .unwrap()
            .success()
    );
    let exit = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::task::spawn_blocking(move || child.wait()),
    )
    .await
    .expect("still running 10 s after SIGTERM")
    .unwrap()
    .unwrap();
    // It used to be killed by the signal, not stop on its own.
    assert!(exit.success(), "{exit:?}");
    let store = Store::open(&db).unwrap();
    assert!(
        store.game_exists(&game).unwrap(),
        "the finished game was not saved"
    );
    drop(store);
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", db.display()));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_burst_of_sign_ins_sends_few_lobby_updates() {
    // Each sign-in changes the lobby (one more online). Sent to everyone
    // at once, that is connections x sign-ins messages; gathered, a burst
    // goes out as a few updates.
    let server = start_default().await;
    let mut watcher = server.guest().await;
    let mut others = Vec::new();
    for _ in 0..30 {
        others.push(server.guest().await);
    }
    let until = Instant::now() + sq_server::hub::LOBBY_EVERY * 4;
    let mut updates = 0;
    let mut last_online = 0;
    while Instant::now() < until {
        let Ok(Some(Ok(Message::Text(text)))) =
            tokio::time::timeout(Duration::from_millis(100), watcher.ws.next()).await
        else {
            continue;
        };
        let msg: Value = serde_json::from_str(text.as_str()).unwrap();
        if msg["t"] == "lobby" {
            updates += 1;
            last_online = msg["online"].as_u64().unwrap();
        }
    }
    assert!(updates <= 6, "{updates} lobby updates for 30 sign-ins");
    assert_eq!(last_online, 31);
    // A new connection gets the lobby as it is at once, without waiting:
    // it is the very next message after the session.
    let mut late = server.client().await;
    late.send(json!({"t": "guest"})).await;
    late.signed_in().await;
    let lobby = late.next().await;
    assert_eq!(lobby["t"], "lobby", "{lobby}");
    assert_eq!(lobby["online"], 32);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn everything_is_cleared_once_players_leave() {
    let server = start(Config {
        keep_finished: Duration::from_millis(1000),
        guest_idle: Duration::from_millis(300),
        sweep_every: Duration::from_millis(100),
        ..Config::default()
    })
    .await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let mut watcher = server.guest().await;
    let mut seeker = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    watcher.send(json!({"t": "watch", "game": game})).await;
    watcher.expect("game").await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    play(&mut b, &mut a, &game, "e7e5", 1).await;
    watcher.expect("moved").await;
    a.send(json!({"t": "chat", "game": game, "text": "gg"}))
        .await;
    b.expect("chat").await;
    a.send(json!({"t": "resign", "game": game})).await;
    a.expect("ended").await;
    seeker
        .send(json!({"t": "seek", "time": {"initial": 60, "increment": 0}}))
        .await;
    let hub = server.hub.as_ref().unwrap();
    let mut busy = hub.counts();
    while busy.seeks == 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
        busy = hub.counts();
    }
    assert_eq!((busy.connections, busy.online, busy.guests), (4, 4, 4));
    assert_eq!((busy.games, busy.live_games, busy.seeks), (1, 0, 1));
    assert_eq!(busy.watched_games, 1);
    drop((a, b, watcher, seeker));

    // Finished games and guests away go within a sweep of their time.
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let counts = hub.counts();
        if counts == Counts::default() {
            break;
        }
        assert!(Instant::now() < deadline, "still held: {counts:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // The game was saved before it went.
    assert!(
        server
            .http_get(&format!("/games/{game}"))
            .await
            .contains("0-1")
    );
}

fn seek_msg() -> Value {
    json!({"t": "seek", "time": {"initial": 300, "increment": 0}})
}

/// The ids of the seeks by `name` that `lobby` lists.
fn seeks_by(lobby: &Value, name: &str) -> Vec<u64> {
    lobby["seeks"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["by"] == name)
        .map(|s| s["id"].as_u64().unwrap())
        .collect()
}

fn listed(lobby: &Value) -> usize {
    lobby["seeks"].as_array().unwrap().len()
}

/// Waits for a lobby that passes `ok`.
async fn lobby_where(c: &mut Client, ok: impl Fn(&Value) -> bool) -> Value {
    loop {
        let lobby = c.expect("lobby").await;
        if ok(&lobby) {
            return lobby;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn seeks_too_old_to_be_listed_are_still_shown_to_their_owner() {
    use sq_server::hub::LOBBY_SEEKS;
    let server = start(Config {
        max_per_address: 1_000,
        ..Config::default()
    })
    .await;
    let mut first = server.guest().await;
    first.send(seek_msg()).await;
    let mut others = Vec::new();
    for _ in 0..LOBBY_SEEKS {
        let mut c = server.guest().await;
        c.send(seek_msg()).await;
        others.push(c);
    }
    server.wait_until(|c| c.seeks == LOBBY_SEEKS + 1).await;
    // Everyone is listed the newest 200; the owner of the oldest gets it
    // too, first (oldest first), so they can see and cancel it.
    let lobby = lobby_where(&mut first, |l| listed(l) == LOBBY_SEEKS + 1).await;
    let mine = seeks_by(&lobby, &first.name);
    assert_eq!(mine.len(), 1, "{lobby}");
    assert_eq!(lobby["seeks"][0]["id"], mine[0]);
    // Nobody else sees it: here the lobby a player gets on signing in.
    let mut late = server.guest().await;
    let lobby = late.next().await;
    assert_eq!(lobby["t"], "lobby", "{lobby}");
    assert_eq!(listed(&lobby), LOBBY_SEEKS);
    assert!(seeks_by(&lobby, &first.name).is_empty());
    // The owner signing in on another device sees it at once.
    let mut phone = server.client().await;
    phone
        .send(json!({"t": "resume", "token": first.token}))
        .await;
    phone.signed_in().await;
    let lobby = phone.next().await;
    assert_eq!(lobby["t"], "lobby", "{lobby}");
    assert_eq!(seeks_by(&lobby, &first.name), mine);
    assert_eq!(listed(&lobby), LOBBY_SEEKS + 1);
    // And cancels it.
    phone.send(json!({"t": "cancel_seek", "id": mine[0]})).await;
    server.wait_until(|c| c.seeks == LOBBY_SEEKS).await;
    let name = first.name.clone();
    lobby_where(&mut first, |l| {
        listed(l) == LOBBY_SEEKS && seeks_by(l, &name).is_empty()
    })
    .await;
    drop(others);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn players_get_the_lobby_when_their_game_ends_not_during_it() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 60, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    play(&mut b, &mut a, &game, "e7e5", 1).await;
    let mut c = server.guest().await;
    c.send(seek_msg()).await;
    let name = c.name.clone();
    lobby_where(&mut c, |l| !seeks_by(l, &name).is_empty()).await;
    tokio::time::sleep(sq_server::hub::LOBBY_EVERY * 2).await;
    // The players have not been sent the lobby with the new seek.
    for p in [&mut a, &mut b] {
        let seen = drain(p).await;
        assert!(
            seen.iter()
                .all(|m| m["t"] != "lobby" || seeks_by(m, &name).is_empty()),
            "{seen:?}"
        );
    }
    b.send(json!({"t": "resign", "game": game})).await;
    for p in [&mut a, &mut b] {
        expect_ended(p, &game, "1-0", "resignation").await;
        let lobby = lobby_where(p, |l| !seeks_by(l, &name).is_empty()).await;
        assert_eq!(lobby["games"], json!([]));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_guest_away_through_a_long_game_still_learns_the_result() {
    let server = start(Config {
        guest_idle: Duration::from_millis(400),
        sweep_every: Duration::from_millis(100),
        ..Config::default()
    })
    .await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 600, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    play(&mut b, &mut a, &game, "e7e5", 1).await;
    let token = a.token.clone();
    drop(a);
    // Away for longer than guest_idle while the game goes on.
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(server.hub.as_ref().unwrap().counts().guests, 2);
    b.send(json!({"t": "resign", "game": game})).await;
    b.expect("ended").await;
    // Several sweeps after the end, with the game still held: kept. (They
    // used to be forgotten at the first sweep after the end.)
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(server.hub.as_ref().unwrap().counts().guests, 2);
    let mut back = server.client().await;
    back.send(json!({"t": "resume", "token": token})).await;
    back.signed_in().await;
    let state = back.expect("game").await["game"].clone();
    assert_eq!(
        (
            state["id"].as_str(),
            state["status"].as_str(),
            state["result"].as_str()
        ),
        (Some(game.as_str()), Some("ended"), Some("1-0"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn guests_online_or_in_a_live_game_survive_sweeps() {
    let server = start(Config {
        guest_idle: Duration::from_millis(100),
        sweep_every: Duration::from_millis(50),
        ..Config::default()
    })
    .await;
    let mut idle = server.guest().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    let game = start_game(&mut a, &mut b, 600, 0, false).await;
    play(&mut a, &mut b, &game, "e2e4", 0).await;
    let token = a.token.clone();
    drop(a);
    server.wait_until(|c| c.online == 2).await;
    // Many sweeps, long past guest_idle for all three.
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(server.hub.as_ref().unwrap().counts().guests, 3);
    // The one connected all along can still play.
    idle.send(seek_msg()).await;
    let name = idle.name.clone();
    lobby_where(&mut idle, |l| !seeks_by(l, &name).is_empty()).await;
    // The one away comes back to the game, still going.
    let mut back = server.client().await;
    back.send(json!({"t": "resume", "token": token})).await;
    back.signed_in().await;
    let state = back.expect("game").await["game"].clone();
    assert_eq!(
        (state["id"].as_str(), state["status"].as_str()),
        (Some(game.as_str()), Some("started"))
    );
    play(&mut b, &mut back, &game, "e7e5", 1).await;
}

/// The messages up to and including the first of type `t`.
async fn upto(c: &mut Client, t: &str) -> Vec<Value> {
    let mut seen = Vec::new();
    loop {
        let msg = c.next().await;
        let done = msg["t"] == t;
        seen.push(msg);
        if done {
            return seen;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_lobby_reaches_the_players_between_the_start_and_the_result() {
    let server = start_default().await;
    let mut a = server.guest().await;
    let mut b = server.guest().await;
    for round in 0..15 {
        let game = start_game(&mut a, &mut b, 60, 0, false).await;
        let mut seen = Vec::new();
        a.send(json!({"t": "move", "game": game, "uci": "e2e4", "ply": 0}))
            .await;
        seen.extend(upto(&mut a, "moved").await);
        seen.extend(upto(&mut b, "moved").await);
        if round == 7 {
            // White's app reconnects: the board comes straight after the
            // session, with no lobby before it.
            let token = a.token.clone();
            let name = a.name.clone();
            a = server.client().await;
            a.send(json!({"t": "resume", "token": token})).await;
            let back = upto(&mut a, "game").await;
            assert_eq!(back.len(), 2, "{back:?}");
            assert_eq!(back[0]["t"], "session", "{back:?}");
            a.name = name;
            a.token = token;
        }
        b.send(json!({"t": "move", "game": game, "uci": "e7e5", "ply": 1}))
            .await;
        seen.extend(upto(&mut a, "moved").await);
        seen.extend(upto(&mut b, "moved").await);
        b.send(json!({"t": "resign", "game": game})).await;
        for p in [&mut a, &mut b] {
            let msgs = upto(p, "ended").await;
            assert_eq!(msgs.last().unwrap()["game"], game.as_str());
            seen.extend(msgs);
            // The lobby follows the result.
            p.expect("lobby").await;
        }
        assert!(
            seen.iter().all(|m| m["t"] != "lobby"),
            "round {round}: {seen:?}"
        );
    }
}

#[tokio::test]
async fn an_announced_restart_ends_games_without_a_result() {
    let server = start_default().await;
    let hub = Arc::clone(server.hub.as_ref().unwrap());
    let (mut a, mut b) = (server.guest().await, server.guest().await);
    a.send(json!({"t": "challenge", "to": b.name, "time": {"initial": 300, "increment": 0}, "rated": false, "color": "white"}))
        .await;
    let id = b.expect("challenge").await["challenge"]["id"].clone();
    b.send(json!({"t": "accept_challenge", "id": id})).await;
    let game = a.expect("game").await["game"]["id"].clone();
    for (who, uci, ply) in [(&mut a, "e2e4", 0), (&mut b, "e7e5", 1)] {
        who.send(json!({"t": "move", "game": game, "uci": uci, "ply": ply}))
            .await;
        who.expect("moved").await;
    }

    hub.store().plan_restart(3600, false, false).unwrap();
    let left = a.expect("restart").await["in_seconds"].as_i64().unwrap();
    assert!((3590..=3600).contains(&left), "{left}");
    // Somebody who comes later hears it too.
    let mut c = server.client().await;
    assert!(c.expect("restart").await["in_seconds"].is_i64());
    let about = server.http_get("/api/server").await;
    assert!(about.contains("\"restart_in\":3"), "{about}");
    // The game is there for whoever has its link.
    let id = game.as_str().unwrap().to_owned();
    let shown = server.http_get(&format!("/api/games/{id}")).await;
    assert!(shown.contains("\"san\":\"e5\""), "{shown}");

    hub.store().plan_restart(0, false, false).unwrap();
    for who in [&mut a, &mut b] {
        let end = who.expect("ended").await;
        assert_eq!(
            (&end["result"], &end["ratings"]),
            (&json!("*"), &Value::Null)
        );
    }
    a.send(json!({"t": "seek", "time": {"initial": 60, "increment": 0}, "rated": false, "color": "random"}))
        .await;
    let refused = a.expect("error").await;
    assert!(
        refused["message"].as_str().unwrap().contains("restarts"),
        "{refused}"
    );
    // Called off: everybody hears that as well.
    hub.store().no_restart().unwrap();
    while !a.expect("restart").await["in_seconds"].is_null() {}
}
