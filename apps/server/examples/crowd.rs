//! A crowd using a server the way people do, growing in steps, to find how
//! many it can take: people with the app open and syncing, in the lobby,
//! watching, playing, and visiting the website. Goes through HTTPS and the
//! proxy if the address says so. For each step prints how long people
//! waited and what went wrong. (`loadtest.rs` looks closely at the games
//! alone.)
//!
//! ```text
//! # Accounts with something stored, made before the server is started:
//! crowd --make 5000 --db server.sqlite --tokens tokens.txt
//! crowd --to https://localhost --ca root.crt --tokens tokens.txt --vary \
//!     --steps 500,1000,2000 --hold 60
//! ```
//!
//! `--vary` gives everybody an address of their own in `X-Test-Address`,
//! which a proxy set up for the test passes on; without it the limits per
//! address apply to the crowd as a whole.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use clap::Parser;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper::client::conn::http1::SendRequest;
use hyper::{Method, Request};
use hyper_util::rt::TokioIo;
use rand::Rng;
use serde_json::{Value, json};
use sq_rules::{Color, Position};
use sq_server::store::{Keys, Store, hash_password};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName};
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

#[derive(Parser, Clone)]
struct Args {
    /// The server: http://… or https://….
    #[arg(long, default_value = "http://127.0.0.1:8165")]
    to: String,
    /// Certificates to trust, as a PEM file.
    #[arg(long, default_value = "/etc/ssl/cert.pem")]
    ca: PathBuf,
    /// Give everybody an address of their own (see above).
    #[arg(long)]
    vary: bool,
    /// Sessions of accounts, one a line. Without it nobody syncs.
    #[arg(long)]
    tokens: Option<PathBuf>,
    /// Make this many accounts in `--db`, write `--tokens`, and stop.
    #[arg(long)]
    make: Option<usize>,
    #[arg(long)]
    db: Option<PathBuf>,
    /// Files each account made has stored (listed only; there are none).
    #[arg(long, default_value_t = 40)]
    files: usize,

    /// People there at once, step by step.
    #[arg(long, value_delimiter = ',', default_value = "100")]
    steps: Vec<usize>,
    /// Seconds each step is measured for, once everybody has arrived.
    #[arg(long, default_value_t = 60)]
    hold: u64,
    /// People arriving each second.
    #[arg(long, default_value_t = 50.0)]
    arrive: f64,
    /// Out of 100 people, how many have the app open, are in the lobby,
    /// watch, and play.
    #[arg(long, value_delimiter = ',', default_value = "50,20,10,20")]
    mix: Vec<usize>,
    /// Seconds a move takes, on average.
    #[arg(long, default_value_t = 6.0)]
    think: f64,
    /// Seconds between looks at the cloud.
    #[arg(long, default_value_t = 120.0)]
    sync: f64,
    /// Of 100 looks at the cloud, how many find something to upload.
    #[arg(long, default_value_t = 30)]
    upload: u32,
    #[arg(long, default_value_t = 30)]
    upload_kb: usize,
    /// Visits to the website each minute, for every 100 people.
    #[arg(long, default_value_t = 2.5)]
    visits: f64,
    /// Be apps up to 0.19, which get the lobby whole each time.
    #[arg(long)]
    old: bool,
    /// Instead of the steps: this many people sign up, 50 at a time.
    #[arg(long)]
    signups: Option<usize>,
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
type Stream = Box<dyn Io>;
type Failure = Box<dyn std::error::Error + Send + Sync>;

/// What a stretch of time looked like to the people in it.
#[derive(Default)]
struct Seen {
    waits: BTreeMap<&'static str, Vec<f32>>,
    wrong: BTreeMap<String, u64>,
}

struct Crowd {
    args: Args,
    host: String,
    port: u16,
    tls: Option<TlsConnector>,
    tokens: Vec<String>,
    seen: Mutex<Seen>,
    received: AtomicU64,
    lobby: AtomicU64,
    here: AtomicUsize,
    games: Mutex<HashMap<String, ()>>,
    gate: Semaphore,
}

fn between(low: f64, high: f64) -> Duration {
    Duration::from_secs_f64(rand::rng().random_range(low..=high))
}

/// Around `mean` seconds, as people are: rarely exactly.
fn about(mean: f64) -> Duration {
    between(mean * 0.2, mean * 1.8)
}

impl Crowd {
    fn waited(&self, what: &'static str, since: Instant) {
        let ms = since.elapsed().as_secs_f32() * 1000.0;
        self.seen
            .lock()
            .unwrap()
            .waits
            .entry(what)
            .or_default()
            .push(ms);
    }

