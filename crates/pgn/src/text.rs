//! Text found in PGN files: decoding names and comments that are not
//! UTF-8, and reading move text written loosely.

use std::borrow::Cow;

use sq_rules::{Move, Position, SanError};

/// Windows-1252 characters for bytes 0x80..=0x9F (Latin-1 has control
/// codes there; the five unused bytes keep their Latin-1 meaning).
const CP1252_HIGH: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8D}', 'Ž', '\u{8F}',
    '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9D}', 'ž', 'Ÿ',
];

fn cp1252(b: u8) -> char {
    match b {
        0x80..=0x9F => CP1252_HIGH[(b - 0x80) as usize],
        _ => b as char,
    }
}

/// Decodes PGN text. Many older files are in
/// Latin-1 or Windows-1252 rather than UTF-8: valid UTF-8 is kept as it is
/// and every byte that is not part of a UTF-8 character is read as
/// Windows-1252, so "M\xFCller" becomes "Müller" instead of "M�ller".
pub fn decode_text(bytes: &[u8]) -> Cow<'_, str> {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return Cow::Borrowed(s);
    }
    let mut out = String::with_capacity(bytes.len() + bytes.len() / 4);
    for chunk in bytes.utf8_chunks() {
        out.push_str(chunk.valid());
        out.extend(chunk.invalid().iter().map(|&b| cp1252(b)));
    }
    Cow::Owned(out)
}

/// Figurine piece symbols (U+2654..=U+265F) as SAN letters.
fn figurine_letter(c: char) -> Option<u8> {
    Some(match c {
        '♔' | '♚' => b'K',
        '♕' | '♛' => b'Q',
        '♖' | '♜' => b'R',
        '♗' | '♝' => b'B',
        '♘' | '♞' => b'N',
        '♙' | '♟' => b'P',
        _ => return None,
    })
}

/// Parses a move as SAN, also accepting what real files contain beyond the
/// standard: lower-case piece letters ("nf3", "bb5"), figurines ("♘f3")
/// and an "e.p." or "ep" suffix on en passant captures. Strict SAN is tried
/// first, so "bxc3" stays a pawn capture whenever that is legal.
pub fn parse_san_lenient(pos: &Position, san: &[u8]) -> Result<Move, SanError> {
    let strict = match pos.parse_san_bytes(san) {
        Ok(m) => return Ok(m),
        Err(e) => e,
    };
    let mut fixed: Vec<u8> = san.to_vec();
    // Figurine first letter.
    if let Some(c) = std::str::from_utf8(san).ok().and_then(|s| s.chars().next())
        && let Some(letter) = figurine_letter(c)
    {
        fixed.splice(..c.len_utf8(), [letter]);
    }
    // En passant remark.
    for suffix in [&b"e.p."[..], b"ep"] {
        if fixed.len() > suffix.len() + 1 && fixed.ends_with(suffix) {
            fixed.truncate(fixed.len() - suffix.len());
            break;
        }
    }
    if fixed != san
        && let Ok(m) = pos.parse_san_bytes(&fixed)
    {
        return Ok(m);
    }
    // Lower-case piece letter ('b' only when no pawn move matched above).
    if let Some(first @ (b'n' | b'b' | b'r' | b'q' | b'k')) = fixed.first().copied()
        && fixed.len() >= 3
    {
        fixed[0] = first.to_ascii_uppercase();
        if let Ok(m) = pos.parse_san_bytes(&fixed) {
            return Ok(m);
        }
    }
    Err(strict)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn latin1_and_cp1252_decode() {
        assert_eq!(decode_text(b"Carlsen"), "Carlsen");
        assert!(matches!(decode_text(b"Carlsen"), Cow::Borrowed(_)));
        assert_eq!(decode_text("Müller".as_bytes()), "Müller");
        assert_eq!(decode_text(b"M\xFCller, J\xF6rg"), "Müller, Jörg");
        assert_eq!(decode_text(b"\x93Quote\x94 \x80"), "“Quote” €");
        // UTF-8 and stray Latin-1 bytes in one string.
        assert_eq!(decode_text(b"G\xE9nial \xC3\xA9"), "Génial é");
    }

    #[test]
    fn loose_move_text() {
        let start = Position::startpos();
        let parse = |pos: &Position, s: &str| {
            let m = parse_san_lenient(pos, s.as_bytes()).unwrap();
            pos.san(m)
        };
        assert_eq!(parse(&start, "nf3"), "Nf3");
        assert_eq!(parse(&start, "♘f3"), "Nf3");
        assert_eq!(parse(&start, "e4"), "e4");
        let pos =
            Position::from_fen("rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3")
                .unwrap();
        assert_eq!(parse(&pos, "exd6e.p."), "exd6");
        assert_eq!(parse(&pos, "exd6ep"), "exd6");
        // "bxc3" is a pawn capture when one is possible, else the bishop.
        let pawn = Position::from_fen("4k3/8/8/8/8/2p5/1P6/4K3 w - - 0 1").unwrap();
        assert_eq!(parse(&pawn, "bxc3"), "bxc3");
        let bishop = Position::from_fen("4k3/8/8/8/8/2p5/1B6/4K3 w - - 0 1").unwrap();
        assert_eq!(parse(&bishop, "bxc3"), "Bxc3");
        assert!(parse_san_lenient(&start, b"qd4").is_err());
        assert!(parse_san_lenient(&start, b"").is_err());
    }
}
