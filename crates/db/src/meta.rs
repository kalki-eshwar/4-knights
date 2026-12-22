//! Per-game summary records kept in memory (10 bytes each) so the opening
//! tree and header filters can go over millions of games without SQL.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, Default)]
pub enum GameResult {
    #[default]
    Unknown = 0,
    WhiteWins = 1,
    BlackWins = 2,
    Draw = 3,
}

impl GameResult {
    pub fn from_pgn(s: &str) -> GameResult {
        match s.trim() {
            "1-0" => GameResult::WhiteWins,
            "0-1" => GameResult::BlackWins,
            "1/2-1/2" | "½-½" | "1/2" => GameResult::Draw,
            _ => GameResult::Unknown,
        }
    }

    pub fn as_pgn(self) -> &'static str {
        match self {
            GameResult::WhiteWins => "1-0",
            GameResult::BlackWins => "0-1",
            GameResult::Draw => "1/2-1/2",
            GameResult::Unknown => "*",
        }
    }

    pub fn from_code(code: u8) -> GameResult {
        match code {
            1 => GameResult::WhiteWins,
            2 => GameResult::BlackWins,
            3 => GameResult::Draw,
            _ => GameResult::Unknown,
        }
    }

    pub fn code(self) -> u8 {
        self as u8
    }
}

pub(crate) mod flags {
    /// The main line stopped early at an illegal or unreadable move.
    pub const TRUNCATED: u8 = 1;
    /// Comments, NAGs or variations are kept in the annotations table.
    pub const ANNOTATED: u8 = 2;
    pub const CHESS960: u8 = 4;
    pub const CUSTOM_START: u8 = 8;
    /// Deleted by the user. The row and its number stay, so every other
    /// game keeps its number and the game can be brought back.
    pub const DELETED: u8 = 16;
    /// With `DELETED`: an older version of a game that was saved with other
    /// moves, not one the user deleted.
    pub const REPLACED: u8 = 32;
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct GameMeta {
    pub result: GameResult,
    pub flags: u8,
    pub white_elo: u16,
    pub black_elo: u16,
    pub year: u16,
    /// The ECO code as `eco_code` gives it.
    pub eco: u16,
}

/// Bytes per record in the file.
pub(crate) const RECORD_LEN: usize = 10;

/// The records' file. The 8-byte records of earlier versions were in
/// `meta.bin`; a database that has only those gets this file built from its
/// games when it is opened, and the old one is deleted.
pub(crate) const FILE_NAME: &str = "meta2.bin";
pub(crate) const OLD_FILE_NAME: &str = "meta.bin";

/// No ECO tag.
pub(crate) const ECO_NONE: u16 = 0;
/// An ECO tag that is not a letter A–E and two digits ("B9", "X01"): it can
/// match only searches that SQL answers, so the tag is read back to check.
pub(crate) const ECO_OTHER: u16 = u16::MAX;

/// An ECO tag as a number: `1 + 100 * letter + number` for a tag that
/// starts with a letter from A to E (either case) and two digits, whatever
/// follows ("B90", "b90a"), so codes sharing a prefix are consecutive.
pub(crate) fn eco_code(tag: Option<&str>) -> u16 {
    let Some(tag) = tag.map(str::trim).filter(|t| !t.is_empty()) else {
        return ECO_NONE;
    };
    match tag.as_bytes() {
        [
            l @ (b'A'..=b'E' | b'a'..=b'e'),
            d1 @ b'0'..=b'9',
            d2 @ b'0'..=b'9',
            ..,
        ] => {
            let letter = u16::from(l.to_ascii_uppercase() - b'A');
            1 + 100 * letter + 10 * u16::from(d1 - b'0') + u16::from(d2 - b'0')
        }
        _ => ECO_OTHER,
    }
}

/// The codes, from `eco_code`, of tags starting with this search prefix
/// (case ignored), as an inclusive range: for a letter from A to E followed
/// by at most two digits ("B", "b9", "C42"). Other prefixes give `None`.
pub(crate) fn eco_range(prefix: &str) -> Option<(u16, u16)> {
    let (lo, hi) = match prefix.trim().as_bytes() {
        [l] => (*l, (0, 99)),
        [l, d @ b'0'..=b'9'] => (*l, (10 * u16::from(d - b'0'), 10 * u16::from(d - b'0') + 9)),
        [l, d1 @ b'0'..=b'9', d2 @ b'0'..=b'9'] => {
            let n = 10 * u16::from(d1 - b'0') + u16::from(d2 - b'0');
            (*l, (n, n))
        }
        _ => return None,
    };
    let letter = match lo {
        b'A'..=b'E' | b'a'..=b'e' => u16::from(lo.to_ascii_uppercase() - b'A'),
        _ => return None,
    };
    Some((1 + 100 * letter + hi.0, 1 + 100 * letter + hi.1))
}

impl GameMeta {
    pub fn is_deleted(&self) -> bool {
        self.flags & flags::DELETED != 0
    }

