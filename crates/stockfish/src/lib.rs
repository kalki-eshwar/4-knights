//! Stockfish 19, compiled into the program.
//!
//! The engine runs on its own threads inside this process and speaks UCI
//! through two in-memory queues instead of a pipe: [`Stockfish::send`] is a
//! line for the engine's input, and every line it prints arrives on the
//! channel [`Stockfish::start`] returns. Nothing is launched and no file
//! needs to be found; the network is part of the program.
//!
//! Stockfish is free software under the GNU GPL, version 3 or later, and so
//! is this crate's copy of it (`vendor/stockfish`, with its own `Copying.txt`
//! and `AUTHORS`). The only change to its source is in `nnue/network.cpp`:
//! the network is handed in by this crate instead of embedded by the
//! assembler. 4Knights as a whole is AGPL-3.0-or-later, which can carry it.
//!
//! Only one engine runs at a time (Stockfish keeps its state in the process).
//! Where no copy was built for the platform, [`AVAILABLE`] is false and
//! [`Stockfish::start`] says so.

use std::sync::mpsc::{self, Receiver, Sender};

/// The version of Stockfish inside.
pub const VERSION: &str = "Stockfish 19";

/// Whether this build has Stockfish inside.
pub const AVAILABLE: bool = cfg!(sq_sf_any);

#[cfg(sq_sf_any)]
static NET: &[u8] = include_bytes!(env!("SQ_STOCKFISH_NET_FILE"));

type LineFn = unsafe extern "C" fn(ctx: *mut std::ffi::c_void, line: *const u8, len: usize);

#[derive(Clone, Copy)]
struct Api {
    name: &'static str,
    start: unsafe extern "C" fn(*const u8, u32, LineFn, *mut std::ffi::c_void) -> i32,
    send: unsafe extern "C" fn(*const u8, usize),
    stop: unsafe extern "C" fn(),
}

macro_rules! variant {
    ($cfg:meta, $name:literal, $m:ident, $start:ident, $send:ident, $stop:ident) => {
        #[cfg($cfg)]
        mod $m {
            use super::LineFn;
            unsafe extern "C" {
                pub fn $start(
                    net: *const u8,
                    size: u32,
                    f: LineFn,
                    ctx: *mut std::ffi::c_void,
                ) -> i32;
                pub fn $send(line: *const u8, len: usize);
                pub fn $stop();
            }
            pub const API: super::Api = super::Api {
                name: $name,
                start: $start,
                send: $send,
                stop: $stop,
            };
        }
    };
}

variant!(
    sq_sf_sse41,
    "sse41",
    v_sse41,
    sq_sf_start_sse41,
    sq_sf_send_sse41,
    sq_sf_stop_sse41
);
variant!(
    sq_sf_avx2,
    "avx2",
    v_avx2,
    sq_sf_start_avx2,
    sq_sf_send_avx2,
    sq_sf_stop_avx2
);
variant!(
    sq_sf_neon,
    "neon",
    v_neon,
    sq_sf_start_neon,
    sq_sf_send_neon,
    sq_sf_stop_neon
);
variant!(
    sq_sf_dotprod,
    "dotprod",
    v_dotprod,
    sq_sf_start_dotprod,
    sq_sf_send_dotprod,
    sq_sf_stop_dotprod
);

/// The fastest copy this processor can run.
#[allow(unreachable_code)]
fn pick() -> Option<Api> {
    #[cfg(all(sq_sf_avx2, target_arch = "x86_64"))]
    if std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("bmi1") {
        return Some(v_avx2::API);
    }
    #[cfg(all(sq_sf_sse41, target_arch = "x86_64"))]
    if std::arch::is_x86_feature_detected!("sse4.1")
        && std::arch::is_x86_feature_detected!("popcnt")
    {
        return Some(v_sse41::API);
    }
    // Apple silicon always has the dot-product instructions.
    #[cfg(all(sq_sf_dotprod, target_arch = "aarch64", target_os = "macos"))]
    return Some(v_dotprod::API);
    #[cfg(all(sq_sf_dotprod, target_arch = "aarch64", not(target_os = "macos")))]
    if std::arch::is_aarch64_feature_detected!("dotprod") {
        return Some(v_dotprod::API);
    }
    #[cfg(all(sq_sf_neon, target_arch = "aarch64"))]
    return Some(v_neon::API);
    None
}