    fn wrong(&self, what: impl std::fmt::Display) {
        let what: String = what.to_string().chars().take(90).collect();
        *self.seen.lock().unwrap().wrong.entry(what).or_default() += 1;
    }

    fn address(&self, person: usize) -> String {
        format!(
            "10.{}.{}.{}",
            person >> 16 & 255,
            person >> 8 & 255,
            person & 255
        )
    }

    async fn connect(&self) -> Result<Stream, Failure> {
        let tcp = TcpStream::connect((self.host.as_str(), self.port)).await?;
        tcp.set_nodelay(true)?;
        Ok(match &self.tls {
            None => Box::new(tcp),
            Some(tls) => {
                let name = ServerName::try_from(self.host.clone())?;
                Box::new(tls.connect(name, tcp).await?)
            }
        })
    }

    async fn web(&self) -> Result<SendRequest<Full<Bytes>>, Failure> {
        let (send, conn) =
            hyper::client::conn::http1::handshake(TokioIo::new(self.connect().await?)).await?;
        tokio::spawn(conn);
        Ok(send)
    }

    async fn ask(
        &self,
        to: &mut SendRequest<Full<Bytes>>,
        person: usize,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Bytes,
    ) -> Result<(u16, Bytes), Failure> {
        let mut r = Request::builder()
            .method(method)
            .uri(path)
            .header("host", &self.host);
        // The page itself is read here, so it comes as it is.
        if path != "/" {
            r = r.header("accept-encoding", "gzip");
        }
        if self.args.vary {
            r = r.header("x-test-address", self.address(person));
        }
        if let Some(token) = token {
            r = r.header("authorization", format!("Bearer {token}"));
        }
        if body.first() == Some(&b'{') {
            r = r.header("content-type", "application/json");
        }
        let answer = async {
            to.ready().await?;
            let r = to.send_request(r.body(Full::new(body))?).await?;
            let status = r.status().as_u16();
            Ok::<_, Failure>((status, r.into_body().collect().await?.to_bytes()))
        };
        let (status, body) = tokio::time::timeout(Duration::from_secs(30), answer)
            .await
            .map_err(|_| "no answer within 30 s")??;
        self.received.fetch_add(body.len() as u64, Relaxed);
        Ok((status, body))
    }

    // ---- With the app open ----

    async fn app(self: Arc<Self>, person: usize) {
        let token = self.tokens[person % self.tokens.len()].clone();
        tokio::time::sleep(between(0.0, self.args.sync.min(10.0))).await;
        loop {
            if let Err(e) = self.sync(person, &token).await {
                self.wrong(format!("sync: {e}"));
            }
            tokio::time::sleep(about(self.args.sync)).await;
        }
    }

    async fn sync(&self, person: usize, token: &str) -> Result<(), Failure> {
        let start = Instant::now();
        let mut web = self.web().await?;
        let none = Bytes::new();
        let (status, body) = self
            .ask(
                &mut web,
                person,
                Method::GET,
                "/api/cloud",
                Some(token),
                none,
            )
            .await?;
        if status != 200 {
            return Err(format!("the list: {status}").into());
        }
        self.waited("sync", start);
        if rand::rng().random_range(0..100) >= self.args.upload {
            return Ok(());
        }
        let list: Value = serde_json::from_slice(&body)?;
        let id = "00000000000000000000000000000001";
        let was = list["files"]
            .as_array()
            .and_then(|f| f.iter().find(|f| f["id"] == id))
            .map_or(0, |f| f["version"].as_u64().unwrap_or(0));
        let file: Bytes = {
            let mut file = vec![1u8; self.args.upload_kb * 1024];
            rand::rng().fill(&mut file[..]);
            file[0] = 1;
            file.into()
        };
        let start = Instant::now();
        let path = format!("/api/cloud/{id}?was={was}");
        let (status, _) = self
            .ask(&mut web, person, Method::PUT, &path, Some(token), file)
            .await?;
        // 409: another device was first (a token used twice here).
        if status != 200 && status != 409 {
            return Err(format!("an upload: {status}").into());
        }
        self.waited("upload", start);
        Ok(())
    }

    // ---- The website ----

