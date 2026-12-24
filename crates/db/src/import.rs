//! PGN import. The reader tokenizes sequentially without allocating; move
//! validation and encoding run in parallel; inserts are batched in SQLite
//! transactions; position postings are flushed to index segments.

use std::borrow::Cow;
use std::collections::HashSet;
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rayon::prelude::*;
use sq_pgn::{Reader, Visitor, decode_text, parse_san_lenient};
use sq_rules::Position;

use crate::db::{Database, Interners};
use crate::encode::encode_move;
use crate::error::{Error, Result};
use crate::frames::{Frames, is_zstd};
use crate::index::{GamePostings, Posting};
use crate::marks::{LABELS_TAG, Marks, STARS_TAG, add_label, put_stars, read_labels, read_stars};
use crate::meta::{self, GameMeta, GameResult, flags};
use crate::names::normalize_name;

#[derive(Clone, Debug)]
pub struct ImportOptions {
    /// Skip games whose players, start and moves match a game already
    /// stored.
    pub skip_duplicates: bool,
    /// Skip games the user deleted, too: for a sync, which would
    /// otherwise bring them back.
    pub skip_deleted: bool,
    /// Games validated in parallel per batch.
    pub batch_size: usize,
}

impl Default for ImportOptions {
    fn default() -> ImportOptions {
        ImportOptions {
            skip_duplicates: true,
            skip_deleted: false,
            batch_size: 20_000,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct ImportStats {
    pub games: u64,
    pub duplicates: u64,
    /// Games stored with a truncated main line (illegal move or bad FEN).
    pub with_errors: u64,
    pub plies: u64,
    /// Size of the PGN being imported.
    pub bytes: u64,
    /// How much of it has been read so far; while a compressed file is
    /// being unpacked (`unpacking`), how much has been unpacked.
    pub bytes_done: u64,
    /// A compressed file is being unpacked; no game has been read yet.
    pub unpacking: bool,
    pub elapsed: Duration,
}

impl ImportStats {
    pub fn games_per_second(&self) -> f64 {
        let secs = self.elapsed.as_secs_f64();
        if secs > 0.0 {
            self.games as f64 / secs
        } else {
            0.0
        }
    }
}

/// Postings held in memory before a segment is written (~16 bytes each).
const SEGMENT_POSTINGS: usize = 24_000_000;

/// Zero-copy view of one game as found in the file.
#[derive(Default)]
struct RawGame<'a> {
    tags: Vec<(&'a [u8], Cow<'a, [u8]>)>,
    sans: Vec<&'a [u8]>,
    annotated: bool,
    stopped: bool,
    result: Option<&'a [u8]>,
    span: Range<usize>,
}

#[derive(Default)]
struct Collector<'a> {
    game: RawGame<'a>,
}

impl<'a> Visitor<'a> for Collector<'a> {
    type Output = RawGame<'a>;

    fn begin_game(&mut self) {
        self.game = RawGame::default();
    }
    fn tag(&mut self, name: &'a [u8], value: Cow<'a, [u8]>) {
        self.game.tags.push((name, value));
    }
    fn san(&mut self, san: &'a [u8]) {
        if !self.game.stopped {
            self.game.sans.push(san);
        }
    }
    fn null_move(&mut self) {
        // The compact encoding has no null moves; keep the line up to here.
        self.game.stopped = true;
        self.game.annotated = true;
    }
    fn nag(&mut self, _nag: u8) {
        self.game.annotated = true;
    }
    fn comment(&mut self, _text: &'a [u8]) {
        self.game.annotated = true;
    }
    fn begin_variation(&mut self) -> bool {
        self.game.annotated = true;
        false
    }
    fn result(&mut self, result: &'a [u8]) {
        self.game.result = Some(result);
    }
    fn end_game(&mut self) -> RawGame<'a> {
        std::mem::take(&mut self.game)
    }
}

