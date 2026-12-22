//! The puzzles kept on the device, so that they need no internet: made from
//! the free collection of lichess.org, which the app fetches or the user
//! has downloaded.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::TryLockError;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use sq_db::Error;

use crate::{App, full_path, lock};

/// The most puzzles kept: more than there are.
pub const MOST_PUZZLES: u64 = 20_000_000;
/// The most puzzles given at once, and of those not wanted again.
const MAX_LIMIT: usize = 50;
const MAX_SKIP: usize = 5_000;

#[derive(Default)]
pub(crate) struct Puzzles {
    /// The file they are in. Held while it is read, replaced or deleted.
    file: Mutex<Option<PathBuf>>,
    /// Held while a new set is made.
    making: Mutex<()>,
    /// How far that has got.
    done: Mutex<Option<Making>>,
    stop: AtomicBool,
}

#[derive(Serialize, Clone, Copy)]
pub struct Making {
    pub done: u64,
    pub of: u64,
}

/// What there is on the device.
#[derive(Serialize)]
pub struct PuzzleStoreJson {
    pub puzzles: u64,
    /// The set being made, if one is.
    pub making: Option<Making>,
}

#[derive(Deserialize)]
pub struct AddPuzzlesArgs {
    pub path: String,
    pub most: u64,
}

#[derive(Deserialize)]
pub struct StoredPuzzlesArgs {
    /// One of Lichess's themes; left out, any will do.
    pub theme: Option<String>,
    pub rating: i32,
    /// Ids of puzzles that are not wanted again.
    #[serde(default)]
    pub skip: Vec<String>,
    pub limit: Option<usize>,
}

#[derive(Serialize)]
pub struct StoredPuzzleJson {
    pub id: String,
    pub fen: String,
    pub side: String,
    pub last: String,
    pub solution: Vec<String>,
    pub rating: i32,
    pub themes: Vec<&'static str>,
}

/// What went wrong, in the words of whatever read the collection.
fn said(e: Error) -> String {
    match e {
        Error::Io(e) => e.to_string(),
        Error::Invalid(m) => {
            let mut m = m;
            m[..1].make_ascii_uppercase();
            format!("{m}.")
        }
        e => e.to_string(),
    }
}

/// Clears the progress when the making ends, however it does.
struct Working<'a>(&'a Puzzles);

impl Drop for Working<'_> {
    fn drop(&mut self) {
        *lock(&self.0.done) = None;
    }
}

impl App {
    /// Says which file the puzzles on this device are in. Without it there
    /// are none, and none can be added.
    pub fn set_puzzle_store(&self, file: PathBuf) {
        *lock(&self.stored.file) = Some(file);
    }

    fn puzzle_file(&self) -> Result<PathBuf, String> {
        lock(&self.stored.file)
            .clone()
            .ok_or_else(|| "Puzzles cannot be kept here.".into())
    }

    pub(crate) fn puzzle_store(&self) -> Result<Option<PuzzleStoreJson>, String> {
        let file = lock(&self.stored.file);
        let Some(path) = file.as_deref() else {
            return Ok(None);
        };
        Ok(Some(PuzzleStoreJson {
            puzzles: sq_db::count_puzzles(path).map_err(said)?,
            making: *lock(&self.stored.done),
        }))
    }

    pub(crate) fn stored_puzzles(
        &self,
        a: &StoredPuzzlesArgs,
    ) -> Result<Vec<StoredPuzzleJson>, String> {
        let file = lock(&self.stored.file);
        let Some(path) = file.as_deref() else {
            return Ok(Vec::new());
        };
        let skip = &a.skip[a.skip.len().saturating_sub(MAX_SKIP)..];
        let limit = a.limit.unwrap_or(1).clamp(1, MAX_LIMIT);
        let rating = a.rating.clamp(0, 4000);
        let found = sq_db::find_puzzles(path, a.theme.as_deref(), rating, skip, limit);
        Ok(found
            .map_err(said)?
            .into_iter()
            .map(|p| StoredPuzzleJson {
                side: p.fen.split(' ').nth(1).unwrap_or("w").to_owned(),
                id: p.id,
                fen: p.fen,
                last: p.last,
                solution: p.solution,
                rating: p.rating,
                themes: p.themes,
            })
            .collect())
    }

