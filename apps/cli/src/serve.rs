//! `sq serve`: the application API over HTTP, bound to localhost only, for
//! running the interface in a browser during development.
//! `POST /api/<command>` with a JSON body returns the command's JSON
//! result, or `{"error": "..."}` with status 400.
//!
//! Being on localhost is not enough: any web page the user visits can send
//! requests to 127.0.0.1, and with DNS rebinding read the answers. So only
//! requests addressed to localhost, from the app's own pages (or from no
//! page at all, like curl), with a JSON body, are served. No CORS headers
//! are sent, so other pages can neither send JSON here nor read answers.
//! That keeps out web pages, not programs: anything running on this
//! computer, under any account, can use the API, and through it read and
//! write files as the user who started it. It is not for shared machines.
//!
//! The HTTP side is small and strict, since the commands are what matter:
//! one request per connection, a head of at most 16 KiB, a body of at most
//! 128 MiB sent with a Content-Length, time limits for both to arrive, and
//! a cap on the connections served at once. Each connection has its own
//! thread, so a long command (an import, an analysis) never holds up the
//! others; database commands that find the database busy say so after a
//! short wait (see `sq_app`).

use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use sq_app::App;

/// The Vite dev server, which proxies `/api` here.
const DEV_PORT: u16 = 5173;
/// Largest request head: request line and headers.
const MAX_HEAD: usize = 16 * 1024;
/// Largest request body for `import_pgn_text` (PGN text can be big).
const MAX_BODY: usize = 128 * 1024 * 1024;
/// Largest request body for any other command: a few hundred moves, or
/// a FEN, take a few kilobytes.
const MAX_ARGS: usize = 1024 * 1024;

/// Limits on connections; tests shorten the times.
#[derive(Clone, Copy)]
struct Limits {
    /// Connections served at once; each has a thread.
    connections: usize,
    /// How long a connection past that number waits for a place before
    /// it is told the server is busy.
    queue: Duration,
    /// Time for the request head to arrive.
    head: Duration,
    /// Time for the whole body to arrive.
    body: Duration,
    /// Time to send the answer to a client that does not read it.
    write: Duration,
}

const LIMITS: Limits = Limits {
    connections: 64,
    queue: Duration::from_secs(2),
    head: Duration::from_secs(10),
    body: Duration::from_secs(120),
    write: Duration::from_secs(30),
};

pub fn run(port: u16, db: Option<PathBuf>) -> Result<()> {
    let app = Arc::new(App::new());
    app.set_puzzle_store(std::env::temp_dir().join("4knights-puzzles.sqlite"));
    // For development: the bundled databases, installed under the system's
    // temporary folder from the games in the repository's `data` folder.
    let bundled = PathBuf::from("data/mcd");
    if bundled.is_dir() {
        app.set_catalog(std::env::temp_dir().join("4knights-databases"), bundled);
    }
    if let Some(db) = db {
        let info = app.open_database(&db_path(&db)?).map_err(|e| anyhow!(e))?;
        println!("Opened {} ({} games)", info.path, info.games);
    }
    let listener = TcpListener::bind(("127.0.0.1", port))
        .with_context(|| format!("cannot listen on 127.0.0.1:{port}"))?;
    let port = listener.local_addr()?.port();
    println!(
        "Serving the {} API on http://127.0.0.1:{port}/api/",
        crate::PRODUCT_NAME
    );
    println!("For development: any program on this computer can use it.");
    serve(&listener, &app, port, LIMITS);
    Ok(())
}

/// The `--db` folder as the app takes it: a full path. A relative one means
/// the current folder, as everywhere on the command line; a `~` at the
/// start is left for the app to expand (no shell expands it in
/// `--db=~/games`), not made into a folder named `~` here.
fn db_path(db: &Path) -> Result<String> {
    let from_home = db.components().next().is_some_and(|c| c.as_os_str() == "~");
    let db = if from_home {
        db.to_owned()
    } else {
        std::path::absolute(db).with_context(|| db.display().to_string())?
    };
    Ok(db.display().to_string())
}