unsafe extern "C" fn on_line(ctx: *mut std::ffi::c_void, line: *const u8, len: usize) {
    // SAFETY: `ctx` is the Sender boxed in `start`, alive until `stop`
    // returns; `line` holds `len` bytes for this call.
    let (tx, bytes) = unsafe {
        (
            &*(ctx as *const Sender<String>),
            std::slice::from_raw_parts(line, len),
        )
    };
    let _ = tx.send(String::from_utf8_lossy(bytes).into_owned());
}

/// The running engine. Dropping it stops the engine and frees its memory.
pub struct Stockfish {
    api: Api,
    /// Owned by the engine's output callback until `stop`.
    sender: *mut Sender<String>,
}

// SAFETY: the engine is thread-safe behind its own lock, and the raw pointer
// is only freed in `drop`.
unsafe impl Send for Stockfish {}

impl Stockfish {
    /// Starts the engine; every line it prints arrives on the receiver.
    pub fn start() -> Result<(Stockfish, Receiver<String>), String> {
        #[cfg(sq_sf_any)]
        {
            let api = pick().ok_or("This processor cannot run the built-in Stockfish.")?;
            let (tx, rx) = mpsc::channel();
            let sender = Box::into_raw(Box::new(tx));
            let net: &'static [u8] = NET;
            // SAFETY: the network is 'static, the sender outlives the engine
            // (freed in `drop` after `stop`), and `on_line` matches `LineFn`.
            let started =
                unsafe { (api.start)(net.as_ptr(), net.len() as u32, on_line, sender.cast()) };
            if started != 0 {
                // SAFETY: the engine never took the pointer.
                drop(unsafe { Box::from_raw(sender) });
                return Err("The built-in Stockfish is already running.".into());
            }
            Ok((Stockfish { api, sender }, rx))
        }
        #[cfg(not(sq_sf_any))]
        {
            let _ = mpsc::channel::<String>;
            Err("This build has no built-in Stockfish.".into())
        }
    }

    /// Which copy runs, such as "avx2".
    pub fn variant(&self) -> &'static str {
        self.api.name
    }

    /// Gives the engine one command line.
    pub fn send(&self, line: &str) {
        // SAFETY: pointer and length describe `line` for the call.
        unsafe { (self.api.send)(line.as_ptr(), line.len()) }
    }
}

impl Drop for Stockfish {
    fn drop(&mut self) {
        // SAFETY: `stop` waits for the engine's threads, so nothing uses the
        // sender after it returns.
        unsafe {
            (self.api.stop)();
            drop(Box::from_raw(self.sender));
        }
    }
}

#[cfg(all(test, sq_sf_any))]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn lines_until(rx: &Receiver<String>, end: &str, wait: Duration) -> Vec<String> {
        let deadline = Instant::now() + wait;
        let mut seen = Vec::new();
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(l) => {
                    let done = l.starts_with(end);
                    seen.push(l);
                    if done {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        seen
    }

    #[test]
    fn stockfish_answers_uci_and_finds_a_move() {
        let (engine, rx) = Stockfish::start().expect("start");
        assert!(Stockfish::start().is_err(), "only one at a time");
        engine.send("uci");
        let hello = lines_until(&rx, "uciok", Duration::from_secs(20));
        assert!(
            hello.iter().any(|l| l.starts_with("id name Stockfish 19")),
            "{hello:?}"
        );
        engine.send("isready");
        assert_eq!(
            lines_until(&rx, "readyok", Duration::from_secs(20))
                .last()
                .map(String::as_str),
            Some("readyok")
        );
        // Mate in one: Qh5xf7#.
        engine
            .send("position fen r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 2 3");
        engine.send("go depth 8");
        let found = lines_until(&rx, "bestmove", Duration::from_secs(60));
        assert!(
            found.iter().any(|l| l.contains("score mate 1")),
            "{found:?}"
        );
        assert_eq!(
            found.last().map(String::as_str),
            Some("bestmove h5f7"),
            "{found:?}"
        );
        drop(engine);
        // It can be started again afterwards.
        let (again, rx) = Stockfish::start().expect("restart");
        again.send("uci");
        let hello = lines_until(&rx, "uciok", Duration::from_secs(20));
        for name in ["Hash", "Threads", "MultiPV"] {
            assert!(
                hello
                    .iter()
                    .any(|l| l.starts_with(&format!("option name {name} "))),
                "a restarted engine lacks {name}: {hello:?}"
            );
        }
        drop(again);
    }
}
