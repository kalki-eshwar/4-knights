//! Opening a database, keeping its caches in step, reading games, and the
//! parallel full-scan used by searches the index cannot answer.

use std::fs::{File, OpenOptions, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rayon::prelude::*;
use rusqlite::types::Value;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params_from_iter};
use sq_pgn::Game;
use sq_rules::{Move, Position};

use crate::encode::decode_moves_checked;
use crate::error::{Error, Result};
use crate::import::format_date;
use crate::index::{Posting, Segment, game_postings};
use crate::meta::{self, GameMeta, GameResult, flags};
use crate::names::Interner;
use crate::schema::{FORMAT_VERSION, SCHEMA};

/// Games per page when rebuilding the index from stored games.
const REINDEX_PAGE: u32 = 50_000;
/// Rows per chunk handed to the parallel scan.
const SCAN_CHUNK: usize = 8_192;
const SEGMENT_POSTINGS: usize = 24_000_000;
/// Small index segments are merged once this many of them end the index
/// (see [`Database::merge_tail`]).
const MERGE_RUN: usize = 4;
/// An older segment joins the segments being merged when it covers at
/// most this many times as many games as they do together.
const MERGE_FACTOR: u64 = 2;

/// How long opening or catching up waits for another program that holds
/// the lock (rebuilding the index, say) before answering that the database
/// is busy. Imports and rebuilds wait as long as it takes.
pub(crate) const LOCK_WAIT: Duration = Duration::from_secs(10);