/// Answers connections on `listener` for ever, each on its own thread.
/// `port` is the one the listener has, for checking `Host`.
fn serve(listener: &TcpListener, app: &Arc<App>, port: u16, limits: Limits) {
    let open = Arc::new(AtomicUsize::new(0));
    // When the last wait for a place came to nothing: connections all held
    // up (stalled clients, say). Until one frees, refuse without waiting,
    // or each connection queued behind would wait in turn.
    let mut gave_up: Option<Instant> = None;
    for stream in listener.incoming() {
        let Ok(stream) = stream else {
            // Out of file descriptors, say: wait rather than spin.
            std::thread::sleep(Duration::from_millis(50));
            continue;
        };
        let wait = match gave_up {
            Some(at) if at.elapsed() < limits.queue => Duration::ZERO,
            _ => limits.queue,
        };
        let Some(slot) = Slot::take(&open, limits.connections, wait) else {
            gave_up = Some(Instant::now());
            refuse(stream);
            continue;
        };
        gave_up = None;
        let app = Arc::clone(app);
        // If no thread can be started, the closure is dropped, and the
        // connection closed and its place given back with it.
        let _ = std::thread::Builder::new()
            .name("sq-serve".into())
            .spawn(move || {
                let _slot = slot;
                handle(&app, stream, port, limits);
            });
    }
}

/// One of the connections served at once, given back when dropped.
struct Slot(Arc<AtomicUsize>);

impl Slot {
    /// Takes one of `places`, waiting `wait` at most for one to come free.
    /// Meanwhile new connections wait their turn in the listen queue.
    fn take(open: &Arc<AtomicUsize>, places: usize, wait: Duration) -> Option<Slot> {
        let deadline = Instant::now() + wait;
        loop {
            if open.fetch_add(1, Ordering::SeqCst) < places {
                return Some(Slot(Arc::clone(open)));
            }
            open.fetch_sub(1, Ordering::SeqCst);
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Turns a connection away without waiting on it: this runs on the thread
/// that accepts connections.
fn refuse(stream: TcpStream) {
    let _ = stream.set_nonblocking(true);
    let body = json!({ "error": "The server is busy. Try again in a moment." });
    let _ = (&stream).write_all(&response(503, &body));
}

/// What went wrong with a request: the status and a message.
type Failure = (u16, String);

fn handle(app: &App, mut stream: TcpStream, port: u16, limits: Limits) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_write_timeout(Some(limits.write));
    let (status, body) = match answer(app, &mut stream, port, limits) {
        Ok(value) => (200, value),
        Err((status, message)) => (status, json!({ "error": message })),
    };
    let _ = stream.write_all(&response(status, &body));
    let _ = stream.shutdown(Shutdown::Write);
    drain(&mut stream);
}

/// Reads one request from `stream` and runs its command.
fn answer(app: &App, stream: &mut TcpStream, port: u16, limits: Limits) -> Result<Value, Failure> {
    let (head, mut body) = read_head(stream, limits.head)?;
    let request = parse_head(&head)?;
    check(
        request.header("Host")?,
        request.header("Origin")?,
        request.header("Content-Type")?,
        port,
    )
    .map_err(|why| (403, why.to_owned()))?;
    let command = match (
        request.method.as_str(),
        request.target.strip_prefix("/api/"),
    ) {
        ("POST", Some(rest)) => rest.split('?').next().unwrap_or(rest).to_owned(),
        _ => return Err((404, "POST /api/<command>".into())),
    };
    if request.header("Transfer-Encoding")?.is_some() {
        return Err((411, "Send the body with a Content-Length.".into()));
    }
    let length = match request.header("Content-Length")? {
        None => 0,
        Some(n) => n
            .parse::<usize>()
            .ok()
            .filter(|_| n.bytes().all(|b| b.is_ascii_digit()))
            .ok_or((400, "Bad Content-Length.".to_owned()))?,
    };
    let max = if matches!(
        command.as_ref(),
        "import_pgn_text" | "import_pgn_text_into" | "update_game"
    ) {
        MAX_BODY
    } else {
        MAX_ARGS
    };
    if length > max {
        return Err((413, "That request is too large.".into()));
    }
    // One request per connection: anything after the body is not read.
    body.truncate(length);
    if body.len() < length
        && request
            .header("Expect")?
            .is_some_and(|e| e.eq_ignore_ascii_case("100-continue"))
    {
        let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
    }
    read_body(stream, &mut body, length, limits.body)?;
    let text =
        std::str::from_utf8(&body).map_err(|_| (400, "The body is not UTF-8 text.".into()))?;
    let args = if text.trim().is_empty() {
        Value::Object(Default::default())
    } else {
        serde_json::from_str(text).map_err(|e| (400, format!("bad JSON: {e}")))?
    };
    app.call(&command, args).map_err(|e| (400, e))
}

/// Reads into `buf` what has arrived, waiting until `deadline` at most.
fn read_some(stream: &mut TcpStream, buf: &mut [u8], deadline: Instant) -> Result<usize, Failure> {
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err((408, "The request took too long to arrive.".into()));
        }
        stream
            .set_read_timeout(Some(left))
            .map_err(|e| (500, e.to_string()))?;
        match stream.read(buf) {
            Ok(0) => return Err((400, "The request ended early.".into())),
            Ok(n) => return Ok(n),
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(e) => return Err((400, e.to_string())),
        }
    }
}