    /// Makes the set anew with up to `most` puzzles read from the
    /// collection. The old one stays until the new one is complete. `of` is
    /// how many are expected, for the progress. Answers how many there are,
    /// or `None` when it was stopped.
    pub fn fill_puzzles(
        &self,
        collection: impl Read,
        most: u64,
        of: u64,
    ) -> Result<Option<u64>, String> {
        let path = self.puzzle_file()?;
        let _one = match self.stored.making.try_lock() {
            Ok(one) => one,
            Err(TryLockError::Poisoned(e)) => PoisonError::into_inner(e),
            Err(TryLockError::WouldBlock) => {
                return Err("Puzzles are being added already.".into());
            }
        };
        self.stored.stop.store(false, Ordering::Relaxed);
        *lock(&self.stored.done) = Some(Making { done: 0, of });
        let _working = Working(&self.stored);
        let most = most.clamp(1, MOST_PUZZLES);
        let made = sq_db::build_puzzles(&path, collection, most, &mut |done| {
            *lock(&self.stored.done) = Some(Making { done, of });
            !self.stored.stop.load(Ordering::Relaxed)
        })
        .map_err(said)?;
        if made.is_some() {
            let _reading = lock(&self.stored.file);
            sq_db::replace_puzzles(&path).map_err(said)?;
        }
        Ok(made)
    }

    /// Makes the set from the collection as the user downloaded it.
    pub(crate) fn add_puzzles(&self, a: &AddPuzzlesArgs) -> Result<Option<u64>, String> {
        let file = full_path(&a.path)?;
        self.fill_puzzles(open_plain(&file)?, a.most, a.most)
    }

    /// Ends the making of a set; the answer of that says so.
    pub(crate) fn stop_puzzles(&self) {
        self.stored.stop.store(true, Ordering::Relaxed);
    }

    /// Whether the making of a set was asked to end.
    pub fn puzzles_stopped(&self) -> bool {
        self.stored.stop.load(Ordering::Relaxed)
    }

    pub(crate) fn remove_puzzles(&self) -> Result<(), String> {
        let file = lock(&self.stored.file);
        file.as_deref()
            .map_or(Ok(()), |p| sq_db::remove_puzzles(p).map_err(said))
    }
}

/// Opens a plain file: a pipe or a device would never end.
fn open_plain(file: &Path) -> Result<std::fs::File, String> {
    let shown = file.display();
    match std::fs::metadata(file) {
        Ok(m) if m.is_file() => {}
        Ok(_) => return Err(format!("{shown} is not a file.")),
        Err(e) => return Err(format!("{shown}: {e}")),
    }
    std::fs::File::open(file).map_err(|e| format!("{shown}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn puzzles_are_added_found_and_removed() {
        let dir = std::env::temp_dir().join(format!("sq-puzzle-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let csv = dir.join("puzzles.csv");
        std::fs::write(
            &csv,
            "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl\n\
             00sHx,q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17,e8d7 a2e6 d7d8 f7f8,1760,80,83,72,mate mateIn2,x\n",
        )
        .unwrap();
        let app = App::new();
        let add = json!({ "path": csv, "most": 100 });
        // Nowhere to keep them.
        assert!(app.call("puzzle_store", json!({})).unwrap().is_null());
        assert!(app.call("add_puzzles", add.clone()).is_err());
        assert_eq!(
            app.call("stored_puzzles", json!({ "rating": 1500 }))
                .unwrap(),
            json!([])
        );

        app.set_puzzle_store(dir.join("kept").join("puzzles.sqlite"));
        assert_eq!(app.call("puzzle_store", json!({})).unwrap()["puzzles"], 0);
        assert_eq!(app.call("add_puzzles", add).unwrap(), 1);
        let store = app.call("puzzle_store", json!({})).unwrap();
        assert_eq!(
            (&store["puzzles"], &store["making"]),
            (&json!(1), &json!(null))
        );
        let ask = |a| app.call("stored_puzzles", a).unwrap();
        let p = &ask(json!({ "theme": "mateIn2", "rating": 1500 }))[0];
        assert_eq!(
            (&p["id"], &p["side"], &p["last"]),
            (&json!("00sHx"), &json!("w"), &json!("e8d7"))
        );
        assert_eq!(ask(json!({ "rating": 1500, "skip": ["00sHx"] })), json!([]));

        let missing = json!({ "path": dir.join("none.csv"), "most": 5 });
        assert!(app.call("add_puzzles", missing).is_err());
        let wrong = app.call(
            "add_puzzles",
            json!({ "path": dir.join("kept").join("puzzles.sqlite"), "most": 5 }),
        );
        assert_eq!(
            wrong.unwrap_err(),
            "This is not the puzzle file of lichess.org."
        );
        assert_eq!(app.call("puzzle_store", json!({})).unwrap()["puzzles"], 1);
        app.call("remove_puzzles", json!({})).unwrap();
        assert_eq!(app.call("puzzle_store", json!({})).unwrap()["puzzles"], 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
