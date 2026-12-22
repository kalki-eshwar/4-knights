//! A set of puzzles kept on the device, made from the free collection of
//! lichess.org (a CSV file of millions of puzzles, under CC0). It is a
//! SQLite file of its own, apart from any game database, and is only ever
//! made whole: a new set is built next to the old one and takes its place.
//!
//! The collection is in the order of the puzzles' ids, which are random, so
//! its beginning is as good a sample as any and the rest need not be read.

use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, params};
use sq_rules::Position;

use crate::error::{Error, Result};
use crate::frames::{Frames, is_zstd};

/// Lichess's names for what a puzzle is about. A puzzle keeps them as bits,
/// by their place here: add new ones at the end only.
const THEMES: [&str; 53] = [
    "advancedPawn",
    "anastasiaMate",
    "arabianMate",
    "attackingF2F7",
    "attraction",
    "backRankMate",
    "bishopEndgame",
    "bodenMate",
    "capturingDefender",
    "castling",
    "clearance",
    "defensiveMove",
    "deflection",
    "discoveredAttack",
    "doubleBishopMate",
    "doubleCheck",
    "dovetailMate",
    "enPassant",
    "endgame",
    "exposedKing",
    "fork",
    "hangingPiece",
    "hookMate",
    "interference",
    "intermezzo",
    "killBoxMate",
    "kingsideAttack",
    "knightEndgame",
    "master",
    "mate",
    "mateIn1",
    "mateIn2",
    "mateIn3",
    "mateIn4",
    "mateIn5",
    "middlegame",
    "opening",
    "pawnEndgame",
    "pin",
    "promotion",
    "queenEndgame",
    "queenRookEndgame",
    "queensideAttack",
    "quietMove",
    "rookEndgame",
    "sacrifice",
    "skewer",
    "smotheredMate",
    "trappedPiece",
    "underPromotion",
    "vukovicMate",
    "xRayAttack",
    "zugzwang",
];

/// Puzzles whose rating is less sure than this are left out.
const MAX_DEVIATION: i32 = 110;
/// Players vote on puzzles, from -100 to 100; the disliked ones are left out.
const MIN_POPULARITY: i32 = 50;
/// No line of the collection is nearly as long.
const MAX_LINE: u64 = 16 * 1024;
/// How far from the rating asked for to look, one step after the other.
const REACH: [i32; 6] = [25, 75, 150, 300, 600, 4000];

/// A puzzle of the set.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredPuzzle {
    pub id: String,
    /// The position with the solver to move.
    pub fen: String,
    /// The move that led to it, in UCI.
    pub last: String,
    /// The solver's moves and the replies, in UCI.
    pub solution: Vec<String>,
    pub rating: i32,
    pub themes: Vec<&'static str>,
}

/// Where the columns that are used stand in a line.
struct Columns {
    id: usize,
    fen: usize,
    moves: usize,
    rating: usize,
    deviation: usize,
    popularity: usize,
    themes: usize,
}

impl Columns {
    fn new(header: &str) -> Option<Columns> {
        let names: Vec<&str> = header.trim_start_matches('\u{feff}').split(',').collect();
        let at = |name| names.iter().position(|n| n.trim() == name);
        Some(Columns {
            id: at("PuzzleId")?,
            fen: at("FEN")?,
            moves: at("Moves")?,
            rating: at("Rating")?,
            deviation: at("RatingDeviation")?,
            popularity: at("Popularity")?,
            themes: at("Themes")?,
        })
    }
}

fn bit(theme: &str) -> Option<i64> {
    THEMES.iter().position(|t| *t == theme).map(|i| 1 << i)
}

struct Row<'a> {
    id: &'a str,
    fen: String,
    moves: &'a str,
    rating: i32,
    themes: i64,
}