/// Reads the request head, up to the blank line. Returns it, without the
/// blank line, and whatever of the body came with it.
fn read_head(stream: &mut TcpStream, time: Duration) -> Result<(Vec<u8>, Vec<u8>), Failure> {
    let deadline = Instant::now() + time;
    let mut data = Vec::with_capacity(2048);
    let mut chunk = [0u8; 4096];
    // Where the blank line may start, among what has not been searched:
    // a head sent a byte at a time is not searched again from the start
    // for each byte.
    let mut from = 0;
    loop {
        if let Some(at) = data[from..].windows(4).position(|w| w == b"\r\n\r\n") {
            let end = from + at;
            if end > MAX_HEAD {
                break;
            }
            let body = data.split_off(end + 4);
            data.truncate(end);
            return Ok((data, body));
        }
        if data.len() > MAX_HEAD + 3 {
            break;
        }
        // The blank line can begin in the last three bytes searched.
        from = data.len().saturating_sub(3);
        let n = read_some(stream, &mut chunk, deadline)?;
        data.extend_from_slice(&chunk[..n]);
    }
    Err((431, "The request headers are too large.".into()))
}

/// Reads the rest of a body of `length` bytes into `body`.
fn read_body(
    stream: &mut TcpStream,
    body: &mut Vec<u8>,
    length: usize,
    time: Duration,
) -> Result<(), Failure> {
    let deadline = Instant::now() + time;
    // Grown as the data arrives, not as claimed.
    body.reserve(length.min(1 << 20).saturating_sub(body.len()));
    let mut chunk = vec![0u8; 64 * 1024];
    while body.len() < length {
        let want = (length - body.len()).min(chunk.len());
        let n = read_some(stream, &mut chunk[..want], deadline)?;
        body.extend_from_slice(&chunk[..n]);
    }
    Ok(())
}

/// Reads and drops what the client still sends, briefly, before the
/// connection closes: closing with data unread resets the connection, and
/// the client may then lose the answer (a 413, say).
fn drain(stream: &mut TcpStream) {
    let deadline = Instant::now() + Duration::from_secs(1);
    let mut left: usize = 8 << 20;
    let mut buf = [0u8; 16 * 1024];
    while left > 0 {
        let wait = deadline.saturating_duration_since(Instant::now());
        if wait.is_zero() || stream.set_read_timeout(Some(wait)).is_err() {
            return;
        }
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => left = left.saturating_sub(n),
        }
    }
}

struct Request {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

impl Request {
    /// The value of header `name`. A header that matters here sent twice
    /// is refused rather than guessed at (two `Host`s, say).
    fn header(&self, name: &str) -> Result<Option<&str>, Failure> {
        let mut values = self
            .headers
            .iter()
            .filter(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str());
        let first = values.next();
        if values.next().is_some() {
            return Err((400, format!("The {name} header was sent twice.")));
        }
        Ok(first)
    }
}

fn parse_head(head: &[u8]) -> Result<Request, Failure> {
    let bad = |why: &str| (400, why.to_owned());
    let head = std::str::from_utf8(head).map_err(|_| bad("The request head is not text."))?;
    let mut lines = head.split("\r\n");
    let mut parts = lines.next().unwrap_or_default().split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(bad("Bad request line."));
    };
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return Err((505, "Only HTTP/1.0 and HTTP/1.1 are spoken here.".into()));
    }
    let token = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
    };
    if !token(method) {
        return Err(bad("Bad request line."));
    }
    let mut headers = Vec::new();
    for line in lines {
        // Folded lines (starting with a space) are refused with the rest.
        match line.split_once(':') {
            Some((name, value)) if token(name) => {
                headers.push((name.to_owned(), value.trim_matches([' ', '\t']).to_owned()))
            }
            _ => return Err(bad("Bad header line.")),
        }
    }
    Ok(Request {
        method: method.to_owned(),
        target: target.to_owned(),
        headers,
    })
}