    fn to_bytes(self) -> [u8; RECORD_LEN] {
        let mut b = [0u8; RECORD_LEN];
        b[0] = self.result.code();
        b[1] = self.flags;
        b[2..4].copy_from_slice(&self.white_elo.to_le_bytes());
        b[4..6].copy_from_slice(&self.black_elo.to_le_bytes());
        b[6..8].copy_from_slice(&self.year.to_le_bytes());
        b[8..10].copy_from_slice(&self.eco.to_le_bytes());
        b
    }

    fn from_bytes(b: &[u8]) -> GameMeta {
        GameMeta {
            result: GameResult::from_code(b[0]),
            flags: b[1],
            white_elo: u16::from_le_bytes([b[2], b[3]]),
            black_elo: u16::from_le_bytes([b[4], b[5]]),
            year: u16::from_le_bytes([b[6], b[7]]),
            eco: u16::from_le_bytes([b[8], b[9]]),
        }
    }
}

pub(crate) fn load(path: &Path) -> io::Result<Vec<GameMeta>> {
    let mut bytes = Vec::new();
    match File::open(path) {
        Ok(mut f) => {
            f.read_to_end(&mut bytes)?;
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    }
    let (records, _) = bytes.as_chunks::<RECORD_LEN>();
    Ok(records.iter().map(|r| GameMeta::from_bytes(r)).collect())
}

/// Size of the file in bytes, 0 if there is none. A size that is not a
/// whole number of records means a write was cut short.
pub(crate) fn byte_len(path: &Path) -> io::Result<u64> {
    match std::fs::metadata(path) {
        Ok(m) => Ok(m.len()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e),
    }
}

pub(crate) fn append(path: &Path, records: &[GameMeta]) -> io::Result<()> {
    let mut f = OpenOptions::new().create(true).append(true).open(path)?;
    let mut buf = Vec::with_capacity(records.len() * RECORD_LEN);
    for r in records {
        buf.extend_from_slice(&r.to_bytes());
    }
    f.write_all(&buf)
}

/// Writes the records of the games numbered as given over their old ones,
/// and waits until they are on disk.
pub(crate) fn patch(path: &Path, records: &[(u32, GameMeta)]) -> io::Result<()> {
    let mut f = OpenOptions::new().write(true).open(path)?;
    for (id, r) in records {
        f.seek(SeekFrom::Start((u64::from(*id) - 1) * RECORD_LEN as u64))?;
        f.write_all(&r.to_bytes())?;
    }
    f.sync_all()
}

pub(crate) fn write_all(path: &Path, records: &[GameMeta]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    {
        let mut f = File::create(&tmp)?;
        let mut buf = Vec::with_capacity(records.len() * RECORD_LEN);
        for r in records {
            buf.extend_from_slice(&r.to_bytes());
        }
        f.write_all(&buf)?;
        f.sync_all()?;
    }
    std::fs::rename(tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eco_codes_and_prefix_ranges() {
        assert_eq!(eco_code(None), ECO_NONE);
        assert_eq!(eco_code(Some("  ")), ECO_NONE);
        assert_eq!(eco_code(Some("A00")), 1);
        assert_eq!(eco_code(Some("E99")), 500);
        assert_eq!(eco_code(Some(" b90a ")), eco_code(Some("B90")));
        for odd in ["B9", "F00", "X", "?", "9B0", "Bx0"] {
            assert_eq!(eco_code(Some(odd)), ECO_OTHER, "{odd}");
        }
        assert_eq!(eco_range("B"), Some((101, 200)));
        assert_eq!(eco_range(" b9"), Some((191, 200)));
        assert_eq!(eco_range("C42"), Some((243, 243)));
        for odd in ["", "F", "Z1", "B9x", "B901", "9", "%"] {
            assert_eq!(eco_range(odd), None, "{odd}");
        }
        // Every valid tag is in exactly the ranges of its prefixes.
        for tag in ["A00", "A09", "A10", "B99", "C00", "E50"] {
            let code = eco_code(Some(tag));
            for len in 1..=3 {
                let (lo, hi) = eco_range(&tag[..len]).unwrap();
                assert!((lo..=hi).contains(&code), "{tag} in {}", &tag[..len]);
            }
        }
    }
}