/// A line of the collection, if its puzzle is a sound one worth keeping.
/// The position given is the one before the opponent's move that sets it.
fn read_row<'a>(line: &'a str, c: &Columns) -> Option<Row<'a>> {
    let fields: Vec<&str> = line.split(',').collect();
    let field = |i: usize| fields.get(i).copied();
    let number = |i: usize| field(i)?.parse::<i32>().ok();
    if number(c.deviation)? > MAX_DEVIATION || number(c.popularity)? < MIN_POPULARITY {
        return None;
    }
    let id = field(c.id)?;
    if id.is_empty() || id.len() > 12 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    let moves = field(c.moves)?;
    let mut pos = Position::from_fen(field(c.fen)?).ok()?;
    let mut fen = None;
    let mut count = 0;
    for uci in moves.split(' ') {
        pos.play(pos.parse_uci(uci).ok()?);
        fen.get_or_insert_with(|| pos.to_fen());
        count += 1;
    }
    Some(Row {
        id,
        // One move sets the puzzle; at least one more solves it.
        fen: fen.filter(|_| count >= 2)?,
        moves,
        rating: number(c.rating)?,
        themes: field(c.themes)?
            .split(' ')
            .filter_map(bit)
            .fold(0, |all, b| all | b),
    })
}

/// Where a new set is made before it takes the place of the one at `path`.
fn part(path: &Path) -> PathBuf {
    path.with_extension("part")
}

/// Makes a new set of up to `most` puzzles, from the start of the collection
/// (as it is published, packed, or unpacked), and answers how many there
/// are. The one at `path` stays as it is: see [`replace_puzzles`]. `step` is
/// told how many there are so far, and ends it all by answering false; the
/// answer is then `None`.
pub fn build_puzzles(
    path: &Path,
    collection: impl Read,
    most: u64,
    step: &mut dyn FnMut(u64) -> bool,
) -> Result<Option<u64>> {
    let part = part(path);
    remove(&part)?;
    let made = fill(&part, collection, most, step);
    if !matches!(made, Ok(Some(_))) {
        let _ = remove(&part);
    }
    made
}

/// Puts the set made by [`build_puzzles`] in the place of the one at `path`.
/// Nothing may be reading that one.
pub fn replace_puzzles(path: &Path) -> Result<()> {
    Ok(std::fs::rename(part(path), path)?)
}

/// Deletes the set, if there is one.
pub fn remove_puzzles(path: &Path) -> Result<()> {
    remove(path)
}

fn remove(path: &Path) -> Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// The lines of the collection, packed or not.
struct Lines<'a> {
    from: Box<dyn BufRead + 'a>,
    columns: Columns,
    line: Vec<u8>,
}

impl<'a> Lines<'a> {
    fn new(collection: impl Read + 'a) -> Result<Lines<'a>> {
        let mut collection = BufReader::with_capacity(1 << 18, collection);
        let mut start = Vec::with_capacity(4);
        (&mut collection).take(4).read_to_end(&mut start)?;
        let zstd = is_zstd(&start);
        let whole = Cursor::new(start).chain(collection);
        let mut from: Box<dyn BufRead + 'a> = if zstd {
            Box::new(BufReader::with_capacity(1 << 18, Frames::new(whole)))
        } else {
            Box::new(whole)
        };
        let mut line = Vec::new();
        read_line(&mut from, &mut line)?;
        let columns = std::str::from_utf8(&line)
            .ok()
            .and_then(|l| Columns::new(l.trim_end()))
            .ok_or_else(|| Error::Invalid(NOT_IT.into()))?;
        Ok(Lines {
            from,
            columns,
            line,
        })
    }

    /// Goes to the next line; false at the end.
    fn advance(&mut self) -> Result<bool> {
        read_line(&mut self.from, &mut self.line)
    }

    /// The line as it is, and its puzzle, if that is worth keeping.
    fn puzzle(&self) -> Option<(&str, Row<'_>)> {
        let line = std::str::from_utf8(&self.line).ok()?.trim_end();
        Some((line, read_row(line, &self.columns)?))
    }
}

fn read_line(from: &mut dyn BufRead, line: &mut Vec<u8>) -> Result<bool> {
    line.clear();
    let n = from.take(MAX_LINE).read_until(b'\n', line)?;
    if n as u64 == MAX_LINE {
        return Err(Error::Invalid(NOT_IT.into()));
    }
    Ok(n > 0)
}