    async fn visit(&self, person: usize) -> Result<(), Failure> {
        let start = Instant::now();
        let mut web = self.web().await?;
        let token = self.tokens.first().map(String::as_str);
        let (status, body) = self
            .ask(&mut web, person, Method::GET, "/", None, Bytes::new())
            .await?;
        if status != 200 {
            return Err(format!("the page: {status}").into());
        }
        let text = String::from_utf8_lossy(&body).into_owned();
        let mut files: Vec<String> = text
            .split('"')
            .filter(|t| t.starts_with("/assets/"))
            .map(str::to_owned)
            .collect();
        files.push("/keys.wasm".into());
        files.push("/core.wasm".into());
        for file in files {
            let (status, _) = self
                .ask(&mut web, person, Method::GET, &file, token, Bytes::new())
                .await?;
            if status != 200 {
                return Err(format!("{file}: {status}").into());
            }
        }
        self.waited("website", start);
        Ok(())
    }

    // ---- Online ----

    async fn online(&self, person: usize) -> Result<Person<'_>, Failure> {
        let _turn = self.gate.acquire().await?;
        let start = Instant::now();
        let arrive = async {
            let stream = self.connect().await?;
            let scheme = if self.tls.is_some() { "wss" } else { "ws" };
            let lobby = if self.args.old { "" } else { "?lobby=changes" };
            let mut r = format!("{scheme}://{}/ws{lobby}", self.host).into_client_request()?;
            if self.args.vary {
                r.headers_mut()
                    .insert("x-test-address", self.address(person).parse()?);
            }
            let (ws, _) = tokio_tungstenite::client_async(r, stream).await?;
            let (sink, stream) = ws.split();
            let mut p = Person {
                crowd: self,
                sink,
                stream,
                name: String::new(),
                offers: Vec::new(),
            };
            p.send(json!({"t": "guest"})).await?;
            let session = p.expect("session").await?;
            p.name = session["user"]["name"].as_str().unwrap_or("").to_owned();
            Ok::<_, Failure>(p)
        };
        let p = tokio::time::timeout(Duration::from_secs(30), arrive)
            .await
            .map_err(|_| "could not get in within 30 s")??;
        self.waited("getting in", start);
        Ok(p)
    }

    async fn in_lobby(&self, person: usize) -> Result<(), Failure> {
        let mut me = self.online(person).await?;
        // One in three offers a game now and then.
        let offers = person.is_multiple_of(3);
        loop {
            if offers {
                me.send(json!({"t": "seek", "time": {"initial": 180, "increment": 2}}))
                    .await?;
            }
            me.read_for(between(15.0, 45.0)).await?;
            if offers {
                if me.offers.is_empty() {
                    self.wrong("an offer was not in the lobby within the time");
                }
                for id in std::mem::take(&mut me.offers) {
                    me.send(json!({"t": "cancel_seek", "id": id})).await?;
                }
                me.read_for(about(30.0)).await?;
            }
        }
    }

    async fn watching(&self, person: usize) -> Result<(), Failure> {
        let mut me = self.online(person).await?;
        loop {
            let game = {
                let games = self.games.lock().unwrap();
                let at = rand::rng().random_range(0..games.len().max(1));
                games.keys().nth(at).cloned()
            };
            let Some(game) = game else {
                me.read_for(Duration::from_secs(5)).await?;
                continue;
            };
            me.send(json!({"t": "watch", "game": game})).await?;
            let until = Instant::now() + about(240.0);
            while Instant::now() < until {
                me.read_for(Duration::from_secs(5)).await?;
                if !self.games.lock().unwrap().contains_key(&game) {
                    break;
                }
            }
            me.send(json!({"t": "unwatch", "game": game})).await?;
        }
    }

    /// Two people playing one game after another.
    async fn playing(&self, person: usize) -> Result<(), Failure> {
        let mut a = self.online(person).await?;
        let mut b = self.online(person + 1).await?;
        loop {
            let time = json!({"initial": 600, "increment": 5});
            a.send(json!({"t": "challenge", "to": b.name, "time": time, "color": "white"}))
                .await?;
            let offer = b.expect("challenge").await?;
            b.send(json!({"t": "accept_challenge", "id": offer["challenge"]["id"]}))
                .await?;
            let game = a.expect("game").await?;
            b.expect("game").await?;
            let id = game["game"]["id"].as_str().unwrap_or("").to_owned();
            self.games.lock().unwrap().insert(id.clone(), ());
            let sent = Mutex::new((0, Instant::now()));
            let start = game["game"]["fen"].as_str().unwrap_or("").to_owned();
            let played = tokio::try_join!(
                a.play(&id, Color::White, start.clone(), &sent),
                b.play(&id, Color::Black, start, &sent)
            );
            self.games.lock().unwrap().remove(&id);
            played?;
            let rest = between(2.0, 10.0);
            tokio::try_join!(a.read_for(rest), b.read_for(rest))?;
        }
    }

