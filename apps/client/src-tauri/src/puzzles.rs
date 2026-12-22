//! Fetches puzzles to keep on the device. They come from 4Knights' own
//! releases, as ready-made sets named by the signed list of content (see
//! `content.rs`), or, when the user asks for it, from the source: the free
//! collection of lichess.org (CC0). That is one big file, of which only the
//! beginning is read: as much as holds the puzzles asked for. Either comes in
//! pieces, so that a connection that drops costs one piece and not all of it.

use std::io::{self, Read};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use sq_app::{App, MOST_PUZZLES};

use crate::content;

const COLLECTION: &str = "https://database.lichess.org/lichess_db_puzzle.csv.zst";
const PIECE: u64 = 2 * 1024 * 1024;
/// Of a ready-made set, all of which is wanted.
const SET_PIECE: u64 = 8 * 1024 * 1024;
/// How often a piece is tried, and how long to wait before the next try.
const PAUSES: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(4),
    Duration::from_secs(10),
];

struct Piece {
    bytes: Vec<u8>,
    /// How long the whole file is.
    total: u64,
    /// Which edition of the file it is of: a new one comes every month.
    edition: String,
}

enum Failed {
    /// Trying again may help.
    Now(String),
    ForGood(String),
}

/// The file as one stream, fetched piece by piece.
struct Pieces<F> {
    fetch: F,
    pauses: [Duration; 3],
    stopped: Box<dyn Fn() -> bool>,
    piece: Vec<u8>,
    /// How much of `piece` was read.
    used: usize,
    /// How much was fetched, and how much there is.
    fetched: u64,
    total: Option<u64>,
    edition: String,
}

impl<F: FnMut(u64) -> Result<Piece, Failed>> Pieces<F> {
    fn new(fetch: F, pauses: [Duration; 3], stopped: Box<dyn Fn() -> bool>) -> Pieces<F> {
        Pieces {
            fetch,
            pauses,
            stopped,
            piece: Vec::new(),
            used: 0,
            fetched: 0,
            total: None,
            edition: String::new(),
        }
    }

    fn next_piece(&mut self) -> io::Result<()> {
        let mut pauses = self.pauses.into_iter();
        let piece = loop {
            if (self.stopped)() {
                return Err(io::Error::other("The download was stopped."));
            }
            match (self.fetch)(self.fetched) {
                Ok(p) => break p,
                Err(Failed::ForGood(e)) => return Err(io::Error::other(e)),
                Err(Failed::Now(e)) => match pauses.next() {
                    Some(pause) => std::thread::sleep(pause),
                    None => return Err(io::Error::other(e)),
                },
            }
        };
        if self.total.is_some()
            && (self.total != Some(piece.total) || self.edition != piece.edition)
        {
            return Err(io::Error::other(
                "New puzzles were published meanwhile. Start again to get those.",
            ));
        }
        if piece.bytes.is_empty() {
            return Err(io::Error::other("The download broke off."));
        }
        self.fetched += piece.bytes.len() as u64;
        self.total = Some(piece.total);
        self.edition = piece.edition;
        self.piece = piece.bytes;
        self.used = 0;
        Ok(())
    }
}

impl<F: FnMut(u64) -> Result<Piece, Failed>> Read for Pieces<F> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.used == self.piece.len() {
            if self.total.is_some_and(|t| self.fetched >= t) {
                return Ok(0);
            }
            self.next_piece()?;
        }
        let n = (&self.piece[self.used..]).read(buf)?;
        self.used += n;
        Ok(n)
    }
}

/// The length of the whole file, from `bytes 0-9/1234`.
fn total_in(range: &str) -> Option<u64> {
    range
        .strip_prefix("bytes ")?
        .split_once('/')?
        .1
        .parse()
        .ok()
}

/// The host of an address, for messages.
fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    rest.split('/').next().unwrap_or(rest)
}

