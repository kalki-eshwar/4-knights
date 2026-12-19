//! Streaming PGN tokenizer. It never allocates except to unescape tag
//! values that contain backslashes, and hands out slices of the input.

use std::borrow::Cow;
use std::ops::Range;

use crate::suffix_to_nag;

/// Receives the parts of each game as the reader finds them. Every method
/// has a default, so visitors only implement what they need.
pub trait Visitor<'a> {
    type Output;

    fn begin_game(&mut self) {}
    fn tag(&mut self, _name: &'a [u8], _value: Cow<'a, [u8]>) {}
    /// Called once the tags are read. Return `false` to skip the movetext.
    fn begin_movetext(&mut self) -> bool {
        true
    }
    fn san(&mut self, _san: &'a [u8]) {}
    fn null_move(&mut self) {}
    fn nag(&mut self, _nag: u8) {}
    fn comment(&mut self, _text: &'a [u8]) {}
    /// Return `false` to skip the variation and everything nested in it.
    fn begin_variation(&mut self) -> bool {
        true
    }
    fn end_variation(&mut self) {}
    fn result(&mut self, _result: &'a [u8]) {}
    fn end_game(&mut self) -> Self::Output;
}

pub struct Reader<'a> {
    data: &'a [u8],
    /// Where the text starts (after a byte order mark).
    begin: usize,
    pos: usize,
    span: Range<usize>,
}

#[inline]
fn is_delimiter(c: u8) -> bool {
    matches!(
        c,
        b' ' | b'\t'
            | b'\n'
            | b'\r'
            | b'{'
            | b'}'
            | b'('
            | b')'
            | b';'
            | b'['
            | b']'
            | b'$'
            | b'!'
            | b'?'
            | b'"'
    )
}

fn trim(mut s: &[u8]) -> &[u8] {
    while let [first, rest @ ..] = s {
        if first.is_ascii_whitespace() {
            s = rest;
        } else {
            break;
        }
    }
    while let [rest @ .., last] = s {
        if last.is_ascii_whitespace() {
            s = rest;
        } else {
            break;
        }
    }
    s
}

fn is_result(token: &[u8]) -> bool {
    // "1/2" alone is how some old files write a draw.
    matches!(token, b"1-0" | b"0-1" | b"1/2-1/2" | b"1/2" | b"*") || token == "½-½".as_bytes()
}

/// A line ends at LF, CRLF or a lone CR (old Mac files).
#[inline]
fn is_line_end(c: u8) -> bool {
    c == b'\n' || c == b'\r'
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Reader<'a> {
        let pos = if data.starts_with(b"\xEF\xBB\xBF") {
            3
        } else {
            0
        };
        Reader {
            data,
            begin: pos,
            pos,
            span: 0..0,
        }
    }

    /// Byte offset of the next unread byte.
    pub fn offset(&self) -> usize {
        self.pos
    }

    /// Byte range of the game most recently returned by [`read_game`].
    ///
    /// [`read_game`]: Reader::read_game
    pub fn last_span(&self) -> Range<usize> {
        self.span.clone()
    }

    #[inline]
    fn peek(&self) -> Option<u8> {
        self.data.get(self.pos).copied()
    }

    fn at_line_start(&self) -> bool {
        self.pos == self.begin || is_line_end(self.data[self.pos - 1])
    }

    /// Moves past the end of the current line (LF, CRLF or CR).
    fn skip_line(&mut self) {
        match self.data[self.pos..].iter().position(|&c| is_line_end(c)) {
            Some(i) => self.pos += i + 1,
            None => self.pos = self.data.len(),
        }
    }

    fn skip_whitespace(&mut self) {
        while let Some(c) = self.peek() {
            if c.is_ascii_whitespace() {
                self.pos += 1;
            } else if c == b'%' && self.at_line_start() {
                self.skip_line();
            } else {
                break;
            }
        }
    }

    /// Reads the next game, or returns `None` at the end of the input.
    pub fn read_game<V: Visitor<'a>>(&mut self, visitor: &mut V) -> Option<V::Output> {
        self.skip_whitespace();
        if self.pos >= self.data.len() {
            return None;
        }
        let start = self.pos;
        visitor.begin_game();
        loop {
            self.skip_whitespace();
            if self.peek() == Some(b'[') {
                self.read_tag(visitor);
            } else {
                break;
            }
        }
        let wanted = visitor.begin_movetext();
        self.read_movetext(visitor, !wanted);
        self.span = start..self.pos;
        Some(visitor.end_game())
    }

    fn read_tag<V: Visitor<'a>>(&mut self, visitor: &mut V) {
        let data = self.data;
        self.pos += 1; // '['
        while matches!(self.peek(), Some(b' ' | b'\t')) {
            self.pos += 1;
        }
        let name_start = self.pos;
        while let Some(c) = self.peek() {
            if c.is_ascii_whitespace() || c == b'"' || c == b']' {
                break;
            }
            self.pos += 1;
        }
        let name = &data[name_start..self.pos];
        while matches!(self.peek(), Some(b' ' | b'\t')) {
            self.pos += 1;
        }
        let value: Cow<'a, [u8]> = if self.peek() == Some(b'"') {
            self.pos += 1;
            let value_start = self.pos;
            let mut escaped = false;
            while let Some(c) = self.peek() {
                match c {
                    b'\\' => {
                        escaped = true;
                        // A backslash before a CRLF line break escapes both.
                        self.pos += if data.get(self.pos + 1..self.pos + 3) == Some(&b"\r\n"[..]) {
                            3
                        } else {
                            2
                        };
                    }
                    b'"' | b'\n' | b'\r' => break,
                    _ => self.pos += 1,
                }
            }
            self.pos = self.pos.min(data.len());
            let raw = &data[value_start..self.pos];
            if self.peek() == Some(b'"') {
                self.pos += 1;
            }
            if escaped {
                let mut out = Vec::with_capacity(raw.len());
                let mut i = 0;
                while i < raw.len() {
                    if raw[i] == b'\\' && i + 1 < raw.len() {
                        i += 1;
                        if raw[i..].starts_with(b"\r\n") {
                            i += 1;
                        }
                    }
                    out.push(raw[i]);
                    i += 1;
                }
                Cow::Owned(out)
            } else {
                Cow::Borrowed(raw)
            }
        } else {
            let value_start = self.pos;
            while let Some(c) = self.peek() {
                if c == b']' || is_line_end(c) {
                    break;
                }
                self.pos += 1;
            }
            Cow::Borrowed(trim(&data[value_start..self.pos]))
        };
        // Skip to the end of the tag.
        while let Some(c) = self.peek() {
            self.pos += 1;
            if c == b']' || is_line_end(c) {
                break;
            }
        }
        if !name.is_empty() {
            visitor.tag(name, value);
        }
    }

    fn read_movetext<V: Visitor<'a>>(&mut self, visitor: &mut V, skip_all: bool) {
        let data = self.data;
        let mut depth = 0usize;
        // Depth at which a skipped variation started.
        let mut skip_from: Option<usize> = if skip_all { Some(0) } else { None };

        while let Some(c) = self.peek() {
            let skipping = skip_from.is_some();
            match c {
                b' ' | b'\t' | b'\n' | b'\r' => self.pos += 1,
                b'{' => {
                    let start = self.pos + 1;
                    let end = memchr(b'}', &data[start..]).map_or(data.len(), |i| start + i);
                    if !skipping {
                        visitor.comment(trim(&data[start..end]));
                    }
                    self.pos = (end + 1).min(data.len());
                }
                b';' => {
                    let start = self.pos + 1;
                    self.skip_line();
                    if !skipping {
                        visitor.comment(trim(&data[start..self.pos]));
                    }
                }
                b'%' if self.at_line_start() => self.skip_line(),
                b'[' => break,
                b'(' => {
                    self.pos += 1;
                    depth += 1;
                    if !skipping && !visitor.begin_variation() {
                        skip_from = Some(depth);
                    }
                }
                b')' => {
                    self.pos += 1;
                    if depth == 0 {
                        continue;
                    }
                    if skip_from == Some(depth) {
                        skip_from = None;
                    } else if skip_from.is_none() {
                        visitor.end_variation();
                    }
                    depth -= 1;
                }
                b'$' => {
                    self.pos += 1;
                    let digits = self.pos;
                    let mut n: u32 = 0;
                    while let Some(d @ b'0'..=b'9') = self.peek() {
                        n = (n * 10 + (d - b'0') as u32).min(255);
                        self.pos += 1;
                    }
                    // A lone "$" is not a NAG (and "$0" is the null one).
                    if !skipping && self.pos > digits && n > 0 {
                        visitor.nag(n as u8);
                    }
                }
                b'!' | b'?' => {
                    let start = self.pos;
                    while matches!(self.peek(), Some(b'!' | b'?')) {
                        self.pos += 1;
                    }
                    if !skipping && let Some(nag) = suffix_to_nag(&data[start..self.pos]) {
                        visitor.nag(nag);
                    }
                }
                _ => {
                    let start = self.pos;
                    while let Some(c) = self.peek() {
                        if is_delimiter(c) {
                            break;
                        }
                        self.pos += 1;
                    }
                    if self.pos == start {
                        // A stray delimiter such as '}' or '"'.
                        self.pos += 1;
                        continue;
                    }
                    let token = &data[start..self.pos];
                    if is_result(token) {
                        if depth == 0 {
                            visitor.result(token);
                            // Anything else on the result's line is not
                            // the next game (unless its tags start there).
                            while self.pos < data.len()
                                && !is_line_end(data[self.pos])
                                && data[self.pos] != b'['
                            {
                                self.pos += 1;
                            }
                            return;
                        }
                        continue;
                    }
                    if skipping {
                        continue;
                    }
                    self.token(visitor, token);
                }
            }
        }
    }

    fn token<V: Visitor<'a>>(&mut self, visitor: &mut V, token: &'a [u8]) {
        match token {
            b"--" | b"Z0" | b"0000" | b"@@@@" => {
                visitor.null_move();
                return;
            }
            // "exd6 e.p.": the en passant remark is not a move.
            b"e.p." | b"ep" => return,
            _ => {}
        }
        if token[0].is_ascii_digit() && !token.starts_with(b"0-0") {
            // Move number such as "12." or "12...", possibly glued to a move.
            let mut i = 0;
            while i < token.len() && token[i].is_ascii_digit() {
                i += 1;
            }
            while i < token.len() && token[i] == b'.' {
                i += 1;
            }
            let rest = &token[i..];
            if !rest.is_empty() {
                self.token(visitor, rest);
            }
            return;
        }
        if token.iter().all(|&c| c == b'.') {
            return;
        }
        visitor.san(token);
    }
}

