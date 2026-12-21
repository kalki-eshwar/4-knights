//! The return trip of "Sign in with Lichess".
//!
//! The person approves 4Knights on lichess.org in their own browser, and
//! lichess.org sends that browser on to `http://127.0.0.1:<port>/callback`
//! with a one-time code. This is the little listener at that address: it is
//! opened just before the browser is, answers the one request that carries
//! the right `state`, shows a "you can go back" page, and closes again.
//! Nothing is kept: the code is worthless without the secret the app made
//! up for this sign-in (PKCE), and the app trades it for a token itself.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// What came back to the address.
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Callback {
    pub code: String,
}

/// Starts listening on a free port of this computer's loopback address.
pub fn listen() -> Result<(TcpListener, u16), String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Could not open a local address to sign in on: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    Ok((listener, port))
}

/// Waits for the request that carries `state`, up to `wait`, or until `cancel`
/// is set. Requests that do not carry it (a stray program, the browser's
/// icon request) are answered and ignored.
pub fn wait(
    listener: &TcpListener,
    state: &str,
    wait: Duration,
    cancel: &AtomicBool,
) -> Result<Callback, String> {
    let deadline = Instant::now() + wait;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("The sign-in was cancelled.".into());
        }
        if Instant::now() >= deadline {
            return Err("The sign-in took too long, so it was stopped. Try again.".into());
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(result) = answer(stream, state) {
                    return result;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50))
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Reads one request and replies. Some(result) once it was the one waited for.
fn answer(mut stream: TcpStream, state: &str) -> Option<Result<Callback, String>> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buf = [0u8; 4096];
    let mut got = 0;
    // The request line is all that is needed; it ends at the first line break.
    while got < buf.len() {
        match stream.read(&mut buf[got..]) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                got += n;
                if buf[..got].contains(&b'\n') {
                    break;
                }
            }
        }
    }
    let head = String::from_utf8_lossy(&buf[..got]);
    let line = head.lines().next().unwrap_or("");
    let mut parts = line.split_whitespace();
    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if method != "GET" || path != "/callback" {
        reply(&mut stream, 404, "Not found", "");
        return None;
    }
    let param = |name: &str| {
        query
            .split('&')
            .filter_map(|kv| kv.split_once('='))
            .find(|(k, _)| *k == name)
            .map(|(_, v)| decode(v))
    };
    if param("state").as_deref() != Some(state) {
        reply(
            &mut stream,
            400,
            "Not for 4Knights",
            "This address is used by 4Knights to finish signing in. This request did not belong to it.",
        );
        return None;
    }
    if let Some(error) = param("error") {
        let said = param("error_description").unwrap_or(error);
        reply(
            &mut stream,
            200,
            "Not signed in",
            &format!("Lichess said: {said}. You can close this tab and go back to 4Knights."),
        );
        return Some(Err(format!("Lichess did not let 4Knights in: {said}")));
    }
    match param("code").filter(|c| !c.is_empty()) {
        Some(code) => {
            reply(
                &mut stream,
                200,
                "You are signed in",
                "You can close this tab and go back to 4Knights.",
            );
            Some(Ok(Callback { code }))
        }
        None => {
            reply(
                &mut stream,
                400,
                "Nothing to finish",
                "There was no code in that request.",
            );
            None
        }
    }
}

fn reply(stream: &mut TcpStream, status: u16, title: &str, text: &str) {
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>{title}</title>\
         <body style=\"font:18px system-ui,sans-serif;background:#1c1a17;color:#eee;display:grid;place-items:center;height:100vh;margin:0\">\
         <div style=\"text-align:center;max-width:28em;padding:1em\"><h1 style=\"font-weight:600\">{title}</h1><p style=\"color:#bbb\">{}</p></div>",
        text.replace('&', "&amp;").replace('<', "&lt;")
    );
    let reason = if status == 200 { "OK" } else { "Bad Request" };
    let _ = write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

/// A query value with `%XX` and `+` undone.
fn decode(v: &str) -> String {
    let bytes = v.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                    .ok()
                    .and_then(|h| u8::from_str_radix(h, 16).ok());
                if let Some(b) = hex {
                    out.push(b);
                    i += 2;
                } else {
                    out.push(b'%');
                }
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    #[test]
    fn only_the_request_with_the_right_state_finishes_the_sign_in() {
        let (listener, port) = listen().unwrap();
        let waiter = std::thread::spawn(move || {
            wait(
                &listener,
                "s3cret",
                Duration::from_secs(10),
                &AtomicBool::new(false),
            )
        });
        // Strays are answered and ignored.
        assert!(get(port, "/favicon.ico").starts_with("HTTP/1.1 404"));
        assert!(get(port, "/callback?code=evil&state=other").starts_with("HTTP/1.1 400"));
        assert!(get(port, "/callback?state=s3cret").starts_with("HTTP/1.1 400"));
        let page = get(port, "/callback?code=abc%2Fdef%3D&state=s3cret");
        assert!(
            page.starts_with("HTTP/1.1 200") && page.contains("go back to 4Knights"),
            "{page}"
        );
        assert_eq!(
            waiter.join().unwrap().unwrap(),
            Callback {
                code: "abc/def=".into()
            }
        );
    }

    #[test]
    fn a_refusal_comes_back_as_an_error() {
        let (listener, port) = listen().unwrap();
        let waiter = std::thread::spawn(move || {
            wait(
                &listener,
                "st",
                Duration::from_secs(10),
                &AtomicBool::new(false),
            )
        });
        get(
            port,
            "/callback?error=access_denied&error_description=The+resource+owner+denied+the+request&state=st",
        );
        let e = waiter.join().unwrap().unwrap_err();
        assert!(e.contains("The resource owner denied the request"), "{e}");
    }

    #[test]
    fn waiting_ends_when_cancelled_or_out_of_time() {
        let (listener, _) = listen().unwrap();
        let cancel = AtomicBool::new(true);
        assert!(
            wait(&listener, "x", Duration::from_secs(5), &cancel)
                .unwrap_err()
                .contains("cancelled")
        );
        let cancel = AtomicBool::new(false);
        assert!(
            wait(&listener, "x", Duration::from_millis(100), &cancel)
                .unwrap_err()
                .contains("too long")
        );
    }

    #[test]
    fn percent_codes_are_undone() {
        assert_eq!(decode("a%20b+c%2"), "a b c%2");
        assert_eq!(decode("%E2%9C%93"), "✓");
    }
}