    /// Does something for as long as the crowd is here, coming back in when
    /// thrown out as the app does.
    async fn keep_at(self: Arc<Self>, what: Role, person: usize) {
        loop {
            let ended = match what {
                Role::App => return self.app(person).await,
                Role::Lobby => self.in_lobby(person).await,
                Role::Watch => self.watching(person).await,
                Role::Play => self.playing(person).await,
            };
            if let Err(e) = ended {
                self.wrong(format!("{what:?}: {e}"));
            }
            tokio::time::sleep(between(1.0, 5.0)).await;
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum Role {
    App,
    Lobby,
    Watch,
    Play,
}

/// Somebody connected for playing online.
struct Person<'a> {
    crowd: &'a Crowd,
    sink: SplitSink<WebSocketStream<Stream>, Message>,
    stream: SplitStream<WebSocketStream<Stream>>,
    name: String,
    /// Games this person offers, by number.
    offers: Vec<u64>,
}

impl Person<'_> {
    async fn send(&mut self, v: Value) -> Result<(), Failure> {
        Ok(self.sink.send(Message::text(v.to_string())).await?)
    }

    /// The next message, or none within `wait`.
    async fn next(&mut self, wait: Duration) -> Result<Option<String>, Failure> {
        let text = match tokio::time::timeout(wait, self.stream.next()).await {
            Err(_) => return Ok(None),
            Ok(None) => return Err("the connection closed".into()),
            Ok(Some(msg)) => match msg? {
                Message::Text(text) => text.as_str().to_owned(),
                Message::Close(_) => return Err("the connection was closed".into()),
                // Answers to pings go out with the next message sent.
                _ => {
                    self.sink.flush().await?;
                    return Ok(Some(String::new()));
                }
            },
        };
        self.crowd.received.fetch_add(text.len() as u64, Relaxed);
        if text.starts_with(r#"{"t":"lobby"#) {
            self.crowd.lobby.fetch_add(text.len() as u64, Relaxed);
            if !self.name.is_empty() && text.contains(&self.name) {
                self.note_offers(&text)?;
            }
        } else if text.starts_with(r#"{"t":"error""#) {
            self.crowd.wrong(&text);
        }
        Ok(Some(text))
    }

    async fn read_for(&mut self, time: Duration) -> Result<(), Failure> {
        let until = Instant::now() + time;
        while let left = until.saturating_duration_since(Instant::now())
            && !left.is_zero()
        {
            self.next(left).await?;
        }
        Ok(())
    }

    async fn expect(&mut self, kind: &str) -> Result<Value, Failure> {
        let start = format!(r#"{{"t":"{kind}""#);
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match self.next(left).await? {
                Some(text) if text.starts_with(&start) => return Ok(serde_json::from_str(&text)?),
                Some(_) => {}
                None => return Err(format!("no {kind} within 30 s").into()),
            }
        }
    }

    fn note_offers(&mut self, lobby: &str) -> Result<(), Failure> {
        let v: Value = serde_json::from_str(lobby)?;
        for s in v["seeks"].as_array().into_iter().flatten() {
            if s["by"] == self.name.as_str()
                && let Some(id) = s["id"].as_u64()
                && !self.offers.contains(&id)
            {
                self.offers.push(id);
            }
        }
        Ok(())
    }

    async fn play(
        &mut self,
        id: &str,
        me: Color,
        mut fen: String,
        sent: &Mutex<(u32, Instant)>,
    ) -> Result<(), Failure> {
        let mut ply = 0u32;
        loop {
            let pos = Position::from_fen(&fen).map_err(|e| format!("{e:?}"))?;
            if pos.turn() == me {
                self.read_for(about(self.crowd.args.think)).await?;
                if ply >= 80 {
                    self.send(json!({"t": "resign", "game": id})).await?;
                } else {
                    let moves = pos.legal_moves();
                    let mv = moves[rand::rng().random_range(0..moves.len())];
                    *sent.lock().unwrap() = (ply + 1, Instant::now());
                    self.send(json!({"t": "move", "game": id, "uci": pos.uci(mv), "ply": ply}))
                        .await?;
                }
            }
            // Until the position changes.
            loop {
                let Some(text) = self.next(Duration::from_secs(60)).await? else {
                    return Err("nothing heard for a minute in a game".into());
                };
                if text.starts_with(r#"{"t":"ended""#) {
                    return Ok(());
                }
                if !text.starts_with(r#"{"t":"moved""#) {
                    continue;
                }
                let v: Value = serde_json::from_str(&text)?;
                ply = v["ply"].as_u64().unwrap_or(0) as u32;
                fen = v["fen"].as_str().unwrap_or("").to_owned();
                let (at, when) = *sent.lock().unwrap();
                let mine = (ply % 2 == 1) == (me == Color::White);
                if at == ply && !mine {
                    self.crowd.waited("a move", when);
                }
                // The last move of a game is followed by its end.
                if Position::from_fen(&fen).is_ok_and(|p| p.legal_moves().is_empty()) {
                    continue;
                }
                break;
            }
        }
    }
}

fn make(args: &Args, people: usize) {
    let store = Store::open(args.db.as_deref().expect("--db")).expect("open the database");
    let hash = hash_password(&"ab".repeat(32)).expect("hash");
    let mut tokens = String::new();
    for i in 0..people {
        let keys = Keys {
            salt: "00".repeat(16),
            wrapped: "00".repeat(60),
            recovery_auth: "00".repeat(32),
            recovery_wrapped: "00".repeat(60),
        };
        let user = store
            .create_account(&format!("crowd{i}"), &hash, Some(&keys))
            .expect("make an account");
        for f in 0..args.files {
            store
                .put_object(user, &format!("{:032x}", f + 16), 0, 30_000, "none")
                .expect("list a file");
        }
        let token: String = (0..32)
            .map(|_| format!("{:02x}", rand::rng().random::<u8>()))
            .collect();
        store.create_session(&token, user).expect("sign in");
        tokens += &token;
        tokens.push('\n');
    }
    std::fs::write(args.tokens.as_deref().expect("--tokens"), tokens).expect("write the tokens");
}

fn percentile(sorted: &[f32], p: f64) -> f32 {
    sorted[((sorted.len() - 1) as f64 * p).round() as usize]
}

impl Crowd {
    /// Prints what happened since the last call; false if people would
    /// have called it broken.
    fn report(&self, seconds: f64) -> bool {
        let seen = std::mem::take(&mut *self.seen.lock().unwrap());
        let mb = |n: &AtomicU64| n.swap(0, Relaxed) as f64 / 1e6 / seconds;
        println!(
            "  received {:.2} MB/s, of it lobby {:.2} MB/s; games on {}",
            mb(&self.received),
            mb(&self.lobby),
            self.games.lock().unwrap().len()
        );
        let mut fine = true;
        let mut all = 0;
        for (what, mut ms) in seen.waits {
            ms.sort_by(f32::total_cmp);
            all += ms.len() as u64;
            let slow = percentile(&ms, 0.95);
            println!(
                "  {what:<11} {:>7}  half within {:>6.0} ms, 95 of 100 within {:>6.0} ms, 99 {:>6.0} ms, worst {:>6.0} ms",
                ms.len(),
                percentile(&ms, 0.5),
                slow,
                percentile(&ms, 0.99),
                ms[ms.len() - 1]
            );
            fine &= slow < if what == "website" { 10_000.0 } else { 1_000.0 };
        }
        for (what, n) in &seen.wrong {
            println!("  WRONG {n} x {what}");
        }
        let wrong: u64 = seen.wrong.values().sum();
        fine && wrong * 100 <= all
    }
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    if let Some(people) = args.make {
        return make(&args, people);
    }
    let (secure, rest) = match args.to.split_once("://") {
        Some(("https", rest)) => (true, rest),
        Some(("http", rest)) => (false, rest),
        _ => panic!("--to needs http:// or https://"),
    };
    let (host, port) = match rest.trim_end_matches('/').split_once(':') {
        Some((host, port)) => (host, port.parse().expect("a port")),
        None => (rest.trim_end_matches('/'), if secure { 443 } else { 80 }),
    };
    let tls = secure.then(|| {
        let mut roots = RootCertStore::empty();
        for cert in CertificateDer::pem_file_iter(&args.ca).expect("read --ca") {
            let _ = roots.add(cert.expect("a certificate"));
        }
        #[allow(deprecated)] // No post-quantum key exchange: this only loads a server.
        let ring = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
        let config = ClientConfig::builder_with_provider(ring)
            .with_safe_default_protocol_versions()
            .expect("the usual versions of TLS")
            .with_root_certificates(roots)
            .with_no_client_auth();
        TlsConnector::from(Arc::new(config))
    });
    let tokens = args.tokens.as_ref().map_or_else(Vec::new, |f| {
        let text = std::fs::read_to_string(f).expect("read --tokens");
        text.lines().map(str::to_owned).collect()
    });
    let crowd = Arc::new(Crowd {
        host: host.to_owned(),
        port,
        tls,
        tokens,
        seen: Mutex::default(),
        received: AtomicU64::new(0),
        lobby: AtomicU64::new(0),
        here: AtomicUsize::new(0),
        games: Mutex::default(),
        gate: Semaphore::new(200),
        args,
    });
    if let Some(n) = crowd.args.signups {
        return sign_up(&crowd, n).await;
    }