/// Held while `meta2.bin` or the index segments are read from disk or
/// changed, so programs sharing a database (the app and `sq`, say) take
/// turns: none sees another's change half done, and no two write segments
/// for the same games or under the same name. Searches read segments
/// already loaded and need no lock: segments are never changed once
/// written, only deleted, and a deleted file stays readable while mapped.
/// Released when dropped. Where the file system cannot lock files (some
/// network drives) it holds nothing, and the database is safe to use from
/// one program at a time only, as before there was a lock.
pub(crate) struct DiskLock(#[allow(dead_code)] Option<File>);

pub(crate) struct Interners {
    pub players: Interner,
    pub events: Interner,
    pub sites: Interner,
}

pub struct Database {
    dir: PathBuf,
    pub(crate) conn: Connection,
    pub(crate) meta: Vec<GameMeta>,
    pub(crate) segments: Vec<Segment>,
    pub(crate) indexed_upto: u32,
    pub(crate) interners: Option<Interners>,
    /// How many of `meta`'s games are deleted.
    pub(crate) deleted: u64,
    /// The count of changes to stored games (`edits` in the `info` table)
    /// that `meta` includes: another program's change raises it.
    pub(crate) edits: i64,
    /// The fingerprints of its games, once they were asked for.
    pub(crate) prints: std::sync::Mutex<crate::sync::Prints>,
}

/// One stored game with its main line decoded.
#[derive(Clone, Debug)]
pub struct GameRecord {
    pub id: u32,
    pub white: String,
    pub black: String,
    pub event: String,
    pub site: String,
    /// yyyymmdd with unknown parts as 0.
    pub date: u32,
    pub round: Option<String>,
    pub result: GameResult,
    pub white_elo: Option<u16>,
    pub black_elo: Option<u16>,
    pub eco: Option<String>,
    pub start: Position,
    pub custom_start: bool,
    pub moves: Vec<Move>,
    pub extra_tags: Vec<(String, String)>,
    /// The main line stopped early when imported.
    pub truncated: bool,
    /// Original PGN text, kept for games with comments or variations and
    /// for games whose main line stopped early (see `truncated`).
    pub annotated_pgn: Option<String>,
}

impl GameRecord {
    pub fn date_string(&self) -> String {
        format_date(self.date)
    }

    /// The game as an editable tree (main line only; see `annotated_pgn`).
    pub fn to_game(&self) -> Game {
        let mut game = Game::new(self.start.clone());
        game.set_tag("Event", self.event.clone());
        game.set_tag("Site", self.site.clone());
        game.set_tag("Date", self.date_string());
        game.set_tag("Round", self.round.clone().unwrap_or_else(|| "?".into()));
        game.set_tag("White", self.white.clone());
        game.set_tag("Black", self.black.clone());
        game.set_tag("Result", self.result.as_pgn());
        if let Some(e) = self.white_elo {
            game.set_tag("WhiteElo", e.to_string());
        }
        if let Some(e) = self.black_elo {
            game.set_tag("BlackElo", e.to_string());
        }
        if let Some(eco) = &self.eco {
            game.set_tag("ECO", eco.clone());
        }
        if self.custom_start {
            game.set_tag("SetUp", "1");
            game.set_tag("FEN", self.start.to_fen());
        }
        for (name, value) in &self.extra_tags {
            game.set_tag(name, value.clone());
        }
        let mut node = Game::ROOT;
        for &m in &self.moves {
            node = game.add_move(node, m);
        }
        game
    }

    /// PGN text: the original annotated text when kept, otherwise generated.
    pub fn to_pgn(&self) -> String {
        match &self.annotated_pgn {
            Some(text) => format!("{text}\n"),
            None => self.to_game().to_pgn(),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Stats {
    pub games: u64,
    pub players: u64,
    pub events: u64,
    pub annotated: u64,
    pub truncated: u64,
    pub chess960: u64,
    pub white_wins: u64,
    pub draws: u64,
    pub black_wins: u64,
    pub unknown_results: u64,
    pub first_year: Option<u16>,
    pub last_year: Option<u16>,
    pub index_segments: usize,
    pub index_keys: u64,
    pub index_bytes: u64,
    pub sqlite_bytes: u64,
}

impl Database {
    /// Opens an existing database, failing with [`Error::NotFound`] rather
    /// than creating one when `dir` holds no database (a mistyped path).
    pub fn open_existing(dir: impl AsRef<Path>) -> Result<Database> {
        let dir = dir.as_ref();
        if !dir.join("games.sqlite").is_file() {
            return Err(Error::NotFound(format!(
                "no database in {} (it has no games.sqlite)",
                dir.display()
            )));
        }
        Database::open(dir)
    }

    /// Opens the database in `dir`, creating it if needed, and repairs the
    /// caches (summary records, position index) if they lag behind.
    pub fn open(dir: impl AsRef<Path>) -> Result<Database> {
        let dir = dir.as_ref().to_owned();
        std::fs::create_dir_all(dir.join("positions"))?;
        let conn = Connection::open(dir.join("games.sqlite"))?;
        // Another program (the command-line tool, say) may be writing;
        // wait for it rather than failing at once.
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "cache_size", -65536)?;
        conn.execute_batch(SCHEMA)?;
        let version: Option<String> = conn
            .query_row("SELECT value FROM info WHERE key = 'format'", [], |r| {
                r.get(0)
            })
            .optional()?;
        match version {
            None => {
                conn.execute(
                    "INSERT INTO info (key, value) VALUES ('format', ?1), ('move_encoding', 'pseudo-legal-index-v1'), ('position_index', 'bucketed-v2')",
                    [FORMAT_VERSION],
                )?;
            }
            Some(v) if v == FORMAT_VERSION => {}
            Some(v) => {
                return Err(Error::Corrupt(format!(
                    "database format {v} is not supported by this version (expects {FORMAT_VERSION})"
                )));
            }
        }

        let mut db = Database {
            dir,
            conn,
            meta: Vec::new(),
            segments: Vec::new(),
            indexed_upto: 0,
            interners: None,
            deleted: 0,
            edits: 0,
            prints: Default::default(),
        };
        let lock = db.lock_disk(Some(LOCK_WAIT))?;
        db.sync(&lock)?;
        Ok(db)
    }

    /// Takes the lock on this database's caches (see [`DiskLock`]), waiting
    /// at most `wait` for another program to let it go (or for as long as
    /// it takes, given `None`).
    pub(crate) fn lock_disk(&self, wait: Option<Duration>) -> Result<DiskLock> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.dir.join("positions").join("lock"))?;
        let unsupported = |e: &std::io::Error| e.kind() == std::io::ErrorKind::Unsupported;
        let Some(wait) = wait else {
            return match file.lock() {
                Ok(()) => Ok(DiskLock(Some(file))),
                Err(e) if unsupported(&e) => Ok(DiskLock(None)),
                Err(e) => Err(e.into()),
            };
        };
        let deadline = Instant::now() + wait;
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(DiskLock(Some(file))),
                Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(TryLockError::WouldBlock) => {
                    return Err(Error::Busy(
                        "Another program is updating this database (importing games or rebuilding its index). Try again when it has finished.".into(),
                    ));
                }
                Err(TryLockError::Error(e)) if unsupported(&e) => return Ok(DiskLock(None)),
                Err(TryLockError::Error(e)) => return Err(e.into()),
            }
        }
    }

    /// Takes `meta2.bin` and the index as they are on disk, repaired where
    /// they lag behind the stored games, then indexes any games no segment
    /// covers. If loading fails the database keeps what it had; if indexing
    /// fails it leaves out the games not indexed (a later refresh indexes
    /// them), so it never counts games its index cannot find.
    pub(crate) fn sync(&mut self, lock: &DiskLock) -> Result<()> {
        let edits = self.stored_edits()?;
        let meta = self.current_meta(lock)?;
        let (segments, indexed_upto) = self.load_segments(lock, meta.len() as u32)?;
        self.meta = meta;
        self.edits = edits;
        self.count_deleted();
        self.segments = segments;
        self.indexed_upto = indexed_upto;
        if !self.index_unchanged() {
            self.write_manifest(lock)?;
        }
        self.remove_unlisted(lock)?;
        if let Err(e) = self.index_missing(lock) {
            self.forget_unindexed();
            return Err(e);
        }
        Ok(())
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub(crate) fn meta_path(&self) -> PathBuf {
        self.dir.join(meta::FILE_NAME)
    }

    fn sqlite_path(&self) -> PathBuf {
        self.dir.join("games.sqlite")
    }

    /// How many games there are, not counting deleted ones.
    pub fn game_count(&self) -> u64 {
        self.meta.len() as u64 - self.deleted
    }

    /// The highest number a game has. Games are numbered from 1; the
    /// numbers of deleted games are not used again.
    pub fn last_game_id(&self) -> u32 {
        self.meta.len() as u32
    }

    pub(crate) fn count_deleted(&mut self) {
        self.deleted = self.meta.iter().filter(|m| m.is_deleted()).count() as u64;
    }

    pub(crate) fn forget_unindexed(&mut self) {
        self.meta.truncate(self.indexed_upto as usize);
        self.count_deleted();
    }

    pub(crate) fn is_deleted(&self, id: u32) -> bool {
        self.deleted > 0
            && (id as usize)
                .checked_sub(1)
                .and_then(|i| self.meta.get(i))
                .is_some_and(GameMeta::is_deleted)
    }

    /// `where_sql` (a condition on `games`) for the games not deleted.
    pub(crate) fn live(&self, where_sql: &str) -> String {
        if self.deleted == 0 {
            where_sql.to_owned()
        } else {
            format!("({where_sql}) AND flags & {} = 0", flags::DELETED)
        }
    }

    /// A number that changes with every change to stored games.
    pub fn revision(&self) -> (u64, i64) {
        (self.meta.len() as u64, self.edits)
    }

    pub(crate) fn stored_edits(&self) -> Result<i64> {
        Ok(self
            .conn
            .prepare_cached("SELECT CAST(value AS INTEGER) FROM info WHERE key = 'edits'")?
            .query_row([], |r| r.get(0))
            .optional()?
            .unwrap_or(0))
    }

    /// There while stored games are being changed. Found under the lock, it
    /// was left by a crash part way, when `meta2.bin` may lack the change.
    pub(crate) fn changing_path(&self) -> PathBuf {
        self.dir.join("meta2.changing")
    }

    pub(crate) fn max_game_id(&self) -> Result<u32> {
        Ok(self
            .conn
            .query_row("SELECT COALESCE(MAX(id), 0) FROM games", [], |r| {
                r.get::<_, u32>(0)
            })?)
    }

    /// `meta2.bin` as it is on disk, or rebuilt from the stored games (and
    /// written again) if it does not hold exactly one record for each.
    /// Every write of the file happens under the lock and leaves it a true
    /// record of the first games stored, so its size is all there is to
    /// check, unless a change to it was cut short (`changing_path`).
    fn current_meta(&self, _lock: &DiskLock) -> Result<Vec<GameMeta>> {
        let max_id = self.max_game_id()? as usize;
        let changing = self.changing_path();
        if !changing.exists()
            && meta::byte_len(&self.meta_path())? == (max_id * meta::RECORD_LEN) as u64
        {
            return Ok(meta::load(&self.meta_path())?);
        }
        let mut records = vec![GameMeta::default(); max_id];
        // Another program may store more games meanwhile: only those
        // counted above fit.
        let mut stmt = self.conn.prepare(
            "SELECT id, result, flags, COALESCE(white_elo, 0), COALESCE(black_elo, 0), date, eco FROM games WHERE id <= ?1",
        )?;
        let rows = stmt.query_map([max_id as u32], |r| {
            Ok((
                r.get::<_, u32>(0)?,
                GameMeta {
                    result: GameResult::from_code(r.get(1)?),
                    flags: r.get(2)?,
                    white_elo: r.get(3)?,
                    black_elo: r.get(4)?,
                    year: (r.get::<_, u32>(5)? / 10_000) as u16,
                    eco: meta::eco_code(r.get_ref(6)?.as_str_or_null()?),
                },
            ))
        })?;
        for row in rows {
            let (id, m) = row?;
            records[id as usize - 1] = m;
        }
        drop(stmt);
        meta::write_all(&self.meta_path(), &records)?;
        // The records of earlier versions, now replaced by these.
        remove_file(&self.dir.join(meta::OLD_FILE_NAME));
        remove_file(&changing);
        Ok(records)
    }

    /// Adds the records of games just stored, which are numbered from
    /// `self.meta.len() + 1`.
    pub(crate) fn append_meta(&mut self, records: Vec<GameMeta>) -> Result<()> {
        let lock = self.lock_disk(None)?;
        let path = self.meta_path();
        if meta::byte_len(&path)? == (self.meta.len() * meta::RECORD_LEN) as u64 {
            meta::append(&path, &records)?;
            self.meta.extend(records);
        } else {
            // Another program wrote the file since (it caught up with
            // these games, say), or a write was cut short: take it as it is
            // now, or rebuild it from the games, which include these.
            self.meta = self.current_meta(&lock)?;
            self.count_deleted();
        }
        Ok(())
    }

    /// The index segment files, oldest first, and the number for the next
    /// one. Numbers only go up: one held by a leftover file (a `.tmp` from
    /// a crash, or a file that could not be deleted) is not used again.
    fn segment_files(&self) -> Result<(Vec<PathBuf>, u32)> {
        let mut files = Vec::new();
        let mut next = 1u32;
        for entry in std::fs::read_dir(self.dir.join("positions"))? {
            let path = entry?.path();
            let Some(number) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| s.parse::<u32>().ok())
            else {
                continue;
            };
            match path.extension().and_then(|e| e.to_str()) {
                Some("idx") => files.push((number, path)),
                Some("tmp") => {}
                _ => continue,
            }
            next = next.max(number.saturating_add(1));
        }
        // By number, not name: past 999999 the names grow a digit.
        files.sort();
        Ok((files.into_iter().map(|(_, p)| p).collect(), next))
    }

    fn manifest_path(&self) -> PathBuf {
        self.dir.join("positions").join("current")
    }

    /// The numbers of the current segments, in the order of the games they
    /// cover, from `positions/current`; `None` if there is no such list (a
    /// database from before there was one) or it cannot be read.
    fn read_manifest(&self) -> Option<Vec<u32>> {
        let text = std::fs::read_to_string(self.manifest_path()).ok()?;
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| l.trim().parse().ok())
            .collect()
    }

    /// Lists this database's segments as the current ones. Written to a
    /// temporary file and renamed into place, so the list is always whole;
    /// a segment file not on it is left from a change that never finished
    /// or a delete that failed (on Windows a file another program has
    /// mapped cannot be deleted), and is never loaded.
    fn write_manifest(&self, _lock: &DiskLock) -> Result<()> {
        let mut text = String::new();
        for seg in &self.segments {
            text.push_str(&format!("{:06}\n", segment_number(&seg.path).unwrap_or(0)));
        }
        let path = self.manifest_path();
        let tmp = path.with_extension("tmp");
        {
            let mut f = File::create(&tmp)?;
            f.write_all(text.as_bytes())?;
            f.sync_all()?;
        }
        std::fs::rename(&tmp, &path)?;
        Ok(())
    }

    /// Whether the current segments on disk are the ones this database has
    /// loaded.
    fn index_unchanged(&self) -> bool {
        let ours: Vec<u32> = self
            .segments
            .iter()
            .filter_map(|s| segment_number(&s.path))
            .collect();
        self.read_manifest().is_some_and(|listed| listed == ours)
    }

    /// Deletes the segment files that are not current, where it can.
    fn remove_unlisted(&self, _lock: &DiskLock) -> Result<()> {
        let (files, _) = self.segment_files()?;
        for path in files {
            if !self.segments.iter().any(|s| s.path == path) {
                remove_file(&path);
            }
        }
        Ok(())
    }

    /// The current segments that join up from the first game, and the last
    /// game they cover. Deletes nothing but leftover temporary files: what
    /// is not loaded is removed once the new list of segments is written
    /// (see `sync`).
    fn load_segments(&self, _lock: &DiskLock, total: u32) -> Result<(Vec<Segment>, u32)> {
        for entry in std::fs::read_dir(self.dir.join("positions"))? {
            let path = entry?.path();
            if path.extension().is_some_and(|e| e == "tmp") {
                // Under the lock nobody is writing one: left by a crash.
                remove_file(&path);
            }
        }
        let candidates: Vec<PathBuf> = match self.read_manifest() {
            Some(numbers) => numbers.into_iter().map(|n| self.segment_path(n)).collect(),
            // No list yet: every segment file, sorted by number.
            None => self.segment_files()?.0,
        };
        let mut found = Vec::new();
        for path in candidates {
            let seg = match Segment::open(&path) {
                Ok(seg) => seg,
                // The index can always be built again from the games: a
                // damaged or missing segment is left out, and its games
                // indexed anew.
                Err(Error::Corrupt(_)) => continue,
                Err(Error::Io(e))
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                    ) =>
                {
                    continue;
                }
                Err(e) => return Err(e),
            };
            if seg.max_gid > total || seg.min_gid == 0 || seg.min_gid > seg.max_gid {
                // Written for games that never got committed, or damaged.
                continue;
            }
            found.push(seg);
        }
        // Keep the segments that join up from the first game, without gaps
        // or overlaps; `index_missing` indexes the games of any others
        // again (taking the highest segment's end as the indexed range
        // would leave the games in a gap out of the index for good). With
        // a list of current segments there are none to drop unless a file
        // is damaged. Without one (a database from before the list), ties
        // go to the older segment, so after a crash part way through a
        // merge the segments merged are kept rather than the merged one.
        found.sort_by_key(|s| (s.min_gid, segment_number(&s.path).unwrap_or(u32::MAX)));
        let mut segments = Vec::new();
        let mut upto = 0;
        for seg in found {
            if seg.min_gid == upto + 1 {
                upto = seg.max_gid;
                segments.push(seg);
            }
        }
        Ok((segments, upto))
    }

    /// Writes an import's buffered postings, which cover the games after
    /// the last one indexed up to `upto`, as a segment, then indexes any
    /// games past those that another program stored. If another program
    /// changed the index since this one last looked, the index is taken as
    /// it is now and whatever it lacks is indexed from the stored games
    /// instead, so two programs never index the same games twice.
    pub(crate) fn flush_postings(&mut self, postings: &mut Vec<Posting>, upto: u32) -> Result<()> {
        let lock = self.lock_disk(None)?;
        if !self.index_unchanged() {
            *postings = Vec::new();
            return self.sync(&lock);
        }
        self.write_segment(&lock, postings, upto)?;
        if let Err(e) = self.index_missing(&lock) {
            // As in `sync`: never count games the index cannot find.
            self.forget_unindexed();
            return Err(e);
        }
        Ok(())
    }

    /// Writes `postings` as the segment for the games after the last one
    /// indexed up to `upto`, then merges small segments if enough have
    /// piled up.
    fn write_segment(
        &mut self,
        lock: &DiskLock,
        postings: &mut Vec<Posting>,
        upto: u32,
    ) -> Result<()> {
        if upto <= self.indexed_upto {
            *postings = Vec::new();
            return Ok(());
        }
        let (_, number) = self.segment_files()?;
        let path = self.segment_path(number);
        Segment::write(&path, postings, self.indexed_upto + 1, upto)?;
        // An import's buffer can be large: let it go before a merge builds
        // its own.
        *postings = Vec::new();
        let seg = match Segment::open(&path) {
            Ok(seg) => seg,
            Err(e) => {
                remove_file(&path);
                return Err(e);
            }
        };
        self.segments.push(seg);
        if let Err(e) = self.write_manifest(lock) {
            if let Some(seg) = self.segments.pop() {
                drop(seg);
            }
            remove_file(&path);
            return Err(e);
        }
        self.indexed_upto = upto;
        // The segment just written is complete and the index whole: a
        // merge that fails (a full disk, say) leaves it as it is.
        let _ = self.merge_tail(lock);
        Ok(())
    }

    fn segment_path(&self, number: u32) -> PathBuf {
        self.dir.join("positions").join(format!("{number:06}.idx"))
    }

    /// Index segments covering the fewest games, if enough of them end the
    /// index to be worth merging: where that run starts. Going back from
    /// the newest segment, an older one joins while it covers at most
    /// `MERGE_FACTOR` times as many games as those after it together, so
    /// small imports end up in a few segments of growing size (about
    /// `MERGE_RUN` per doubling of the games they hold) rather than one
    /// segment each, and a big import's segments are left alone.
    fn merge_start(&self) -> Option<usize> {
        let mut games_in_run = 0u64;
        // A merged segment holds at most as many postings as an import or
        // a rebuild writes to one, so a merge never needs more memory.
        let mut postings_in_run = 0usize;
        let mut start = self.segments.len();
        while start > 0 {
            let seg = &self.segments[start - 1];
            let games = u64::from(seg.max_gid - seg.min_gid) + 1;
            let postings = seg.n_postings as usize;
            if (games_in_run > 0 && games > MERGE_FACTOR * games_in_run)
                || postings_in_run + postings > SEGMENT_POSTINGS
            {
                break;
            }
            games_in_run += games;
            postings_in_run += postings;
            start -= 1;
        }
        (self.segments.len() - start >= MERGE_RUN).then_some(start)
    }

    /// Merges the newest index segments into one when enough small ones
    /// have piled up (each import, even of one game, writes a segment, and
    /// every lookup checks every segment). The merged segment is built from
    /// the stored games, as `rebuild_index` does, and becomes current (in
    /// `positions/current`) before the segments it replaces are deleted;
    /// until then they are the current ones, so a crash at any point leaves
    /// a whole index.
    fn merge_tail(&mut self, lock: &DiskLock) -> Result<()> {
        let Some(start) = self.merge_start() else {
            return Ok(());
        };
        let from = self.segments[start].min_gid;
        let to = self.indexed_upto;
        // The postings the merged segments hold: sized once rather than
        // doubled on the way (which could take it past the limit).
        let held: usize = self.segments[start..]
            .iter()
            .map(|s| s.n_postings as usize)
            .sum();
        let mut postings = Vec::with_capacity(held.min(SEGMENT_POSTINGS));
        let mut page_from = from;
        while page_from <= to {
            let page_to = page_from.saturating_add(REINDEX_PAGE - 1).min(to);
            postings.extend(self.postings_of(page_from, page_to)?);
            page_from = page_to + 1;
        }
        let (_, number) = self.segment_files()?;
        let path = self.segment_path(number);
        Segment::write(&path, &mut postings, from, to)?;
        drop(postings);
        let merged = match Segment::open(&path) {
            Ok(seg) => seg,
            Err(e) => {
                remove_file(&path);
                return Err(e);
            }
        };
        let replaced: Vec<Segment> = self.segments.drain(start..).collect();
        self.segments.push(merged);
        if let Err(e) = self.write_manifest(lock) {
            if let Some(seg) = self.segments.pop() {
                drop(seg);
            }
            remove_file(&path);
            self.segments.extend(replaced);
            return Err(e);
        }
        for seg in replaced {
            let path = seg.path.clone();
            drop(seg);
            // One that cannot be deleted is no longer current, and harmless.
            remove_file(&path);
        }
        Ok(())
    }

    /// Index postings of the stored games `from..=to`.
    fn postings_of(&self, from: u32, to: u32) -> Result<Vec<Posting>> {
        let rows = self.load_moves(from, to)?;
        Ok(rows
            .par_iter()
            .flat_map_iter(|(id, fen, moves, game_flags)| {
                let list = start_position(fen.as_deref(), *game_flags)
                    .map(|start| game_postings(&start, moves))
                    .unwrap_or_default();
                list.into_iter().map(move |(hash, next)| Posting {
                    hash,
                    gid: *id,
                    next,
                })
            })
            .collect())
    }

    /// Indexes stored games that no segment covers yet (after a crash, an
    /// interrupted import, or games another program has stored but not yet
    /// indexed).
    pub(crate) fn index_missing(&mut self, lock: &DiskLock) -> Result<()> {
        let total = self.meta.len() as u32;
        let mut postings = Vec::new();
        let mut from = self.indexed_upto + 1;
        while from <= total {
            let to = (from + REINDEX_PAGE - 1).min(total);
            postings.extend(self.postings_of(from, to)?);
            if postings.len() >= SEGMENT_POSTINGS || to == total {
                self.write_segment(lock, &mut postings, to)?;
            }
            from = to + 1;
        }
        Ok(())
    }

    #[allow(clippy::type_complexity)]
    fn load_moves(&self, from: u32, to: u32) -> Result<Vec<(u32, Option<String>, Vec<u8>, u8)>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, start_fen, moves, flags FROM games WHERE id BETWEEN ?1 AND ?2 ORDER BY id",
        )?;
        let rows = stmt.query_map([from, to], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Builds the position index again from stored games. The new index
    /// is complete before the old one is deleted, so a failure (or a crash)
    /// part way leaves a whole index behind.
    pub fn rebuild_index(&mut self) -> Result<()> {
        let lock = self.lock_disk(None)?;
        // Up to date with every game stored and every segment current, so
        // all of them are replaced, whoever wrote them.
        self.sync(&lock)?;
        let old = std::mem::take(&mut self.segments);
        let old_upto = std::mem::replace(&mut self.indexed_upto, 0);
        // Each new segment becomes current as it is written: a crash part
        // way leaves the new ones written so far current, and the rest of
        // the games are indexed at the next open.
        if let Err(e) = self.index_missing(&lock) {
            // Put the old index back and drop what was half built.
            let built = std::mem::replace(&mut self.segments, old);
            self.indexed_upto = old_upto;
            let restored = self.write_manifest(&lock);
            for seg in built {
                let path = seg.path.clone();
                drop(seg);
                if restored.is_ok() {
                    remove_file(&path);
                }
            }
            return Err(e);
        }
        drop(old);
        // Old files that cannot be deleted are no longer current, and
        // harmless.
        self.remove_unlisted(&lock)
    }

    /// Catches up with changes another process (the command-line tool, say)
    /// made since this database was opened: games it added, index segments
    /// it wrote, merged or rebuilt. Returns whether anything had changed.
    /// On failure the database keeps what it had.
    pub fn refresh(&mut self) -> Result<bool> {
        if self.up_to_date()? {
            return Ok(false);
        }
        let lock = self.lock_disk(Some(LOCK_WAIT))?;
        self.sync(&lock)?;
        Ok(true)
    }

    /// Whether nothing on disk is newer than what this database has loaded.
    pub(crate) fn up_to_date(&self) -> Result<bool> {
        Ok(self.max_game_id()? as usize == self.meta.len()
            && self.stored_edits()? == self.edits
            && self.indexed_upto as usize == self.meta.len()
            && self.index_unchanged())
    }

    /// Catches up with other writers before an import. Names and duplicate
    /// keys are looked up in SQLite as games are inserted (through its
    /// indexes, with a bounded cache of names), so nothing that grows with
    /// the database is loaded or kept in memory for importing.
    pub(crate) fn prepare_for_import(&mut self) -> Result<()> {
        self.refresh()?;
        self.prepare_names();
        Ok(())
    }

    pub(crate) fn prepare_names(&mut self) {
        if self.interners.is_none() {
            self.interners = Some(Interners {
                players: Interner::new("players"),
                events: Interner::new("events"),
                sites: Interner::new("sites"),
            });
        }
    }

    pub fn game(&self, id: u32) -> Result<GameRecord> {
        // Cached: exports read every game through here.
        let row = self
            .conn
            .prepare_cached(
                "SELECT pw.name, pb.name, e.name, s.name, g.date, g.round, g.result,
                        g.white_elo, g.black_elo, g.eco, g.start_fen, g.moves, g.extra_tags,
                        g.flags, a.pgn
                 FROM games g
                 JOIN players pw ON pw.id = g.white
                 JOIN players pb ON pb.id = g.black
                 JOIN events e ON e.id = g.event
                 JOIN sites s ON s.id = g.site
                 LEFT JOIN annotations a ON a.game_id = g.id
                 WHERE g.id = ?1 AND g.flags & ?2 = 0",
            )?
            .query_row([id, u32::from(flags::DELETED)], |r| {
                Ok((
                    (
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ),
                    (
                        r.get::<_, u32>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, u8>(6)?,
                        r.get::<_, Option<u16>>(7)?,
                        r.get::<_, Option<u16>>(8)?,
                        r.get::<_, Option<String>>(9)?,
                    ),
                    (
                        r.get::<_, Option<String>>(10)?,
                        r.get::<_, Vec<u8>>(11)?,
                        r.get::<_, Option<String>>(12)?,
                        r.get::<_, u8>(13)?,
                        r.get::<_, Option<String>>(14)?,
                    ),
                ))
            })
            .optional()?
            .ok_or_else(|| Error::NotFound(format!("game {id}")))?;
        let ((white, black, event, site), (date, round, result, white_elo, black_elo, eco), rest) =
            row;
        let (start_fen, bytes, extra, game_flags, annotated_pgn) = rest;
        let start = start_position(start_fen.as_deref(), game_flags)
            .ok_or_else(|| Error::Corrupt(format!("game {id} has an invalid start position")))?;
        let mut moves = Vec::with_capacity(bytes.len());
        decode_moves_checked(&start, &bytes, |_, m| {
            moves.push(m);
            true
        })
        .ok_or_else(|| Error::Corrupt(format!("game {id} has invalid move data")))?;
        let extra_tags = extra
            .unwrap_or_default()
            .lines()
            .filter_map(|l| l.split_once('\t'))
            .map(|(n, v)| (n.to_owned(), v.to_owned()))
            .collect();
        Ok(GameRecord {
            id,
            white,
            black,
            event,
            site,
            date,
            round,
            result: GameResult::from_code(result),
            white_elo,
            black_elo,
            eco,
            start,
            custom_start: game_flags & flags::CUSTOM_START != 0,
            moves,
            extra_tags,
            truncated: game_flags & flags::TRUNCATED != 0,
            annotated_pgn,
        })
    }

    pub fn stats(&self) -> Result<Stats> {
        let mut s = Stats {
            games: self.game_count(),
            ..Stats::default()
        };
        for m in self.meta.iter().filter(|m| !m.is_deleted()) {
            match m.result {
                GameResult::WhiteWins => s.white_wins += 1,
                GameResult::BlackWins => s.black_wins += 1,
                GameResult::Draw => s.draws += 1,
                GameResult::Unknown => s.unknown_results += 1,
            }
            if m.flags & flags::ANNOTATED != 0 {
                s.annotated += 1;
            }
            if m.flags & flags::TRUNCATED != 0 {
                s.truncated += 1;
            }
            if m.flags & flags::CHESS960 != 0 {
                s.chess960 += 1;
            }
            if m.year > 0 {
                s.first_year = Some(s.first_year.map_or(m.year, |y| y.min(m.year)));
                s.last_year = Some(s.last_year.map_or(m.year, |y| y.max(m.year)));
            }
        }
        s.players = self
            .conn
            .query_row("SELECT COUNT(*) FROM players", [], |r| r.get(0))?;
        s.events = self
            .conn
            .query_row("SELECT COUNT(*) FROM events", [], |r| r.get(0))?;
        s.index_segments = self.segments.len();
        s.index_keys = self.segments.iter().map(|seg| seg.n_keys() as u64).sum();
        s.index_bytes = self
            .segments
            .iter()
            .map(|seg| seg.size_bytes() as u64)
            .sum();
        s.sqlite_bytes = std::fs::metadata(self.sqlite_path())
            .map(|m| m.len())
            .unwrap_or(0);
        Ok(s)
    }

    /// Ids of games matching an SQL filter on the `games` table.
    pub(crate) fn sql_ids(&self, where_sql: &str, params: &[Value]) -> Result<Vec<u32>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT id FROM games WHERE {} ORDER BY id",
            self.live(where_sql)
        ))?;
        let rows = stmt.query_map(params_from_iter(params.iter()), |r| r.get::<_, u32>(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Runs `per_game` over every game matching the filter. Results come
    /// back in id order.
    pub(crate) fn scan_games<T: Send>(
        &self,
        where_sql: &str,
        params: Vec<Value>,
        per_game: impl Fn(u32, &Position, &[u8]) -> Option<T> + Sync,
    ) -> Result<Vec<T>> {
        let sql = format!(
            "SELECT id, start_fen, moves, flags FROM games WHERE {} ORDER BY id",
            self.live(where_sql)
        );
        // A web page has no threads to start.
        if cfg!(target_family = "wasm") {
            self.scan_in_turn(&sql, &params, per_game)
        } else {
            self.scan_in_parallel(&sql, &params, per_game)
        }
    }

    /// [`Self::scan_games`] with a separate connection that streams rows
    /// while the games are looked at on every core.
    fn scan_in_parallel<T: Send>(
        &self,
        sql: &str,
        params: &[Value],
        per_game: impl Fn(u32, &Position, &[u8]) -> Option<T> + Sync,
    ) -> Result<Vec<T>> {
        let path = self.sqlite_path();
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<ScanRow>>(4);
        std::thread::scope(|scope| {
            let producer = scope.spawn(move || -> Result<()> {
                let conn = Connection::open_with_flags(
                    path,
                    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
                )?;
                scan_rows(&conn, sql, params, |chunk| Ok(tx.send(chunk).is_ok()))
            });
            let mut found = Vec::new();
            for chunk in rx {
                let mut part: Vec<T> = chunk
                    .par_iter()
                    .filter_map(|row| look_at(row, &per_game))
                    .collect();
                found.append(&mut part);
            }
            producer.join().expect("scan reader thread panicked")?;
            Ok(found)
        })
    }

    /// [`Self::scan_games`] without any threads.
    fn scan_in_turn<T>(
        &self,
        sql: &str,
        params: &[Value],
        per_game: impl Fn(u32, &Position, &[u8]) -> Option<T>,
    ) -> Result<Vec<T>> {
        let mut found = Vec::new();
        scan_rows(&self.conn, sql, params, |chunk| {
            found.extend(chunk.iter().filter_map(|row| look_at(row, &per_game)));
            Ok(true)
        })?;
        Ok(found)
    }
}

/// A game as a scan reads it: id, start position, moves, flags.
type ScanRow = (u32, Option<String>, Vec<u8>, u8);

/// Reads the rows in chunks, for as long as `take` wants more.
fn scan_rows(
    conn: &Connection,
    sql: &str,
    params: &[Value],
    mut take: impl FnMut(Vec<ScanRow>) -> Result<bool>,
) -> Result<()> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query(params_from_iter(params.iter()))?;
    let mut chunk = Vec::with_capacity(SCAN_CHUNK);
    while let Some(row) = rows.next()? {
        chunk.push((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?));
        if chunk.len() == SCAN_CHUNK
            && !take(std::mem::replace(
                &mut chunk,
                Vec::with_capacity(SCAN_CHUNK),
            ))?
        {
            return Ok(());
        }
    }
    if !chunk.is_empty() {
        take(chunk)?;
    }
    Ok(())
}