#[inline]
fn memchr(needle: u8, haystack: &[u8]) -> Option<usize> {
    haystack.iter().position(|&c| c == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Log(Vec<String>);

    impl<'a> Visitor<'a> for Log {
        type Output = Vec<String>;
        fn tag(&mut self, name: &'a [u8], value: Cow<'a, [u8]>) {
            self.0.push(format!(
                "tag {}={}",
                String::from_utf8_lossy(name),
                String::from_utf8_lossy(&value)
            ));
        }
        fn san(&mut self, san: &'a [u8]) {
            self.0.push(String::from_utf8_lossy(san).into_owned());
        }
        fn null_move(&mut self) {
            self.0.push("null".into());
        }
        fn nag(&mut self, nag: u8) {
            self.0.push(format!("${nag}"));
        }
        fn comment(&mut self, text: &'a [u8]) {
            self.0
                .push(format!("{{{}}}", String::from_utf8_lossy(text)));
        }
        fn begin_variation(&mut self) -> bool {
            self.0.push("(".into());
            true
        }
        fn end_variation(&mut self) {
            self.0.push(")".into());
        }
        fn result(&mut self, r: &'a [u8]) {
            self.0
                .push(format!("result {}", String::from_utf8_lossy(r)));
        }
        fn end_game(&mut self) -> Vec<String> {
            std::mem::take(&mut self.0)
        }
    }

    #[test]
    fn tokenizes_a_rich_game() {
        let pgn = "\u{feff}[Event \"Test \\\"quoted\\\"\"]\n[White \"A\"]\n\n\
                   1.e4 e5!? {A comment} 2. Nf3 (2. f4 $1 exf4 ; rest of line\n) 2... Nc6 -- 3.Bb5 1-0\n\n\
                   [Event \"Two\"]\n1. d4 *\n";
        let mut r = Reader::new(pgn.as_bytes());
        let mut log = Log::default();
        let g1 = r.read_game(&mut log).unwrap();
        assert_eq!(
            g1,
            vec![
                "tag Event=Test \"quoted\"",
                "tag White=A",
                "e4",
                "e5",
                "$5",
                "{A comment}",
                "Nf3",
                "(",
                "f4",
                "$1",
                "exf4",
                "{rest of line}",
                ")",
                "Nc6",
                "null",
                "Bb5",
                "result 1-0",
            ]
        );
        let g2 = r.read_game(&mut log).unwrap();
        assert_eq!(g2, vec!["tag Event=Two", "d4", "result *"]);
        assert!(r.read_game(&mut log).is_none());
    }

    #[test]
    fn game_without_result_ends_at_next_tags() {
        let pgn = "[A \"1\"]\n1. e4\n[A \"2\"]\n1. d4 0-1";
        let mut r = Reader::new(pgn.as_bytes());
        let mut log = Log::default();
        assert_eq!(r.read_game(&mut log).unwrap(), vec!["tag A=1", "e4"]);
        assert_eq!(
            r.read_game(&mut log).unwrap(),
            vec!["tag A=2", "d4", "result 0-1"]
        );
    }

    #[test]
    fn skipped_variations_are_invisible() {
        struct NoVars(Vec<String>);
        impl<'a> Visitor<'a> for NoVars {
            type Output = Vec<String>;
            fn san(&mut self, san: &'a [u8]) {
                self.0.push(String::from_utf8_lossy(san).into_owned());
            }
            fn begin_variation(&mut self) -> bool {
                false
            }
            fn end_game(&mut self) -> Vec<String> {
                std::mem::take(&mut self.0)
            }
        }
        let pgn = "1. e4 (1. d4 d5 (1... Nf6 2. c4) 2. c4) e5 2. Nf3 *";
        let mut r = Reader::new(pgn.as_bytes());
        assert_eq!(
            r.read_game(&mut NoVars(Vec::new())).unwrap(),
            vec!["e4", "e5", "Nf3"]
        );
    }
}