/// A validated game ready to insert.
pub(crate) struct Prepared {
    pub white: String,
    pub black: String,
    pub event: String,
    pub site: String,
    pub date: u32,
    pub round: Option<String>,
    pub result: GameResult,
    pub white_elo: Option<u16>,
    pub black_elo: Option<u16>,
    pub eco: Option<String>,
    pub start_fen: Option<String>,
    pub moves: Vec<u8>,
    pub plies: u32,
    pub extra_tags: Option<String>,
    pub flags: u8,
    pub dedup_key: u64,
    /// (position hash, packed next move or 0) for the first plies.
    pub postings: Vec<(u64, u16)>,
    pub annotated_pgn: Option<String>,
    /// The tags and stars its text gives it.
    pub marks: Marks,
}

pub(crate) const INSERT_GAME: &str =
    "INSERT INTO games (id, white, black, event, site, date, round, result,
        white_elo, black_elo, eco, ply_count, start_fen, moves, extra_tags, flags, dedup_key)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)";
/// As `INSERT_GAME`, over the game that has the number already.
pub(crate) const REPLACE_GAME: &str =
    "UPDATE games SET white = ?2, black = ?3, event = ?4, site = ?5, date = ?6, round = ?7,
        result = ?8, white_elo = ?9, black_elo = ?10, eco = ?11, ply_count = ?12,
        start_fen = ?13, moves = ?14, extra_tags = ?15, flags = ?16, dedup_key = ?17
     WHERE id = ?1";
pub(crate) const INSERT_ANNOTATIONS: &str =
    "INSERT INTO annotations (game_id, pgn) VALUES (?1, ?2)";

impl Prepared {
    /// Stores the game under the number `gid`, with `INSERT_GAME` (or
    /// `REPLACE_GAME`) and `INSERT_ANNOTATIONS`.
    pub(crate) fn insert(
        &self,
        conn: &rusqlite::Connection,
        interners: &mut Interners,
        insert: &mut rusqlite::CachedStatement<'_>,
        annotate: &mut rusqlite::CachedStatement<'_>,
        gid: u32,
    ) -> Result<()> {
        let white = interners.players.id(conn, &self.white)?;
        let black = interners.players.id(conn, &self.black)?;
        let event = interners.events.id(conn, &self.event)?;
        let site = interners.sites.id(conn, &self.site)?;
        insert.execute(rusqlite::params![
            gid,
            white,
            black,
            event,
            site,
            self.date,
            self.round,
            self.result.code(),
            self.white_elo,
            self.black_elo,
            self.eco,
            self.plies,
            self.start_fen,
            self.moves,
            self.extra_tags,
            self.flags,
            self.dedup_key as i64,
        ])?;
        if let Some(text) = &self.annotated_pgn {
            annotate.execute(rusqlite::params![gid, text])?;
        }
        Ok(())
    }

    pub(crate) fn meta(&self) -> GameMeta {
        GameMeta {
            result: self.result,
            flags: self.flags,
            white_elo: self.white_elo.unwrap_or(0),
            black_elo: self.black_elo.unwrap_or(0),
            year: (self.date / 10_000) as u16,
            eco: meta::eco_code(self.eco.as_deref()),
        }
    }
}

/// The one game `text` holds, checked and ready to store; `None` if it
/// holds none, or more than one.
pub(crate) fn prepare_one(text: &str) -> Option<Prepared> {
    let data = text.as_bytes();
    let mut reader = Reader::new(data);
    let mut collector = Collector::default();
    let mut only = None;
    while let Some(mut g) = reader.read_game(&mut collector) {
        if g.tags.is_empty() && g.sans.is_empty() {
            continue;
        }
        if only.is_some() {
            return None;
        }
        g.span = reader.last_span();
        only = Some(prepare(&g, data));
    }
    only
}