fn look_at<T>(
    (id, fen, moves, game_flags): &ScanRow,
    per_game: impl Fn(u32, &Position, &[u8]) -> Option<T>,
) -> Option<T> {
    let start = start_position(fen.as_deref(), *game_flags)?;
    per_game(*id, &start, moves)
}

pub(crate) fn start_position(fen: Option<&str>, game_flags: u8) -> Option<Position> {
    let mut pos = match fen {
        Some(f) => Position::from_fen(f).ok()?,
        None => Position::startpos(),
    };
    if game_flags & flags::CHESS960 != 0 {
        pos.set_chess960(true);
    }
    Some(pos)
}

/// Deletes a cache file. One that cannot be deleted (already gone, or kept
/// open by another program on Windows) is harmless: it is not loaded, its
/// number is not used again, and the next open tries again.
pub(crate) fn remove_file(path: &Path) {
    let _ = std::fs::remove_file(path);
}

/// The number in a segment file's name (`000042.idx` is 42).
fn segment_number(path: &Path) -> Option<u32> {
    path.file_stem()?.to_str()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A web page has no threads: the scan it uses finds the same games, in
    /// the same order, as the one of the app.
    #[test]
    fn a_scan_without_threads_finds_the_same() {
        let dir = std::env::temp_dir().join(format!("sq-db-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut db = Database::open(&dir).unwrap();
        // More than one chunk, one of them with a position of its own.
        let mut pgn = String::from(
            "[White \"S\"]\n[SetUp \"1\"]\n[FEN \"4k3/8/8/8/8/8/4P3/4K3 w - - 0 1\"]\n\n1. e4 *\n\n",
        );
        for i in 0..SCAN_CHUNK + 5 {
            pgn.push_str(&format!(
                "[White \"P{i}\"]\n\n1. {} *\n\n",
                ["e4", "d4", "c4"][i % 3]
            ));
        }
        db.import_pgn_bytes(
            pgn.as_bytes(),
            &crate::ImportOptions::default(),
            &mut |_| {},
        )
        .unwrap();
        let sql = "SELECT id, start_fen, moves, flags FROM games WHERE id > ? ORDER BY id";
        let look = |id: u32, start: &Position, moves: &[u8]| {
            (!id.is_multiple_of(7)).then(|| (id, start.to_fen(), moves.to_vec()))
        };
        for after in [0, 1, 100_000] {
            let params = [Value::Integer(after)];
            let parallel = db.scan_in_parallel(sql, &params, look).unwrap();
            assert_eq!(db.scan_in_turn(sql, &params, look).unwrap(), parallel);
            assert_eq!(parallel.is_empty(), after == 100_000);
        }
        drop(db);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