fn fetch(agent: &ureq::Agent, url: &str, from: u64, size: u64) -> Result<Piece, Failed> {
    let host = host(url);
    let mut answer = agent
        .get(url)
        .header("Range", format!("bytes={from}-{}", from + size - 1))
        .call()
        .map_err(|e| Failed::Now(format!("Could not reach {host}: {e}")))?;
    let header = |name: &str| {
        answer
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    };
    match answer.status().as_u16() {
        206 => {}
        429 => {
            return Err(Failed::ForGood(format!(
                "{host} asks for a pause. Try again in a few minutes."
            )));
        }
        n @ 500.. => return Err(Failed::Now(format!("{host} answered {n}."))),
        n => {
            return Err(Failed::ForGood(format!("{host} answered {n}.")));
        }
    }
    let total = total_in(&header("content-range"))
        .ok_or_else(|| Failed::ForGood(format!("{host} gave no puzzles.")))?;
    let edition = header("last-modified");
    let bytes = answer
        .body_mut()
        .with_config()
        .limit(size + 1)
        .read_to_vec()
        .map_err(|e| Failed::Now(format!("The download from {host} broke off: {e}")))?;
    Ok(Piece {
        bytes,
        total,
        edition,
    })
}

/// Passes on what it reads, and fails at the end when that was not what the
/// signed list says: the set is then thrown away.
struct Checked<R> {
    from: R,
    hash: Sha256,
    sha256: String,
}

impl<R: Read> Read for Checked<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.from.read(buf)?;
        if n > 0 || buf.is_empty() {
            self.hash.update(&buf[..n]);
            return Ok(n);
        }
        let hash: String = (self.hash.clone().finalize().iter())
            .map(|b| format!("{b:02x}"))
            .collect();
        if hash.eq_ignore_ascii_case(self.sha256.trim()) {
            Ok(0)
        } else {
            Err(io::Error::other(
                "The puzzles do not match their checksum and were discarded.",
            ))
        }
    }
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        // For one piece, on a slow connection.
        .timeout_global(Some(Duration::from_secs(300)))
        .https_only(true)
        .http_status_as_error(false)
        .user_agent(concat!("4Knights/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

/// The file at `url` as a stream that ends when the making of the set is stopped.
fn stream(app: &Arc<App>, url: String, size: u64) -> impl Read + use<> {
    let agent = agent();
    let asked = Arc::clone(app);
    Pieces::new(
        move |from| fetch(&agent, &url, from, size),
        PAUSES,
        Box::new(move || asked.puzzles_stopped()),
    )
}

/// A set that is ready to be downloaded.
#[derive(Serialize)]
pub struct PuzzleSet {
    pub id: String,
    pub puzzles: u64,
    /// How much there is to download.
    pub size: u64,
}

/// The ready-made sets, the smallest first.
#[tauri::command]
pub async fn puzzle_sets() -> Result<Vec<PuzzleSet>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut sets: Vec<PuzzleSet> = content::puzzle_packs()?
            .into_iter()
            .map(|(p, f)| PuzzleSet {
                id: p.id,
                puzzles: p.puzzles,
                size: f.size,
            })
            .collect();
        sets.sort_by_key(|s| s.puzzles);
        Ok(sets)
    })
    .await
    .map_err(|e| format!("Looking for puzzles failed: {e}"))?
}

/// Gets a ready-made set and keeps it on the device, like `puzzles_fetch`.
#[tauri::command]
pub async fn puzzles_install(
    state: tauri::State<'_, Arc<App>>,
    id: String,
) -> Result<Option<u64>, String> {
    let app = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        // The address and the checksum come from the signed list, never from the interface.
        let (pack, file) = content::puzzle_packs()?
            .into_iter()
            .find(|(p, _)| p.id == id)
            .ok_or("That set is not offered any more.")?;
        let whole = stream(&app, file.url, SET_PIECE);
        keep(&app, whole, file.sha256, pack.puzzles)
    })
    .await
    .map_err(|e| format!("Fetching the puzzles failed: {e}"))?
}

/// All of a ready-made set: only its end shows that it is the right one.
fn keep(app: &App, set: impl Read, sha256: String, of: u64) -> Result<Option<u64>, String> {
    let checked = Checked {
        from: set,
        hash: Sha256::new(),
        sha256,
    };
    match app.fill_puzzles(checked, MOST_PUZZLES, of) {
        Err(_) if app.puzzles_stopped() => Ok(None),
        made => made,
    }
}