/// Whether what was read is a game at all. A photo or a letter opened by
/// mistake is full of words, and in random bytes even a "[" with a name
/// after it, or an "e4", turns up now and then. A game has a tag that games
/// have, or else a legal move in what is text throughout.
fn is_game(raw: &RawGame<'_>, p: &Prepared, data: &[u8]) -> bool {
    const TAGS: [&[u8]; 9] = [
        b"Event", b"Site", b"Date", b"Round", b"White", b"Black", b"Result", b"FEN", b"Variant",
    ];
    raw.tags.iter().any(|(name, _)| TAGS.contains(name))
        || (p.plies > 0
            && !data[raw.span.clone()]
                .iter()
                .any(|&c| c < b' ' && !c.is_ascii_whitespace()))
}

/// Text from the file: UTF-8, or Latin-1/Windows-1252 as older files are.
fn lossy(b: &[u8]) -> Cow<'_, str> {
    decode_text(b)
}

/// One `Name<TAB>Value` line of `extra_tags`.
fn push_extra(extra: &mut String, name: &str, value: &str) {
    extra.push_str(name);
    extra.push('\t');
    extra.push_str(&value.replace(['\n', '\r', '\t'], " "));
    extra.push('\n');
}

/// Closes a `{` comment left open at the end of a game's text (a file cut
/// off part way), so the text stored for it cannot swallow the games
/// written after it when the database is exported.
fn close_open_comment(text: &mut String) {
    let mut in_brace = false;
    let mut in_line = false;
    for c in text.bytes() {
        match c {
            b'\n' | b'\r' => in_line = false,
            _ if in_line => {}
            b'{' if !in_brace => in_brace = true,
            b'}' if in_brace => in_brace = false,
            b';' if !in_brace => in_line = true,
            _ => {}
        }
    }
    if in_brace {
        text.push('}');
    }
}

/// "2023.05.17" -> 20230517, unknown parts as 0.
pub(crate) fn parse_date(s: &str) -> u32 {
    let mut parts = s.trim().split(['.', '-', '/']);
    let mut num = |max: u32| -> u32 {
        parts
            .next()
            .and_then(|p| p.parse::<u32>().ok())
            .filter(|&v| v <= max)
            .unwrap_or(0)
    };
    let y = num(9999);
    let m = num(12);
    let d = num(31);
    y * 10_000 + m * 100 + d
}

pub(crate) fn format_date(date: u32) -> String {
    let (y, m, d) = (date / 10_000, (date / 100) % 100, date % 100);
    let part = |v: u32, width: usize| {
        if v == 0 {
            "?".repeat(width)
        } else {
            format!("{v:0width$}")
        }
    };
    format!("{}.{}.{}", part(y, 4), part(m, 2), part(d, 2))
}

