//! Accounts, sessions, ratings and finished games, kept in SQLite.
//!
//! Passwords are stored as Argon2 hashes and session tokens as SHA-256
//! hashes, so a copy of the database cannot be used to sign in.

use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use argon2::Argon2;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use sq_rules::{Ending, Termination};

use crate::glicko::{self, Rating};
use crate::protocol::{Category, GameSummary, TimeControl};

pub type UserId = i64;

/// Sessions last this long after sign-in; then the app asks again.
pub const SESSION_DAYS: i64 = 60;

/// How long a connection waits for the database file to be free.
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

fn session_cutoff() -> i64 {
    unix_now() - SESSION_DAYS * 24 * 3600
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ratings (
    user_id INTEGER NOT NULL REFERENCES users(id),
    category TEXT NOT NULL,
    rating REAL NOT NULL,
    deviation REAL NOT NULL,
    volatility REAL NOT NULL,
    games INTEGER NOT NULL,
    PRIMARY KEY (user_id, category)
);
CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    white TEXT NOT NULL,
    black TEXT NOT NULL,
    white_user INTEGER,
    black_user INTEGER,
    rated INTEGER NOT NULL,
    initial INTEGER NOT NULL,
    increment INTEGER NOT NULL,
    result TEXT NOT NULL,
    reason TEXT NOT NULL,
    moves TEXT NOT NULL,
    pgn TEXT NOT NULL,
    ended INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS games_by_white ON games (white_user, ended);
CREATE INDEX IF NOT EXISTS games_by_black ON games (black_user, ended);
";

#[derive(Debug)]
pub enum StoreError {
    NameTaken,
    Db(rusqlite::Error),
    Hash(String),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StoreError::NameTaken => write!(f, "That name is taken."),
            StoreError::Db(e) => write!(f, "database error: {e}"),
            StoreError::Hash(e) => write!(f, "password hashing failed: {e}"),
        }
    }
}

impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> StoreError {
        StoreError::Db(e)
    }
}

/// A finished game to save. Its result and reason are stored as the
/// PGN result and the ending's code ([`Termination::code`]).
pub struct GameRecord<'a> {
    pub id: &'a str,
    pub white: &'a str,
    pub black: &'a str,
    pub white_user: Option<UserId>,
    pub black_user: Option<UserId>,
    pub rated: bool,
    pub time: TimeControl,
    pub ending: Ending,
    pub moves: &'a str,
    pub pgn: &'a str,
}

/// The reason code for a stored reason. Games saved before the shared
/// ending codes have plain English ("threefold repetition"); they read as
/// the codes sent today. Anything unknown is passed on as it is.
fn reason_code(stored: String) -> String {
    Termination::from_code(&stored).map_or(stored, |t| t.code().to_owned())
}

/// Who played a rated game and how it went, for rating it.
#[derive(Debug, Clone, Copy)]
pub struct RatedResult {
    pub white: UserId,
    pub black: UserId,
    pub category: Category,
    /// White's score: 1, ½ or 0.
    pub white_score: f64,
}

/// Both players' ratings before and after a rated game.
#[derive(Debug, Clone, Copy)]
pub struct NewRatings {
    pub white: (Rating, Rating),
    pub black: (Rating, Rating),
}

/// SQLite with one connection for writes and, for a database file,
/// another for reads: in WAL mode reads then never wait for a write.
pub struct Store {
    write: Mutex<Connection>,
    read: Option<Mutex<Connection>>,
}

pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn token_hash(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Hashes a password with Argon2id. Slow on purpose; call it off the async
/// threads.
pub fn hash_password(password: &str) -> Result<String, StoreError> {
    let bytes: [u8; 16] = rand::Rng::random(&mut rand::rng());
    let salt = SaltString::encode_b64(&bytes).map_err(|e| StoreError::Hash(e.to_string()))?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| StoreError::Hash(e.to_string()))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|parsed| {
            Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok()
        })
        .unwrap_or(false)
}

impl Store {
    pub fn open(path: &Path) -> Result<Store, StoreError> {
        let mut store = Store::init(Connection::open(path)?)?;
        let read = Connection::open(path)?;
        read.busy_timeout(BUSY_TIMEOUT)?;
        read.pragma_update(None, "query_only", true)?;
        store.read = Some(Mutex::new(read));
        Ok(store)
    }