/// Gets `most` puzzles from the source and keeps them on the device, in the
/// place of any that were there. Answers how many, or nothing when it was stopped (the
/// command `stop_puzzles`); `puzzle_store` tells how far it has got.
#[tauri::command]
pub async fn puzzles_fetch(
    state: tauri::State<'_, Arc<App>>,
    most: u64,
) -> Result<Option<u64>, String> {
    let app = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let pieces = stream(&app, COLLECTION.into(), PIECE);
        match app.fill_puzzles(pieces, most, most) {
            Err(_) if app.puzzles_stopped() => Ok(None),
            made => made,
        }
    })
    .await
    .map_err(|e| format!("Fetching the puzzles failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const NO_PAUSE: [Duration; 3] = [Duration::ZERO; 3];
    const FILE: &[u8] = b"0123456789";

    fn piece(from: u64, edition: &str) -> Result<Piece, Failed> {
        let from = usize::try_from(from).unwrap();
        Ok(Piece {
            bytes: FILE[from..(from + 4).min(FILE.len())].to_vec(),
            total: FILE.len() as u64,
            edition: edition.into(),
        })
    }

    fn read(fetch: impl FnMut(u64) -> Result<Piece, Failed>) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        Pieces::new(fetch, NO_PAUSE, Box::new(|| false))
            .read_to_end(&mut out)
            .map(|_| out)
            .map_err(|e| e.to_string())
    }

    #[test]
    fn the_pieces_make_the_file_and_a_dropped_one_is_fetched_again() {
        let mut asked = Vec::new();
        let whole = read(|from| {
            asked.push(from);
            if asked.len() == 2 {
                return Err(Failed::Now("dropped".into()));
            }
            piece(from, "a")
        });
        assert_eq!(whole.unwrap(), FILE);
        assert_eq!(asked, [0, 4, 4, 8]);
    }

    #[test]
    fn it_gives_up_in_the_end() {
        let mut tries = 0;
        let r = read(|_| {
            tries += 1;
            Err(Failed::Now("no internet".into()))
        });
        assert_eq!((r.unwrap_err().as_str(), tries), ("no internet", 4));
        let mut tries = 0;
        assert!(
            read(|_| {
                tries += 1;
                Err(Failed::ForGood("gone".into()))
            })
            .is_err()
        );
        assert_eq!(tries, 1);
        // Another edition's middle does not fit this one's beginning.
        assert!(read(|from| piece(from, if from == 0 { "a" } else { "b" })).is_err());
        let mut out = Vec::new();
        let stopped =
            Pieces::new(|f| piece(f, "a"), NO_PAUSE, Box::new(|| true)).read_to_end(&mut out);
        assert!(stopped.is_err() && out.is_empty());
    }

    #[test]
    fn the_length_is_read_from_the_answer() {
        assert_eq!(total_in("bytes 0-2097151/311006374"), Some(311_006_374));
        assert_eq!(total_in("bytes 0-9/*"), None);
        assert_eq!(total_in(""), None);
    }

    #[test]
    fn a_set_is_kept_only_when_it_is_the_one_that_was_signed() {
        let dir = std::env::temp_dir().join(format!("sq-puzzle-set-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let app = App::new();
        app.set_puzzle_store(dir.join("puzzles.sqlite"));
        let set = "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,Themes\n\
            00sHx,q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17,e8d7 a2e6 d7d8 f7f8,1760,80,83,mate\n";
        let sha: String = Sha256::digest(set)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let many = || {
            app.call("puzzle_store", serde_json::json!({})).unwrap()["puzzles"]
                .as_u64()
                .unwrap()
        };
        let changed = set.replace("1760", "1761");
        let e = keep(&app, changed.as_bytes(), sha.clone(), 1).unwrap_err();
        assert!(e.contains("checksum"), "{e}");
        assert_eq!(many(), 0);
        assert_eq!(keep(&app, set.as_bytes(), sha, 1).unwrap(), Some(1));
        assert_eq!(many(), 1);
        assert!(keep(&app, changed.as_bytes(), "00".into(), 1).is_err());
        assert_eq!(many(), 1, "the old set stays");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn messages_name_the_host() {
        assert_eq!(host(COLLECTION), "database.lichess.org");
        assert_eq!(host("nonsense"), "nonsense");
    }

    /// Fetches the first piece: `cargo test -p sq-client -- --ignored`.
    #[test]
    #[ignore = "needs the internet"]
    fn the_collection_is_there() {
        let agent = ureq::Agent::new_with_defaults();
        let Ok(p) = fetch(&agent, COLLECTION, 0, PIECE) else {
            panic!("no answer")
        };
        assert_eq!(p.bytes.len() as u64, PIECE);
        assert!(p.total > 100 * PIECE);
    }
}