pub(crate) fn fnv1a(parts: &[&[u8]]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for &b in *part {
            h ^= b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        h ^= 0xff;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn prepare(raw: &RawGame<'_>, data: &[u8]) -> Prepared {
    let mut white = String::new();
    let mut black = String::new();
    let mut event = String::new();
    let mut site = String::new();
    let mut date = 0;
    let mut round = None;
    let mut result = raw.result.map(|r| GameResult::from_pgn(&lossy(r)));
    let mut white_elo = None;
    let mut black_elo = None;
    let mut eco = None;
    let mut fen = None;
    let mut chess960 = false;
    let mut extra = String::new();
    let mut marks = Marks::default();

    for (name, value) in &raw.tags {
        let v = lossy(value);
        match *name {
            b"White" => white = normalize_name(&v),
            b"Black" => black = normalize_name(&v),
            b"Event" => event = normalize_name(&v),
            b"Site" => site = normalize_name(&v),
            b"Date" => date = parse_date(&v),
            b"Round" => round = Some(v.trim().to_owned()).filter(|r| !r.is_empty() && r != "?"),
            // The tag wins unless it says nothing ("*", "?") and the
            // movetext has the result.
            b"Result" => {
                let tagged = GameResult::from_pgn(&v);
                if tagged != GameResult::Unknown || result.is_none() {
                    result = Some(tagged);
                }
            }
            b"WhiteElo" => white_elo = v.trim().parse().ok().filter(|&e: &u16| e > 0),
            b"BlackElo" => black_elo = v.trim().parse().ok().filter(|&e: &u16| e > 0),
            b"ECO" => eco = Some(v.trim().to_owned()).filter(|e| !e.is_empty() && e != "?"),
            b"FEN" => fen = Some(v.trim().to_owned()),
            b"SetUp" => {}
            b"Variant" => {
                let lower = v.to_ascii_lowercase();
                chess960 = lower.contains("960") || lower.contains("fischer");
                push_extra(&mut extra, "Variant", &v);
            }
            n if n == LABELS_TAG.as_bytes() => marks.labels = read_labels(&v),
            n if n == STARS_TAG.as_bytes() => marks.stars = read_stars(&v),
            _ => push_extra(&mut extra, &lossy(name), &v),
        }
    }
    for name in [&mut white, &mut black, &mut event, &mut site] {
        if name.is_empty() {
            name.push('?');
        }
    }

    let mut game_flags = 0u8;
    let mut moves = Vec::with_capacity(raw.sans.len());
    let mut plies: u32 = 0;
    let mut postings = GamePostings::new();
    // A FEN tag holding the standard start is not a set-up position: the
    // game is stored like any other, so it is found as a duplicate of the
    // same game without the tag and exports without SetUp/FEN.
    if !chess960
        && let Some(f) = &fen
        && Position::from_fen(f)
            .is_ok_and(|p| !p.is_chess960() && p.to_fen() == Position::STARTPOS_FEN)
    {
        fen = None;
    }
    let start = match &fen {
        Some(f) => {
            game_flags |= flags::CUSTOM_START;
            Position::from_fen(f).ok()
        }
        None => Some(Position::startpos()),
    };
    let start_fen = start
        .as_ref()
        .and_then(|p| fen.as_ref().map(|_| p.to_fen()));

    match start {
        None => game_flags |= flags::TRUNCATED,
        Some(mut pos) => {
            if chess960 || pos.is_chess960() {
                pos.set_chess960(true);
                game_flags |= flags::CHESS960;
            }
            for san in &raw.sans {
                let Ok(m) = parse_san_lenient(&pos, san) else {
                    game_flags |= flags::TRUNCATED;
                    break;
                };
                postings.add(&pos, m.raw());
                encode_move(&pos, m, &mut moves);
                plies += 1;
                pos.play(m);
            }
            postings.add(&pos, 0);
        }
    }
    if raw.stopped {
        game_flags |= flags::TRUNCATED;
    }

    if raw.annotated {
        game_flags |= flags::ANNOTATED;
    }
    // The original text is kept for annotated games, and for games whose
    // main line stopped early (an illegal move, a bad FEN): without it,
    // showing or exporting such a game would silently drop the rest.
    let annotated_pgn = (raw.annotated || game_flags & flags::TRUNCATED != 0).then(|| {
        let mut text = lossy(&data[raw.span.clone()]).trim().to_owned();
        close_open_comment(&mut text);
        text
    });
    let dedup_key = fnv1a(&[
        white.as_bytes(),
        black.as_bytes(),
        start_fen.as_deref().unwrap_or("").as_bytes(),
        &moves,
    ]);

    Prepared {
        white,
        black,
        event,
        site,
        date,
        round,
        result: result.unwrap_or_default(),
        white_elo,
        black_elo,
        eco,
        start_fen,
        moves,
        plies,
        extra_tags: Some(extra).filter(|e| !e.is_empty()),
        flags: game_flags,
        dedup_key,
        postings: postings.finish(),
        annotated_pgn,
        marks,
    }
}

impl Database {
    /// Imports every game in a PGN file. `progress` is called after each
    /// batch with the running totals.
    pub fn import_pgn_file(
        &mut self,
        path: &std::path::Path,
        options: &ImportOptions,
        progress: &mut dyn FnMut(&ImportStats),
    ) -> Result<ImportStats> {
        let mut file = std::fs::File::open(path)?;
        // A compressed file (the usual way large PGN collections are
        // shared) is unpacked next to the database first, then imported
        // like any other, so the import keeps reading it from disk.
        if let Some(format) = Packed::sniff(&mut file)? {
            let unpacked = UnpackedFile::new(self.dir(), format, file, progress)?;
            return self.import_pgn_file(unpacked.path(), options, progress);
        }
        // SAFETY: the file is only read; if another process truncates it
        // while we import, reading may fault, which is the accepted risk of
        // memory-mapping input files (the same trade-off every PGN tool
        // using mmap makes). Small files are read normally instead.
        let len = file.metadata()?.len();
        if len < 64 * 1024 * 1024 {
            let data = std::fs::read(path)?;
            self.import_pgn_bytes(&data, options, progress)
        } else {
            let map = unsafe { crate::map::Mmap::map(&file)? };
            self.import_pgn_bytes(&map, options, progress)
        }
    }

    pub fn import_pgn_bytes(
        &mut self,
        data: &[u8],
        options: &ImportOptions,
        progress: &mut dyn FnMut(&ImportStats),
    ) -> Result<ImportStats> {
        let started = Instant::now();
        let mut stats = ImportStats {
            bytes: data.len() as u64,
            ..ImportStats::default()
        };
        self.prepare_for_import()?;
        let mut reader = Reader::new(data);
        let mut collector = Collector::default();
        let mut postings: Vec<Posting> = Vec::new();
        // `postings` holds exactly the games after the last one indexed up
        // to this one, so it can be written as the next segment.
        let mut buffered_upto = self.indexed_upto;
        let batch_size = options.batch_size.max(1);

        loop {
            let mut batch = Vec::with_capacity(batch_size);
            while batch.len() < batch_size {
                match reader.read_game(&mut collector) {
                    Some(mut g) => {
                        if g.tags.is_empty() && g.sans.is_empty() {
                            continue;
                        }
                        g.span = reader.last_span();
                        batch.push(g);
                    }
                    None => break,
                }
            }
            if batch.is_empty() {
                break;
            }
            let prepared: Vec<Prepared> = batch
                .par_iter()
                .map(|g| (g, prepare(g, data)))
                .filter(|(g, p)| is_game(g, p, data))
                .map(|(_, p)| p)
                .collect();
            drop(batch);
            match self.insert_batch(prepared, options, &mut stats, &mut postings, buffered_upto) {
                Ok(upto) => buffered_upto = upto,
                Err(e) => {
                    // Earlier batches are committed: index them before
                    // giving up, so the index matches the games stored.
                    let _ = self.flush_postings(&mut postings, buffered_upto);
                    return Err(match e {
                        Error::Busy(_) => Error::Busy(interleaved_import(stats.games, options)),
                        e => e,
                    });
                }
            }
            if postings.len() >= SEGMENT_POSTINGS {
                self.flush_postings(&mut postings, buffered_upto)?;
                buffered_upto = self.indexed_upto;
            }
            stats.elapsed = started.elapsed();
            stats.bytes_done = reader.offset() as u64;
            progress(&stats);
        }
        self.flush_postings(&mut postings, buffered_upto)?;
        stats.elapsed = started.elapsed();
        Ok(stats)
    }

    /// Inserts one batch in one transaction, numbering its games from
    /// `after + 1`, and returns the last game's number. In-memory state
    /// (name ids, postings, game summaries, counts) changes only once the
    /// transaction has committed, so a failed batch can be retried.
    fn insert_batch(
        &mut self,
        batch: Vec<Prepared>,
        options: &ImportOptions,
        stats: &mut ImportStats,
        postings: &mut Vec<Posting>,
        after: u32,
    ) -> Result<u32> {
        let mut batch_stats = ImportStats::default();
        let mut new_postings = Vec::new();
        let result =
            self.insert_batch_tx(batch, options, &mut batch_stats, &mut new_postings, after);
        let interners = self.interners.as_mut().expect("prepared for import");
        for i in [
            &mut interners.players,
            &mut interners.events,
            &mut interners.sites,
        ] {
            if result.is_ok() {
                i.committed();
            } else {
                i.rolled_back();
            }
        }
        let upto = result?;
        postings.extend(new_postings);
        stats.games += batch_stats.games;
        stats.plies += batch_stats.plies;
        stats.duplicates += batch_stats.duplicates;
        stats.with_errors += batch_stats.with_errors;
        Ok(upto)
    }

    fn insert_batch_tx(
        &mut self,
        batch: Vec<Prepared>,
        options: &ImportOptions,
        stats: &mut ImportStats,
        postings: &mut Vec<Posting>,
        after: u32,
    ) -> Result<u32> {
        let mut new_meta = Vec::with_capacity(batch.len());
        // Keys of the games in this batch; earlier ones are found through
        // the index on `dedup_key`, so no set of every key is kept.
        let mut new_keys = HashSet::new();
        // Takes the write lock at once (waiting for another program's
        // batch to finish), so nothing read below can go stale before the
        // inserts, then checks that the games stored still end where this
        // import's last batch did: game ids follow on from there, and games
        // from two imports interleaved would leave a gap in each one's
        // buffered postings.
        let tx = self
            .conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let stored: u32 =
            tx.query_row("SELECT COALESCE(MAX(id), 0) FROM games", [], |r| r.get(0))?;
        if stored != after || self.meta.len() != after as usize {
            // Worded by the caller, which knows what this import stored.
            return Err(Error::Busy(String::new()));
        }
        {
            let mut insert = tx.prepare_cached(INSERT_GAME)?;
            let mut annotate = tx.prepare_cached(INSERT_ANNOTATIONS)?;
            let mut stored = tx.prepare_cached(
                "SELECT 1 FROM games WHERE dedup_key = ?1 AND flags & ?2 = 0 LIMIT 1",
            )?;
            // A deleted game can be added again, unless asked otherwise.
            let passed_over = if options.skip_deleted {
                0
            } else {
                flags::DELETED
            };
            let interners = self.interners.as_mut().expect("prepared for import");
            for p in batch {
                if options.skip_duplicates
                    && (new_keys.contains(&p.dedup_key)
                        || stored.exists([p.dedup_key as i64, i64::from(passed_over)])?)
                {
                    stats.duplicates += 1;
                    continue;
                }
                new_keys.insert(p.dedup_key);
                let gid = after + new_meta.len() as u32 + 1;
                p.insert(&tx, interners, &mut insert, &mut annotate, gid)?;
                for l in &p.marks.labels {
                    add_label(&tx, gid, l)?;
                }
                if p.marks.stars > 0 {
                    put_stars(&tx, gid, p.marks.stars)?;
                }
                for &(hash, next) in &p.postings {
                    postings.push(Posting { hash, gid, next });
                }
                stats.games += 1;
                stats.plies += p.plies as u64;
                if p.flags & flags::TRUNCATED != 0 {
                    stats.with_errors += 1;
                }
                new_meta.push(p.meta());
            }
        }
        tx.commit()?;
        let upto = after + new_meta.len() as u32;
        self.append_meta(new_meta)?;
        Ok(upto)
    }
}

/// What to tell someone whose import stopped because another program
/// added games meanwhile, having stored `stored` games itself.
fn interleaved_import(stored: u64, options: &ImportOptions) -> String {
    let again = if options.skip_duplicates {
        "import the file again to add the rest (the games already stored are skipped)"
    } else {
        "add the rest from a file without the games already stored (this import keeps duplicates, so importing the same file again would store them twice)"
    };
    if stored == 0 {
        "Another program is adding games to this database, so no games were imported. Try again when it has finished.".into()
    } else {
        format!(
            "Another program started adding games to this database, so this import stopped after storing {stored} games. When it has finished, {again}."
        )
    }
}

/// Compression formats a PGN file may come in, told apart by the first
/// bytes of the file, not by its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Packed {
    Zstd,
    Gzip,
}

impl Packed {
    /// Looks at the start of `file` and leaves it read from the beginning.
    fn sniff(file: &mut std::fs::File) -> std::io::Result<Option<Packed>> {
        let mut magic = [0u8; 4];
        let mut got = 0;
        while got < magic.len() {
            match file.read(&mut magic[got..])? {
                0 => break,
                n => got += n,
            }
        }
        file.seek(SeekFrom::Start(0))?;
        Ok(match &magic[..got] {
            start if is_zstd(start) => Some(Packed::Zstd),
            [0x1F, 0x8B, ..] => Some(Packed::Gzip),
            _ => None,
        })
    }

    fn name(self) -> &'static str {
        match self {
            Packed::Zstd => "zstd",
            Packed::Gzip => "gzip",
        }
    }
}