    /// For tests: one connection does everything.
    pub fn open_in_memory() -> Result<Store, StoreError> {
        Store::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Store, StoreError> {
        conn.busy_timeout(BUSY_TIMEOUT)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // Safe with WAL: a power cut can lose the last commits but never
        // corrupts the file, and commits stop waiting for the disk.
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.execute_batch(SCHEMA)?;
        conn.execute(
            "DELETE FROM sessions WHERE created <= ?1",
            [session_cutoff()],
        )?;
        Ok(Store {
            write: Mutex::new(conn),
            read: None,
        })
    }

    /// The connection for writes.
    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.write.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The connection for reads.
    fn reader(&self) -> MutexGuard<'_, Connection> {
        self.read
            .as_ref()
            .unwrap_or(&self.write)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    pub fn create_user(&self, name: &str, password_hash: &str) -> Result<UserId, StoreError> {
        let conn = self.conn();
        match conn.execute(
            "INSERT INTO users (name, password, created) VALUES (?1, ?2, ?3)",
            params![name, password_hash, unix_now()],
        ) {
            Ok(_) => Ok(conn.last_insert_rowid()),
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                Err(StoreError::NameTaken)
            }
            Err(e) => Err(e.into()),
        }
    }

    /// The user's id, name as registered, and password hash.
    pub fn user_by_name(&self, name: &str) -> Result<Option<(UserId, String, String)>, StoreError> {
        Ok(self
            .reader()
            .query_row(
                "SELECT id, name, password FROM users WHERE name = ?1",
                [name],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?)
    }

    pub fn create_session(&self, token: &str, user: UserId) -> Result<(), StoreError> {
        self.conn().execute(
            "INSERT INTO sessions (token_hash, user_id, created) VALUES (?1, ?2, ?3)",
            params![token_hash(token), user, unix_now()],
        )?;
        Ok(())
    }

    pub fn session_user(&self, token: &str) -> Result<Option<(UserId, String)>, StoreError> {
        Ok(self
            .reader()
            .query_row(
                "SELECT users.id, users.name FROM sessions JOIN users ON users.id = sessions.user_id
                 WHERE sessions.token_hash = ?1 AND sessions.created > ?2",
                params![token_hash(token), session_cutoff()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }

    pub fn delete_session(&self, token: &str) -> Result<(), StoreError> {
        self.conn().execute(
            "DELETE FROM sessions WHERE token_hash = ?1",
            [token_hash(token)],
        )?;
        Ok(())
    }

    /// The user's rating and number of rated games in a category.
    pub fn rating(&self, user: UserId, category: Category) -> Result<(Rating, u32), StoreError> {
        read_rating(&self.reader(), user, category)
    }

    pub fn ratings(&self, user: UserId) -> Result<Vec<(Category, Rating, u32)>, StoreError> {
        let conn = self.reader();
        Category::ALL
            .into_iter()
            .map(|c| read_rating(&conn, user, c).map(|(r, n)| (c, r, n)))
            .collect()
    }

    pub fn set_rating(
        &self,
        user: UserId,
        category: Category,
        rating: Rating,
        games: u32,
    ) -> Result<(), StoreError> {
        write_rating(&self.conn(), user, category, rating, games)
    }

    pub fn save_game(&self, g: &GameRecord<'_>) -> Result<(), StoreError> {
        write_game(&self.conn(), g)
    }

    /// Saves a finished game. For a rated game it also rates both players
    /// from their current ratings, in the same transaction, so games that
    /// end at the same time cannot overwrite each other's rating changes.
    pub fn save_finished(
        &self,
        game: &GameRecord<'_>,
        rated: Option<&RatedResult>,
    ) -> Result<Option<NewRatings>, StoreError> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let ratings = match rated {
            Some(r) => {
                let (w, w_games) = read_rating(&tx, r.white, r.category)?;
                let (b, b_games) = read_rating(&tx, r.black, r.category)?;
                let w2 = glicko::update(w, &[(b, r.white_score)]);
                let b2 = glicko::update(b, &[(w, 1.0 - r.white_score)]);
                write_rating(&tx, r.white, r.category, w2, w_games + 1)?;
                write_rating(&tx, r.black, r.category, b2, b_games + 1)?;
                Some(NewRatings {
                    white: (w, w2),
                    black: (b, b2),
                })
            }
            None => None,
        };
        write_game(&tx, game)?;
        tx.commit()?;
        Ok(ratings)
    }

    pub fn game_pgn(&self, id: &str) -> Result<Option<String>, StoreError> {
        Ok(self
            .reader()
            .query_row("SELECT pgn FROM games WHERE id = ?1", [id], |r| r.get(0))
            .optional()?)
    }

    pub fn game_exists(&self, id: &str) -> Result<bool, StoreError> {
        Ok(self
            .reader()
            .query_row("SELECT 1 FROM games WHERE id = ?1", [id], |_| Ok(()))
            .optional()?
            .is_some())
    }

    pub fn recent_games(&self, user: UserId, limit: u32) -> Result<Vec<GameSummary>, StoreError> {
        let conn = self.reader();
        // The newest of each colour through its index, then merged: with
        // `white_user = ?1 OR black_user = ?1` SQLite reads and sorts every
        // game the user ever played (68 ms for 400,000; this is 0.2 ms).
        // UNION, not UNION ALL, so a game against oneself is listed once.
        // Games that ended in the same second come newest saved first
        // (rowid), so which are listed, and in what order, is decided;
        // each index holds its rows in (user, ended, rowid) order, so each
        // half is still read from its index without sorting.
        let mut stmt = conn.prepare_cached(RECENT_GAMES)?;
        let rows = stmt.query_map(params![user, limit], |r| {
            Ok(GameSummary {
                id: r.get(0)?,
                white: r.get(1)?,
                black: r.get(2)?,
                result: r.get(3)?,
                reason: reason_code(r.get(4)?),
                time: TimeControl {
                    initial: r.get(5)?,
                    increment: r.get(6)?,
                },
                rated: r.get(7)?,
                ended: r.get(8)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

/// A user's newest games as either colour (see `Store::recent_games`).
/// The last column, the rowid, only orders games that ended together.
const RECENT_GAMES: &str = "
    SELECT * FROM (
      SELECT id, white, black, result, reason, initial, increment, rated, ended, rowid AS r
      FROM games WHERE white_user = ?1 ORDER BY ended DESC, rowid DESC LIMIT ?2)
    UNION
    SELECT * FROM (
      SELECT id, white, black, result, reason, initial, increment, rated, ended, rowid AS r
      FROM games WHERE black_user = ?1 ORDER BY ended DESC, rowid DESC LIMIT ?2)
    ORDER BY ended DESC, r DESC LIMIT ?2";

fn read_rating(
    conn: &Connection,
    user: UserId,
    category: Category,
) -> Result<(Rating, u32), StoreError> {
    Ok(conn
        .query_row(
            "SELECT rating, deviation, volatility, games FROM ratings
             WHERE user_id = ?1 AND category = ?2",
            params![user, category.as_str()],
            |r| {
                Ok((
                    Rating {
                        rating: r.get(0)?,
                        deviation: r.get(1)?,
                        volatility: r.get(2)?,
                    },
                    r.get(3)?,
                ))
            },
        )
        .optional()?
        .unwrap_or_default())
}

fn write_rating(
    conn: &Connection,
    user: UserId,
    category: Category,
    rating: Rating,
    games: u32,
) -> Result<(), StoreError> {
    conn.execute(
        "INSERT INTO ratings (user_id, category, rating, deviation, volatility, games)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (user_id, category) DO UPDATE SET
           rating = excluded.rating, deviation = excluded.deviation,
           volatility = excluded.volatility, games = excluded.games",
        params![
            user,
            category.as_str(),
            rating.rating,
            rating.deviation,
            rating.volatility,
            games
        ],
    )?;
    Ok(())
}

fn write_game(conn: &Connection, g: &GameRecord<'_>) -> Result<(), StoreError> {
    conn.execute(
        "INSERT OR REPLACE INTO games (id, white, black, white_user, black_user, rated,
           initial, increment, result, reason, moves, pgn, ended)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            g.id,
            g.white,
            g.black,
            g.white_user,
            g.black_user,
            g.rated,
            g.time.initial,
            g.time.increment,
            g.ending.result_str(),
            g.ending.termination().code(),
            g.moves,
            g.pgn,
            unix_now()
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn users_sessions_and_ratings() {
        let store = Store::open_in_memory().unwrap();
        let hash = hash_password("correct horse").unwrap();
        assert!(verify_password("correct horse", &hash));
        assert!(!verify_password("wrong", &hash));
        let id = store.create_user("Magnus", &hash).unwrap();
        assert!(matches!(
            store.create_user("magnus", &hash),
            Err(StoreError::NameTaken)
        ));
        let (found, name, _) = store.user_by_name("MAGNUS").unwrap().unwrap();
        assert_eq!((found, name.as_str()), (id, "Magnus"));

        store.create_session("tok", id).unwrap();
        assert_eq!(store.session_user("tok").unwrap().unwrap().0, id);
        store.delete_session("tok").unwrap();
        assert!(store.session_user("tok").unwrap().is_none());

        let (r, games) = store.rating(id, Category::Blitz).unwrap();
        assert_eq!((r, games), (Rating::default(), 0));
        let better = Rating {
            rating: 1600.0,
            ..r
        };
        store.set_rating(id, Category::Blitz, better, 1).unwrap();
        assert_eq!(store.rating(id, Category::Blitz).unwrap(), (better, 1));
    }

    fn record<'a>(id: &'a str, white: UserId, black: UserId) -> GameRecord<'a> {
        GameRecord {
            id,
            white: "w",
            black: "b",
            white_user: Some(white),
            black_user: Some(black),
            rated: true,
            time: TimeControl {
                initial: 180,
                increment: 2,
            },
            ending: Ending::resignation(sq_rules::Color::Black),
            moves: "e2e4",
            pgn: "1. e4 1-0",
        }
    }

    #[test]
    fn rated_saves_build_on_each_other() {
        let store = Store::open_in_memory().unwrap();
        let w = store.create_user("white", "x").unwrap();
        let b = store.create_user("black", "x").unwrap();
        let result = RatedResult {
            white: w,
            black: b,
            category: Category::Blitz,
            white_score: 1.0,
        };
        let first = store
            .save_finished(&record("g1", w, b), Some(&result))
            .unwrap()
            .unwrap();
        assert_eq!(first.white.0, Rating::default());
        assert!(first.white.1.rating > first.white.0.rating);
        assert!(first.black.1.rating < first.black.0.rating);
        // The second game starts from the first one's result.
        let second = store
            .save_finished(&record("g2", w, b), Some(&result))
            .unwrap()
            .unwrap();
        assert_eq!(second.white.0, first.white.1);
        assert_eq!(
            store.rating(w, Category::Blitz).unwrap(),
            (second.white.1, 2)
        );
        assert!(store.game_exists("g1").unwrap() && store.game_exists("g2").unwrap());
        // Casual games are saved without touching ratings.
        let casual = store.save_finished(&record("g3", w, b), None).unwrap();
        assert!(casual.is_none());
        assert_eq!(store.rating(b, Category::Blitz).unwrap().1, 2);
    }

    #[test]
    fn finished_games_read_back_with_reason_codes() {
        let store = Store::open_in_memory().unwrap();
        let w = store.create_user("white", "x").unwrap();
        let b = store.create_user("black", "x").unwrap();
        store.save_game(&record("new", w, b)).unwrap();
        // A row saved by an older server, in plain English.
        store
            .conn()
            .execute(
                "INSERT INTO games (id, white, black, white_user, black_user, rated, initial,
                   increment, result, reason, moves, pgn, ended)
                 VALUES ('old', 'w', 'b', ?1, ?2, 0, 60, 0, '1/2-1/2',
                   'threefold repetition', '', '', 0)",
                params![w, b],
            )
            .unwrap();
        let games = store.recent_games(w, 10).unwrap();
        let reason = |id: &str| {
            let g = games.iter().find(|g| g.id == id).unwrap();
            (g.result.clone(), g.reason.clone())
        };
        assert_eq!(reason("new"), ("1-0".into(), "resignation".into()));
        assert_eq!(
            reason("old"),
            ("1/2-1/2".into(), "threefold_repetition".into())
        );
        for (old, code) in [
            ("insufficient material", "insufficient_material"),
            ("fifty-move rule", "fifty_moves"),
            (
                "timeout vs insufficient material",
                "timeout_vs_insufficient_material",
            ),
            ("checkmate", "checkmate"),
            ("something else", "something else"),
        ] {
            assert_eq!(reason_code(old.into()), code);
        }
    }

    #[test]
    fn recent_games_are_the_newest_of_either_colour() {
        let store = Store::open_in_memory().unwrap();
        let me = store.create_user("me", "x").unwrap();
        let other = store.create_user("other", "x").unwrap();
        let ids: Vec<String> = (0..30).map(|i| format!("g{i:02}")).collect();
        for (i, id) in ids.iter().enumerate() {
            let (w, b) = match i % 3 {
                0 => (me, other),
                1 => (other, me),
                _ => (me, me),
            };
            store.save_game(&record(id, w, b)).unwrap();
            store
                .conn()
                .execute(
                    "UPDATE games SET ended = ?1 WHERE id = ?2",
                    params![1000 + i as i64, id],
                )
                .unwrap();
        }
        // Games of others only, newer than all of these.
        let third = store.create_user("third", "x").unwrap();
        store.save_game(&record("z", other, third)).unwrap();
        let listed: Vec<String> = store
            .recent_games(me, 10)
            .unwrap()
            .into_iter()
            .map(|g| g.id)
            .collect();
        let newest: Vec<String> = ids.iter().rev().take(10).cloned().collect();
        assert_eq!(listed, newest);
        assert_eq!(store.recent_games(other, 50).unwrap().len(), 21);
    }

    /// Saves `games` (id, white, black) in this order, all ending at
    /// `ended`.
    fn save_at(store: &Store, games: &[(&str, UserId, UserId)], ended: i64) {
        for &(id, w, b) in games {
            store.save_game(&record(id, w, b)).unwrap();
            store
                .conn()
                .execute(
                    "UPDATE games SET ended = ?1 WHERE id = ?2",
                    params![ended, id],
                )
                .unwrap();
        }
    }

    #[test]
    fn games_that_ended_together_are_listed_newest_saved_first() {
        let store = Store::open_in_memory().unwrap();
        let me = store.create_user("me", "x").unwrap();
        let other = store.create_user("other", "x").unwrap();
        save_at(&store, &[("old1", me, other), ("old2", other, me)], 999);
        // Six in one second: both colours, and one against oneself.
        save_at(
            &store,
            &[
                ("t1", me, other),
                ("t2", other, me),
                ("t3", me, me),
                ("t4", other, me),
                ("t5", me, other),
                ("t6", me, other),
            ],
            1000,
        );
        let listed = |limit: u32| -> Vec<String> {
            store
                .recent_games(me, limit)
                .unwrap()
                .into_iter()
                .map(|g| g.id)
                .collect()
        };
        assert_eq!(
            listed(10),
            ["t6", "t5", "t4", "t3", "t2", "t1", "old2", "old1"]
        );
        // A limit inside the tie keeps the newest saved, every time.
        assert_eq!(listed(3), ["t6", "t5", "t4"]);
        assert_eq!(listed(4), ["t6", "t5", "t4", "t3"]);
        // Saving a game again makes it the newest saved.
        save_at(&store, &[("t2", other, me)], 1000);
        assert_eq!(listed(2), ["t2", "t6"]);
        // The same as reading all of the user's games and sorting them.
        for limit in 1..=9 {
            let all: Vec<String> = store
                .conn()
                .prepare(
                    "SELECT id FROM games WHERE white_user = ?1 OR black_user = ?1
                     ORDER BY ended DESC, rowid DESC LIMIT ?2",
                )
                .unwrap()
                .query_map(params![me, limit], |r| r.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            assert_eq!(listed(limit), all, "limit {limit}");
        }
    }

    #[test]
    fn recent_games_reads_each_colour_from_its_index_without_sorting() {
        let store = Store::open_in_memory().unwrap();
        let conn = store.reader();
        let mut stmt = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {RECENT_GAMES}"))
            .unwrap();
        // (id, parent, detail)
        let rows: Vec<(i64, i64, String)> = stmt
            .query_map(params![1, 20], |r| Ok((r.get(0)?, r.get(1)?, r.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let plan: Vec<&str> = rows.iter().map(|r| r.2.as_str()).collect();
        let plan = plan.join("\n");
        assert!(
            plan.contains("INDEX games_by_white (white_user=?)"),
            "{plan}"
        );
        assert!(
            plan.contains("INDEX games_by_black (black_user=?)"),
            "{plan}"
        );
        assert!(!plan.contains("SCAN games"), "{plan}");
        // Each half comes from its index already in order: the only sorts
        // are of the rows (at most the limit) each half gives the merge.
        let halves: Vec<i64> = rows
            .iter()
            .filter(|r| r.2.starts_with("CO-ROUTINE"))
            .map(|r| r.0)
            .collect();
        assert_eq!(halves.len(), 2, "{plan}");
        for (_, parent, detail) in &rows {
            assert!(
                !(detail.contains("TEMP B-TREE") && halves.contains(parent)),
                "{plan}"
            );
        }
    }

    #[test]
    fn a_database_file_reads_what_was_written() {
        let path = std::env::temp_dir().join(format!(
            "sq-server-store-{}-{}.sqlite",
            std::process::id(),
            unix_now()
        ));
        {
            let store = Store::open(&path).unwrap();
            let id = store.create_user("Reader", "x").unwrap();
            store.create_session("tok", id).unwrap();
            // Read through the other connection.
            assert_eq!(store.session_user("tok").unwrap().unwrap().0, id);
            assert!(store.user_by_name("reader").unwrap().is_some());
        }
        let reopened = Store::open(&path).unwrap();
        assert!(reopened.user_by_name("Reader").unwrap().is_some());
        drop(reopened);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }
}