fn response(status: u16, body: &Value) -> Vec<u8> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        408 => "Request Timeout",
        411 => "Length Required",
        413 => "Content Too Large",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        505 => "HTTP Version Not Supported",
        _ => "Internal Server Error",
    };
    let body = body.to_string();
    let mut out = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    out.extend_from_slice(body.as_bytes());
    out
}

/// Whether a request may be served: addressed to this machine by name,
/// sent by one of the app's own pages or by no page, carrying JSON.
fn check(
    host: Option<&str>,
    origin: Option<&str>,
    content_type: Option<&str>,
    port: u16,
) -> Result<(), &'static str> {
    let local = |authority: &str| {
        [port, DEV_PORT].iter().any(|p| {
            authority == format!("localhost:{p}")
                || authority == format!("127.0.0.1:{p}")
                || authority == format!("[::1]:{p}")
        })
    };
    if !host.is_some_and(local) {
        return Err("This server only answers requests to localhost.");
    }
    if let Some(origin) = origin
        && !origin.strip_prefix("http://").is_some_and(local)
    {
        return Err("Requests from other sites are not allowed.");
    }
    let json = content_type.is_some_and(|t| {
        t.split(';')
            .next()
            .is_some_and(|t| t.trim().eq_ignore_ascii_case("application/json"))
    });
    if !json {
        return Err("Send the arguments as application/json.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const JSON: Option<&str> = Some("application/json");

    #[test]
    fn serves_the_app_and_local_tools() {
        // Through the Vite proxy, from the app's page.
        assert!(
            check(
                Some("localhost:5173"),
                Some("http://localhost:5173"),
                JSON,
                8164
            )
            .is_ok()
        );
        // Directly, from curl or the CLI (no Origin).
        assert!(
            check(
                Some("127.0.0.1:8164"),
                None,
                Some("application/json; charset=utf-8"),
                8164
            )
            .is_ok()
        );
    }

    #[test]
    fn refuses_other_sites() {
        // A page elsewhere posting to localhost.
        assert!(
            check(
                Some("127.0.0.1:8164"),
                Some("https://evil.example"),
                JSON,
                8164
            )
            .is_err()
        );
        // DNS rebinding: the browser sends the attacker's host name.
        assert!(
            check(
                Some("evil.example:8164"),
                Some("http://evil.example:8164"),
                JSON,
                8164
            )
            .is_err()
        );
        assert!(check(None, None, JSON, 8164).is_err());
        // A "simple" cross-site form post cannot set a JSON content type.
        assert!(check(Some("127.0.0.1:8164"), None, Some("text/plain"), 8164).is_err());
        // Another port on this machine is another site.
        assert!(
            check(
                Some("127.0.0.1:8164"),
                Some("http://localhost:3000"),
                JSON,
                8164
            )
            .is_err()
        );
        // Sandboxed frames and local files send "null".
        assert!(check(Some("127.0.0.1:8164"), Some("null"), JSON, 8164).is_err());
    }

    /// A server on a free port with short time limits.
    fn start(limits: Limits) -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = Arc::new(App::new());
        std::thread::spawn(move || serve(&listener, &app, port, limits));
        port
    }

    const QUICK: Limits = Limits {
        connections: 16,
        queue: Duration::from_millis(200),
        head: Duration::from_millis(500),
        body: Duration::from_millis(500),
        write: Duration::from_secs(5),
    };

    /// Sends `raw` and returns the status and body of the answer.
    fn exchange(port: u16, raw: &[u8]) -> (u16, String) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        // The server may answer (and stop reading) before all is sent.
        let _ = s.write_all(raw);
        let mut answer = Vec::new();
        let _ = s.read_to_end(&mut answer);
        parse_answer(&answer)
    }

    fn parse_answer(answer: &[u8]) -> (u16, String) {
        let text = String::from_utf8_lossy(answer);
        let status = text
            .split(' ')
            .nth(1)
            .and_then(|s| s.parse().ok())
            .unwrap_or_else(|| panic!("no answer: {text:?}"));
        let body = text.split_once("\r\n\r\n").map_or("", |(_, b)| b);
        (status, body.to_owned())
    }

    fn post(port: u16, command: &str, extra: &str, body: &str) -> Vec<u8> {
        format!(
            "POST /api/{command} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
             Content-Type: application/json\r\n{extra}Content-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    #[test]
    fn answers_commands_and_refuses_other_sites_over_http() {
        let port = start(QUICK);
        let (status, body) = exchange(port, &post(port, "info", "", "{}"));
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("\"name\":\"4Knights\""), "{body}");
        // No body at all is an empty argument list.
        let (status, _) = exchange(port, &post(port, "info", "", ""));
        assert_eq!(status, 200);
        let (status, body) = exchange(port, &post(port, "nope", "", "{}"));
        assert_eq!(
            (status, body.contains("unknown command")),
            (400, true),
            "{body}"
        );
        let (status, body) = exchange(port, &post(port, "position", "", "{\"fen\": 5"));
        assert_eq!((status, body.contains("bad JSON")), (400, true), "{body}");

        let evil = post(port, "info", "Origin: https://evil.example\r\n", "{}");
        assert_eq!(exchange(port, &evil).0, 403);
        let rebound = String::from_utf8(post(port, "info", "", "{}"))
            .unwrap()
            .replace("Host: 127.0.0.1", "Host: evil.example");
        assert_eq!(exchange(port, rebound.as_bytes()).0, 403);
        // A preflight gets no CORS headers, so the browser sends nothing.
        let preflight = format!(
            "OPTIONS /api/info HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\n\
             Access-Control-Request-Method: POST\r\n\r\n"
        );
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(preflight.as_bytes()).unwrap();
        let mut answer = String::new();
        s.read_to_string(&mut answer).unwrap();
        assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
        assert!(
            !answer.to_ascii_lowercase().contains("access-control"),
            "{answer}"
        );
        // Two Host headers (one local, one not) are not guessed at.
        let twice = String::from_utf8(post(port, "info", "Host: evil.example\r\n", "{}")).unwrap();
        assert_eq!(exchange(port, twice.as_bytes()).0, 400);
        let get = format!(
            "GET /api/info HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\n\r\n"
        );
        assert_eq!(exchange(port, get.as_bytes()).0, 404);
    }

    #[test]
    fn malformed_and_oversized_requests_are_refused_and_the_server_carries_on() {
        let port = start(QUICK);
        // tiny_http aborted the whole process on this one: it allocated
        // the claimed body when the request was dropped.
        let huge = post(port, "info", "", "{}");
        let huge = String::from_utf8(huge)
            .unwrap()
            .replace("Content-Length: 2", "Content-Length: 99999999999999");
        assert_eq!(exchange(port, huge.as_bytes()).0, 413);
        let overflow = huge.replace("99999999999999", "999999999999999999999999");
        assert_eq!(exchange(port, overflow.as_bytes()).0, 400);
        let signed = huge.replace("99999999999999", "+2");
        assert_eq!(exchange(port, signed.as_bytes()).0, 400);
        // A body past the limit: refused while it is still being sent.
        let mut raw = String::from_utf8(post(port, "import_pgn_text", "", ""))
            .unwrap()
            .replace(
                "Content-Length: 0",
                &format!("Content-Length: {}", MAX_BODY + 1),
            )
            .into_bytes();
        raw.extend(std::iter::repeat_n(b' ', 1 << 20));
        assert_eq!(exchange(port, &raw).0, 413);
        // Only an import needs more than a little.
        let moves = format!("{{\"fen\":\"x\",\"pad\":\"{}\"}}", "a".repeat(MAX_ARGS));
        assert_eq!(exchange(port, &post(port, "position", "", &moves)).0, 413);
        let text = format!(
            "{{\"name\":\"a.pgn\",\"text\":\"{}\"}}",
            " ".repeat(MAX_ARGS)
        );
        let (status, body) = exchange(port, &post(port, "import_pgn_text", "", &text));
        assert!(body.contains("No database is open"), "{status} {body}");
        let chunked = post(port, "info", "Transfer-Encoding: chunked\r\n", "");
        assert_eq!(exchange(port, &chunked).0, 411);
        // Headers without end.
        let mut endless = b"POST /api/info HTTP/1.1\r\nX: ".to_vec();
        endless.extend(std::iter::repeat_n(b'a', MAX_HEAD + 100));
        assert_eq!(exchange(port, &endless).0, 431);
        for bad in [
            &b"GARBAGE\r\n\r\n"[..],
            b"POST /api/info HTTP/1.1 extra\r\n\r\n",
            b"POST /api/info HTTP/1.1\r\nno colon\r\n\r\n",
            b"POST /api/info HTTP/1.1\r\n folded: x\r\n\r\n",
            b"POST /api/info HTTP/1.1\r\nBad\xffName: x\r\n\r\n",
        ] {
            assert_eq!(
                exchange(port, bad).0,
                400,
                "{}",
                String::from_utf8_lossy(bad)
            );
        }
        assert_eq!(exchange(port, b"POST /api/info HTTP/2.0\r\n\r\n").0, 505);
        let not_text = post(port, "info", "", "\u{1}");
        let mut not_text = not_text[..not_text.len() - 1].to_vec();
        not_text.push(0xff);
        assert_eq!(exchange(port, &not_text).0, 400);
        // Still answering.
        assert_eq!(exchange(port, &post(port, "info", "", "{}")).0, 200);
    }

    #[test]
    fn stalled_requests_time_out_without_holding_up_others() {
        let port = start(QUICK);
        // Clients that stop half way: in the head, and in the body. Under
        // tiny_http eight of these stopped the server answering at all.
        let mut stalled = Vec::new();
        for i in 0..12 {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            if i % 2 == 0 {
                s.write_all(b"POST /api/info HTTP/1.1\r\nHost: 127.0.0.1")
                    .unwrap();
            } else {
                let mut raw = post(port, "info", "", "{}");
                let text = String::from_utf8(raw.clone()).unwrap();
                raw = text
                    .replace("Content-Length: 2", "Content-Length: 100000")
                    .into_bytes();
                s.write_all(&raw).unwrap();
            }
            stalled.push(s);
        }
        let started = Instant::now();
        assert_eq!(exchange(port, &post(port, "info", "", "{}")).0, 200);
        assert!(started.elapsed() < Duration::from_millis(400));
        // They are timed out and answered, and their places freed.
        for mut s in stalled {
            s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            let mut answer = Vec::new();
            let _ = s.read_to_end(&mut answer);
            assert_eq!(parse_answer(&answer).0, 408);
        }
        for _ in 0..QUICK.connections * 2 {
            assert_eq!(exchange(port, &post(port, "info", "", "{}")).0, 200);
        }
    }

    #[test]
    fn connections_past_the_limit_wait_their_turn_then_hear_the_server_is_busy() {
        let limits = Limits {
            connections: 3,
            head: Duration::from_secs(2),
            ..QUICK
        };
        let port = start(limits);
        let held: Vec<TcpStream> = (0..3)
            .map(|_| TcpStream::connect(("127.0.0.1", port)).unwrap())
            .collect();
        std::thread::sleep(Duration::from_millis(100));
        let (status, body) = exchange(port, b"");
        assert_eq!(status, 503, "{body}");
        // Straight away now, without another wait.
        let started = Instant::now();
        assert_eq!(exchange(port, b"").0, 503);
        assert!(started.elapsed() < limits.queue, "{:?}", started.elapsed());
        drop(held);
        // Places come back as connections end.
        let deadline = Instant::now() + Duration::from_secs(5);
        while exchange(port, &post(port, "info", "", "{}")).0 != 200 {
            assert!(Instant::now() < deadline, "places were not given back");
            std::thread::sleep(Duration::from_millis(50));
        }
        // A burst of quick requests larger than the number of places is
        // served in turn, not turned away.
        let burst: Vec<_> = (0..30)
            .map(|_| std::thread::spawn(move || exchange(port, &post(port, "info", "", "{}")).0))
            .collect();
        for b in burst {
            assert_eq!(b.join().unwrap(), 200);
        }
    }

    #[test]
    fn long_commands_do_not_hold_up_quick_ones() {
        let port = start(QUICK);
        // Nine Master-level bot moves at once (1.5 s of thought each); with
        // eight fixed workers the next request waited for one to end.
        let bots: Vec<_> = (0..9)
            .map(|_| {
                std::thread::spawn(move || {
                    let body = r#"{"start_fen":"r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3","moves":[],"level":7}"#;
                    exchange(port, &post(port, "bot_move", "", body))
                })
            })
            .collect();
        std::thread::sleep(Duration::from_millis(300));
        let started = Instant::now();
        let body = r#"{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"}"#;
        assert_eq!(exchange(port, &post(port, "position", "", body)).0, 200);
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "{:?}",
            started.elapsed()
        );
        for b in bots {
            assert_eq!(b.join().unwrap().0, 200);
        }
    }

    #[test]
    fn expect_continue_is_answered() {
        let port = start(QUICK);
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let head = format!(
            "POST /api/info HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Type: application/json\r\n\
             Expect: 100-continue\r\nContent-Length: 2\r\n\r\n"
        );
        s.write_all(head.as_bytes()).unwrap();
        let mut first = [0u8; 25];
        s.read_exact(&mut first).unwrap();
        assert_eq!(&first, b"HTTP/1.1 100 Continue\r\n\r\n");
        s.write_all(b"{}").unwrap();
        let mut answer = Vec::new();
        s.read_to_end(&mut answer).unwrap();
        assert_eq!(parse_answer(&answer).0, 200);
    }

    #[test]
    fn heads_that_arrive_in_pieces_are_read() {
        let port = start(Limits {
            head: Duration::from_secs(10),
            ..QUICK
        });
        let send = |raw: &[u8], pieces: &[usize]| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.set_nodelay(true).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            let mut at = 0;
            for &end in pieces.iter().chain([&raw.len()]) {
                s.write_all(&raw[at..end]).unwrap();
                at = end;
                // Long enough for the server to read this piece alone.
                std::thread::sleep(Duration::from_millis(20));
            }
            let mut answer = Vec::new();
            let _ = s.read_to_end(&mut answer);
            parse_answer(&answer).0
        };
        // The blank line split between pieces at each place it can be.
        let raw = post(port, "info", "", "{}");
        let blank = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        for split in blank - 1..=blank + 5 {
            assert_eq!(send(&raw, &[split]), 200, "split at {split}");
        }
        assert_eq!(send(&raw, &[blank + 1, blank + 2, blank + 3]), 200);
        // A head near the limit, a byte at a time.
        let pad = format!("X-Pad: {}\r\n", "a".repeat(MAX_HEAD - 300));
        let raw = post(port, "info", &pad, "{}");
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_nodelay(true).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        for byte in raw.chunks(1) {
            s.write_all(byte).unwrap();
        }
        let mut answer = Vec::new();
        let _ = s.read_to_end(&mut answer);
        assert_eq!(parse_answer(&answer).0, 200);
    }

    #[test]
    fn db_paths_from_the_command_line() {
        let here = std::env::current_dir().unwrap();
        let full = |p: &Path| p.display().to_string();
        assert_eq!(
            db_path(Path::new("games")).unwrap(),
            full(&here.join("games"))
        );
        assert_eq!(
            db_path(&here.join("a").join("games")).unwrap(),
            full(&here.join("a").join("games"))
        );
        // `--db=~/games` arrives as it was typed: the app takes `~` to be
        // the home folder, so it is not made a folder named `~` here.
        assert_eq!(
            db_path(&Path::new("~").join("games")).unwrap(),
            full(&Path::new("~").join("games"))
        );
        assert_eq!(db_path(Path::new("~")).unwrap(), "~");
        // Only `~` alone stands for the home folder.
        assert_eq!(
            db_path(Path::new("~games")).unwrap(),
            full(&here.join("~games"))
        );
    }
}