/// A compressed PGN file unpacked to a file in the database folder, which
/// is deleted when this goes away, whether the import worked or not.
struct UnpackedFile {
    path: PathBuf,
}

impl UnpackedFile {
    fn new(
        dir: &Path,
        format: Packed,
        packed: std::fs::File,
        progress: &mut dyn FnMut(&ImportStats),
    ) -> Result<UnpackedFile> {
        let path = dir.join(format!(".unpacking-{}.pgn.tmp", std::process::id()));
        // Created first, so that anything that goes wrong removes it.
        let out = std::fs::File::create(&path)?;
        let unpacked = UnpackedFile { path };
        unpacked.fill(format, packed, out, progress).map_err(|e| match e {
            Error::Io(e) => {
                let room = if e.kind() == std::io::ErrorKind::StorageFull {
                    format!(
                        " Unpacking needs room for the whole PGN (usually 4 to 8 times the size \
                         of the compressed file) in {}.",
                        dir.display()
                    )
                } else {
                    String::new()
                };
                Error::Invalid(format!(
                    "could not unpack the {} file: {e}.{room}",
                    format.name()
                ))
            }
            other => other,
        })?;
        Ok(unpacked)
    }

    fn fill(
        &self,
        format: Packed,
        packed: std::fs::File,
        out: std::fs::File,
        progress: &mut dyn FnMut(&ImportStats),
    ) -> Result<()> {
        let started = Instant::now();
        let mut out = BufWriter::with_capacity(
            1 << 20,
            Reporting {
                inner: out,
                written: 0,
                reported: 0,
                started,
                progress,
            },
        );
        let input = BufReader::with_capacity(1 << 20, packed);
        match format {
            Packed::Gzip => {
                // `MultiGzDecoder`: gzip files made by joining several are
                // read to the end, not just the first part.
                let mut decoder = flate2::bufread::MultiGzDecoder::new(input);
                std::io::copy(&mut decoder, &mut out)?;
            }
            Packed::Zstd => {
                std::io::copy(&mut Frames::new(input), &mut out)?;
            }
        }
        out.flush()?;
        Ok(())
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for UnpackedFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// A file being written whose progress is reported every so often.
struct Reporting<'a, W> {
    inner: W,
    written: u64,
    reported: u64,
    started: Instant,
    progress: &'a mut dyn FnMut(&ImportStats),
}

impl<W: Write> Write for Reporting<'_, W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.written += n as u64;
        if self.written - self.reported >= UNPACK_REPORT_BYTES {
            self.reported = self.written;
            (self.progress)(&ImportStats {
                bytes_done: self.written,
                unpacking: true,
                elapsed: self.started.elapsed(),
                ..ImportStats::default()
            });
        }
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// How much is unpacked between reports of progress.
const UNPACK_REPORT_BYTES: u64 = 32 << 20;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(parse_date("2023.05.17"), 20230517);
        assert_eq!(parse_date("2023.??.??"), 20230000);
        assert_eq!(parse_date("????.??.??"), 0);
        assert_eq!(format_date(20230517), "2023.05.17");
        assert_eq!(format_date(20230000), "2023.??.??");
        assert_eq!(format_date(0), "????.??.??");
    }
}