/// Writes ready-made sets of the collection: to each of `sets` the first
/// puzzles worth keeping, as many as it says, with only the columns that
/// [`build_puzzles`] reads. Answers how many each got.
pub fn pack_puzzles(
    collection: impl Read,
    sets: &mut [(u64, Box<dyn Write + '_>)],
) -> Result<Vec<u64>> {
    let mut lines = Lines::new(collection)?;
    for (_, out) in &mut *sets {
        writeln!(
            out,
            "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,Themes"
        )?;
    }
    let mut got = vec![0u64; sets.len()];
    while sets.iter().zip(&got).any(|((most, _), n)| n < most) && lines.advance()? {
        let Some((line, _)) = lines.puzzle() else {
            continue;
        };
        let f: Vec<&str> = line.split(',').collect();
        let c = &lines.columns;
        let short = [
            c.id,
            c.fen,
            c.moves,
            c.rating,
            c.deviation,
            c.popularity,
            c.themes,
        ]
        .map(|i| f[i])
        .join(",");
        for ((most, out), n) in sets.iter_mut().zip(&mut got) {
            if *n < *most {
                writeln!(out, "{short}")?;
                *n += 1;
            }
        }
    }
    for (_, out) in sets {
        out.flush()?;
    }
    Ok(got)
}

fn fill(
    part: &Path,
    collection: impl Read,
    most: u64,
    step: &mut dyn FnMut(u64) -> bool,
) -> Result<Option<u64>> {
    let mut lines = Lines::new(collection)?;
    if let Some(dir) = part.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut db = Connection::open(part)?;
    // Nothing is lost if this breaks off: the file is then thrown away.
    db.execute_batch(
        "PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA user_version = 1;
         CREATE TABLE puzzles (id TEXT NOT NULL, fen TEXT NOT NULL, moves TEXT NOT NULL,
                               rating INTEGER NOT NULL, themes INTEGER NOT NULL);",
    )?;
    let mut kept = 0u64;
    let mut read = 0u64;
    let tx = db.transaction()?;
    {
        let mut insert = tx.prepare("INSERT INTO puzzles VALUES (?1, ?2, ?3, ?4, ?5)")?;
        while kept < most && lines.advance()? {
            read += 1;
            if read % 500 == 1 && !step(kept) {
                return Ok(None);
            }
            let Some((_, r)) = lines.puzzle() else {
                continue;
            };
            insert.execute(params![r.id, r.fen, r.moves, r.rating, r.themes])?;
            kept += 1;
        }
    }
    if kept == 0 {
        return Err(Error::Invalid("the file has no puzzles in it".into()));
    }
    // With the themes in it, looking for a puzzle reads nothing but this.
    tx.execute_batch("CREATE INDEX by_rating ON puzzles (rating, themes);")?;
    tx.commit()?;
    db.close().map_err(|(_, e)| e)?;
    // On the disk before it replaces the old one.
    std::fs::File::options()
        .write(true)
        .open(part)?
        .sync_all()?;
    Ok(step(kept).then_some(kept))
}

const NOT_IT: &str = "this is not the puzzle file of lichess.org";

/// Opens the set, or answers `None` when there is none.
fn open(path: &Path) -> Result<Option<Connection>> {
    if !path.is_file() {
        return Ok(None);
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    Ok(Some(db))
}

/// How many puzzles there are.
pub fn count_puzzles(path: &Path) -> Result<u64> {
    let Some(db) = open(path)? else { return Ok(0) };
    let n: i64 = db.query_row("SELECT count(*) FROM puzzles", [], |r| r.get(0))?;
    Ok(n.unsigned_abs())
}

/// Up to `limit` puzzles drawn at random from those rated about `rating`,
/// of one theme or of any, but none of `skip`.
pub fn find_puzzles(
    path: &Path,
    theme: Option<&str>,
    rating: i32,
    skip: &[String],
    limit: usize,
) -> Result<Vec<StoredPuzzle>> {
    let mask = match theme {
        None => 0,
        Some(t) => bit(t).ok_or_else(|| Error::Invalid(format!("there is no theme '{t}'")))?,
    };
    let Some(db) = open(path)? else {
        return Ok(Vec::new());
    };
    let mut near = db.prepare(
        "SELECT rowid FROM puzzles
         WHERE rating BETWEEN ?1 AND ?2 AND (?3 = 0 OR themes & ?3)
         ORDER BY random() LIMIT ?4",
    )?;
    let mut get =
        db.prepare("SELECT id, fen, moves, rating, themes FROM puzzles WHERE rowid = ?1")?;
    // So many that some are left when every one of `skip` is among them.
    let draw = i64::try_from(limit + skip.len()).unwrap_or(i64::MAX);
    let mut found: Vec<StoredPuzzle> = Vec::new();
    for reach in REACH {
        let rows = near
            .query_map(params![rating - reach, rating + reach, mask, draw], |r| {
                r.get(0)
            })?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        for row in rows {
            if found.len() == limit {
                return Ok(found);
            }
            let p = get.query_row([row], |r| {
                let moves: String = r.get(2)?;
                let mut moves = moves.split(' ').map(str::to_owned);
                let themes: i64 = r.get(4)?;
                Ok(StoredPuzzle {
                    id: r.get(0)?,
                    fen: r.get(1)?,
                    last: moves.next().unwrap_or_default(),
                    solution: moves.collect(),
                    rating: r.get(3)?,
                    themes: (0..THEMES.len())
                        .filter(|i| themes & (1 << i) != 0)
                        .map(|i| THEMES[i])
                        .collect(),
                })
            })?;
            if !skip.contains(&p.id) && !found.iter().any(|f| f.id == p.id) {
                found.push(p);
            }
        }
        if found.len() == limit {
            break;
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frames::tests::packed;

    const HEADER: &str = "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags,DailyDate\n";
    /// The form of the collection, as lichess.org documents it.
    const FIRST: &str = "00sHx,q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17,e8d7 a2e6 d7d8 f7f8,1760,80,83,72,mate mateIn2 middlegame short,https://lichess.org/yyznGmXs/black#34,Italian_Game Italian_Game_Classical_Variation,\n";

    fn row(id: &str, rating: i32, deviation: i32, popularity: i32, themes: &str) -> String {
        format!(
            "{id},rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2,d8h4,{rating},{deviation},{popularity},9,{themes},,,\n"
        )
        // The one move is the setting; make a whole puzzle of it.
        .replace(
            "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2,d8h4",
            "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2,g2g4 d8h4",
        )
    }

    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Folder {
            let dir =
                std::env::temp_dir().join(format!("sq-puzzles-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            Folder(dir)
        }
        fn file(&self) -> PathBuf {
            self.0.join("puzzles.sqlite")
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn build(path: &Path, bytes: &[u8], most: u64) -> Result<Option<u64>> {
        let n = build_puzzles(path, bytes, most, &mut |_| true)?;
        replace_puzzles(path)?;
        Ok(n)
    }

    #[test]
    fn a_puzzle_starts_after_the_opponents_move() {
        let f = Folder::new("first");
        assert_eq!(count_puzzles(&f.file()).unwrap(), 0);
        let text = format!("{HEADER}{FIRST}");
        // Packed in two parts, cut in the middle of a line.
        let (a, b) = text.as_bytes().split_at(200);
        assert_eq!(build(&f.file(), &packed(&[a, b]), 10).unwrap(), Some(1));
        let p = &find_puzzles(&f.file(), Some("mateIn2"), 1800, &[], 5).unwrap()[0];
        assert_eq!(
            p.fen,
            "q5nr/1ppknQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 w - - 1 18"
        );
        assert_eq!((p.last.as_str(), p.rating), ("e8d7", 1760));
        assert_eq!(p.solution, ["a2e6", "d7d8", "f7f8"]);
        assert_eq!(p.themes, ["mate", "mateIn2", "middlegame"]);
        assert!(
            find_puzzles(&f.file(), Some("fork"), 1800, &[], 5)
                .unwrap()
                .is_empty()
        );
        assert!(find_puzzles(&f.file(), Some("nonsense"), 1800, &[], 5).is_err());
    }

    #[test]
    fn doubtful_and_broken_puzzles_are_left_out() {
        let f = Folder::new("doubtful");
        let text = [
            HEADER,
            &row("unsure", 1500, 300, 90, "fork"),
            &row("disliked", 1500, 80, -20, "fork"),
            &row("good", 1500, 80, 90, "fork somethingNew"),
            &row("illegal", 1500, 80, 90, "fork").replace("d8h4", "d8h5"),
            &row("unsolved", 1500, 80, 90, "fork").replace(" d8h4", ""),
            &row("b/d", 1500, 80, 90, "fork"),
            "short,line\n",
            "\n",
        ]
        .concat();
        assert_eq!(build(&f.file(), text.as_bytes(), 10).unwrap(), Some(1));
        let all = find_puzzles(&f.file(), None, 1500, &[], 9).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(
            (all[0].id.as_str(), &all[0].themes[..]),
            ("good", &["fork"][..])
        );
    }

    #[test]
    fn the_nearest_unseen_puzzles_come_first() {
        let f = Folder::new("near");
        let mut text = HEADER.to_owned();
        for i in 0..300 {
            text += &row(
                &format!("p{i}"),
                600 + i * 8,
                80,
                90,
                if i % 3 == 0 { "pin" } else { "fork" },
            );
        }
        assert_eq!(build(&f.file(), text.as_bytes(), 1000).unwrap(), Some(300));
        let near = find_puzzles(&f.file(), Some("pin"), 1500, &[], 4).unwrap();
        assert_eq!(near.len(), 4);
        assert!(
            near.iter()
                .all(|p| (p.rating - 1500).abs() <= 75 && p.themes == ["pin"])
        );
        // Seen ones are not given again, and it looks further for others.
        let mut seen = Vec::new();
        for _ in 0..100 {
            let p = find_puzzles(&f.file(), Some("pin"), 1500, &seen, 1)
                .unwrap()
                .remove(0);
            assert!(!seen.contains(&p.id));
            seen.push(p.id);
        }
        assert!(
            find_puzzles(&f.file(), Some("pin"), 1500, &seen, 1)
                .unwrap()
                .is_empty()
        );
        // Only as many as asked for are taken from the collection.
        assert_eq!(build(&f.file(), text.as_bytes(), 50).unwrap(), Some(50));
        assert_eq!(count_puzzles(&f.file()).unwrap(), 50);
        remove_puzzles(&f.file()).unwrap();
        remove_puzzles(&f.file()).unwrap();
        assert_eq!(count_puzzles(&f.file()).unwrap(), 0);
    }

    #[test]
    fn a_set_that_cannot_be_made_leaves_the_old_one() {
        let f = Folder::new("old");
        build(&f.file(), format!("{HEADER}{FIRST}").as_bytes(), 10).unwrap();
        let more = format!("{HEADER}{}", row("a", 1500, 80, 90, "fork").repeat(5000));
        let file = packed(&[more.as_bytes()]);
        let stopped = build_puzzles(&f.file(), &file[..], 9000, &mut |n| n < 1000).unwrap();
        assert_eq!(stopped, None);
        for bad in [
            &file[..file.len() / 2],
            b"<html>",
            b"",
            HEADER.as_bytes(),
            &[b'x'; 40_000],
        ] {
            assert!(build_puzzles(&f.file(), bad, 9000, &mut |_| true).is_err());
        }
        assert!(!part(&f.file()).exists());
        assert_eq!(count_puzzles(&f.file()).unwrap(), 1);
    }

    #[test]
    fn ready_made_sets_give_the_same_puzzles() {
        let f = Folder::new("packs");
        let mut text = format!("{HEADER}{FIRST}{}", row("unsure", 1500, 300, 90, "fork"));
        for i in 0..9 {
            text += &row(&format!("p{i}"), 1500, 80, 90, "fork");
        }
        let (mut few, mut all) = (Vec::new(), Vec::new());
        let got = pack_puzzles(
            text.as_bytes(),
            &mut [(3, Box::new(&mut few)), (u64::MAX, Box::new(&mut all))],
        );
        assert_eq!(got.unwrap(), [3, 10]);
        assert!(!String::from_utf8_lossy(&all).contains("lichess.org"));
        assert_eq!(build(&f.file(), &few, 100).unwrap(), Some(3));
        assert_eq!(build(&f.file(), &packed(&[&all]), 100).unwrap(), Some(10));
        let p = &find_puzzles(&f.file(), Some("mateIn2"), 1800, &[], 5).unwrap()[0];
        assert_eq!(
            (p.id.as_str(), p.rating, &p.solution[..]),
            (
                "00sHx",
                1760,
                &["a2e6", "d7d8", "f7f8"].map(String::from)[..]
            )
        );
    }

    #[test]
    fn every_theme_has_a_bit_of_its_own() {
        let all: i64 = THEMES.iter().map(|t| bit(t).unwrap()).sum();
        assert_eq!(all.count_ones() as usize, THEMES.len());
        assert!(all > 0);
    }
}