    let visitors = Arc::clone(&crowd);
    tokio::spawn(async move {
        let mut n = 5_000_000;
        loop {
            let each_second = visitors.here.load(Relaxed) as f64 * visitors.args.visits / 6000.0;
            // Looked at often, as the crowd grows meanwhile.
            tokio::time::sleep(Duration::from_millis(50)).await;
            if !rand::rng().random_bool((each_second * 0.05).min(1.0)) {
                continue;
            }
            n += 1;
            let crowd = Arc::clone(&visitors);
            tokio::spawn(async move {
                if let Err(e) = crowd.visit(n).await {
                    crowd.wrong(format!("website: {e}"));
                }
            });
        }
    });

    let mix = &crowd.args.mix;
    assert_eq!(mix.iter().sum::<usize>(), 100, "--mix adds up to 100");
    let mut person = 0;
    for &step in &crowd.args.steps {
        while person < step {
            // Spread out, so that every step has the same mix.
            let at = person * 37 % 100;
            let role = if at < mix[0] {
                Role::App
            } else if at < mix[0] + mix[1] {
                Role::Lobby
            } else if at < mix[0] + mix[1] + mix[2] {
                Role::Watch
            } else {
                Role::Play
            };
            // A pair takes the places of two.
            if !matches!(role, Role::Play) || at.is_multiple_of(2) {
                let number = person * 2;
                tokio::spawn(Arc::clone(&crowd).keep_at(role, number));
            }
            person += 1;
            crowd.here.store(person, Relaxed);
            tokio::time::sleep(Duration::from_secs_f64(1.0 / crowd.args.arrive)).await;
        }
        println!("{step} people, arriving:");
        crowd.report(step as f64 / crowd.args.arrive);
        tokio::time::sleep(Duration::from_secs(15)).await;
        crowd.report(15.0);
        let start = Instant::now();
        println!(
            "{step} people, measured from {}:",
            sq_server::store::unix_now()
        );
        tokio::time::sleep(Duration::from_secs(crowd.args.hold)).await;
        let fine = crowd.report(start.elapsed().as_secs_f64());
        println!("  => {}", if fine { "fine" } else { "NOT FINE" });
        if !fine {
            break;
        }
    }
}

async fn sign_up(crowd: &Arc<Crowd>, people: usize) {
    let start = Instant::now();
    let turns = Arc::new(Semaphore::new(50));
    let mut all = Vec::new();
    for i in 0..people {
        let (crowd, turns) = (Arc::clone(crowd), Arc::clone(&turns));
        all.push(tokio::spawn(async move {
            let _turn = turns.acquire().await;
            let start = Instant::now();
            let body = json!({
                "name": format!("new{i}x{}", sq_server::store::unix_now() % 100_000),
                "salt": "00".repeat(16), "auth": "ab".repeat(32), "wrapped": "00".repeat(60),
                "recovery_auth": "00".repeat(32), "recovery_wrapped": "00".repeat(60),
            });
            let made = async {
                let mut web = crowd.web().await?;
                let body = body.to_string().into();
                crowd
                    .ask(
                        &mut web,
                        i,
                        Method::POST,
                        "/api/account/register",
                        None,
                        body,
                    )
                    .await
            };
            match made.await {
                Ok((200, _)) => crowd.waited("signing up", start),
                Ok((status, body)) => {
                    crowd.wrong(format!("{status} {}", String::from_utf8_lossy(&body)))
                }
                Err(e) => crowd.wrong(e),
            }
        }));
    }
    for one in all {
        let _ = one.await;
    }
    let took = start.elapsed().as_secs_f64();
    println!(
        "{people} sign-ups, 50 at a time: {:.1} a second",
        people as f64 / took
    );
    crowd.report(took);
}
