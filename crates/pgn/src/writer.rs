//! PGN export format: Seven Tag Roster first, movetext wrapped at 80
//! columns, comments in braces, NAGs as `$n`.

use std::fmt::Write as _;

use sq_rules::{Color, Position};

use crate::game::{Game, NodeId};

const SEVEN_TAG_ROSTER: [(&str, &str); 7] = [
    ("Event", "?"),
    ("Site", "?"),
    ("Date", "????.??.??"),
    ("Round", "?"),
    ("White", "?"),
    ("Black", "?"),
    ("Result", "*"),
];

const MAX_LINE: usize = 80;

struct Out {
    text: String,
    line_len: usize,
    /// Text glued to the front of the next token, such as "(".
    prefix: String,
}

impl Out {
    fn token(&mut self, token: &str) {
        let token = if self.prefix.is_empty() {
            token.to_owned()
        } else {
            let mut t = std::mem::take(&mut self.prefix);
            t.push_str(token);
            t
        };
        if self.line_len > 0 {
            if self.line_len + 1 + token.len() > MAX_LINE {
                self.text.push('\n');
                self.line_len = 0;
            } else {
                self.text.push(' ');
                self.line_len += 1;
            }
        }
        self.text.push_str(&token);
        self.line_len += token.len();
    }

    /// Appends to the previous token with no space (for ")").
    fn glue(&mut self, s: &str) {
        if self.line_len + s.len() > MAX_LINE {
            self.text.push('\n');
            self.line_len = 0;
        }
        self.text.push_str(s);
        self.line_len += s.len();
    }

    fn comment(&mut self, comment: &str) {
        let clean = comment.replace('}', ")");
        let mut words = clean.split_whitespace().peekable();
        let mut first = true;
        while let Some(word) = words.next() {
            let mut t = String::new();
            if first {
                t.push('{');
                first = false;
            }
            t.push_str(word);
            if words.peek().is_none() {
                t.push('}');
            }
            self.token(&t);
        }
    }
}

/// Escapes a tag value. Control characters (a newline can arrive through
/// a `\`-escaped line break in the input) become spaces: a tag must stay on
/// one line or the export splits into several games.
fn escape_tag(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Whether a tag name can be written and read back as one tag (the reader
/// ends a name at whitespace, `"` or `]`).
fn valid_tag_name(name: &str) -> bool {
    !name.is_empty()
        && !name.chars().any(|c| {
            c.is_whitespace() || c.is_control() || matches!(c, '"' | '[' | ']' | '{' | '}')
        })
}

fn move_number(pos: &Position, force: bool) -> Option<String> {
    match pos.turn() {
        Color::White => Some(format!("{}.", pos.fullmoves())),
        Color::Black if force => Some(format!("{}...", pos.fullmoves())),
        Color::Black => None,
    }
}

impl Game {
    /// The game as PGN text, ending with a newline.
    pub fn to_pgn(&self) -> String {
        let mut text = String::new();
        for (name, default) in SEVEN_TAG_ROSTER {
            let value = self.tag(name).unwrap_or(default);
            let _ = writeln!(text, "[{name} \"{}\"]", escape_tag(value));
        }
        for (name, value) in &self.tags {
            if SEVEN_TAG_ROSTER.iter().any(|(n, _)| n == name) || !valid_tag_name(name) {
                continue;
            }
            let _ = writeln!(text, "[{name} \"{}\"]", escape_tag(value));
        }
        // A game set up from another position (built in code rather than
        // read from a file, say) cannot be read back without these.
        let start = self.start_position();
        if start.is_chess960() && self.tag("Variant").is_none() {
            text.push_str("[Variant \"Chess960\"]\n");
        }
        if self.tag("FEN").is_none()
            && (start.is_chess960() || start.to_fen() != Position::STARTPOS_FEN)
        {
            if self.tag("SetUp").is_none() {
                text.push_str("[SetUp \"1\"]\n");
            }
            let _ = writeln!(text, "[FEN \"{}\"]", start.to_fen());
        }
        text.push('\n');

        let mut out = Out {
            text,
            line_len: 0,
            prefix: String::new(),
        };
        if let Some(c) = &self.node(Game::ROOT).comment {
            out.comment(c);
        }
        self.write_line(&mut out, Game::ROOT, self.start_position().clone(), true);
        out.token(self.tag("Result").unwrap_or("*"));
        out.text.push('\n');
        out.text
    }

    /// Writes the continuation after `parent`, whose position is `pos`,
    /// with its variations. An explicit stack rather than recursion: a file
    /// can nest variations deeper than any thread's stack would allow.
    fn write_line(&self, out: &mut Out, parent: NodeId, pos: Position, force_number: bool) {
        struct Line {
            parent: NodeId,
            pos: Position,
            force_number: bool,
            /// The main move written after `parent`, the next of its
            /// siblings to write as a variation, and whether a variation
            /// or comment came after it.
            main: Option<(NodeId, usize, bool)>,
        }
        let mut stack = vec![Line {
            parent,
            pos,
            force_number,
            main: None,
        }];
        while let Some(line) = stack.last_mut() {
            let children = &self.node(line.parent).children;
            match line.main {
                None => {
                    let Some(&main) = children.first() else {
                        stack.pop();
                        if !stack.is_empty() {
                            // The end of a variation.
                            out.glue(")");
                        }
                        continue;
                    };
                    let interrupted = self.write_move(out, main, &line.pos, line.force_number);
                    line.main = Some((main, 1, interrupted));
                }
                Some((main, next, _)) if next < children.len() => {
                    let var = children[next];
                    line.main = Some((main, next + 1, true));
                    out.prefix.push('(');
                    let after_comment = self.write_move(out, var, &line.pos, true);
                    let mv = self.node(var).mv.expect("variation node has a move");
                    let pos = line.pos.after(mv);
                    stack.push(Line {
                        parent: var,
                        pos,
                        force_number: after_comment,
                        main: None,
                    });
                }
                Some((main, _, interrupted)) => {
                    line.pos.play(self.node(main).mv.expect("node has a move"));
                    line.parent = main;
                    line.force_number = interrupted;
                    line.main = None;
                }
            }
        }
    }

    /// Writes one move with its number, NAGs and comments. Returns whether
    /// a comment follows, so the next move needs an explicit number.
    fn write_move(&self, out: &mut Out, id: NodeId, pos: &Position, force_number: bool) -> bool {
        let node = self.node(id);
        let mut force = force_number;
        if let Some(c) = &node.pre_comment {
            out.comment(c);
            force = true;
        }
        let mv = node.mv.expect("non-root node has a move");
        let san = pos.san(mv);
        if let Some(n) = move_number(pos, force) {
            out.token(&n);
        }
        out.token(&san);
        for nag in &node.nags {
            out.token(&format!("${nag}"));
        }
        if let Some(c) = &node.comment {
            out.comment(c);
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use crate::read_games;

    const SAMPLE: &str = r#"[Event "Casual \"Blitz\""]
[Site "?"]
[Date "2024.01.02"]
[Round "1"]
[White "Alpha, A."]
[Black "Beta, B."]
[Result "1-0"]
[ECO "C60"]

{Opening comment} 1. e4 e5 2. Nf3 $1 {Develops} 2... Nc6 (2... d6 3. d4 (3. Bc4 Be7)
3... Nf6) (2... Nf6 {Petroff}) 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 1-0
"#;

    #[test]
    fn parses_tree_and_annotations() {
        let games = read_games(SAMPLE);
        assert_eq!(games.len(), 1);
        let g = &games[0];
        assert!(g.errors.is_empty(), "{:?}", g.errors);
        assert_eq!(g.tag("White"), Some("Alpha, A."));
        assert_eq!(g.tag("Event"), Some("Casual \"Blitz\""));
        assert_eq!(g.mainline_moves().len(), 10);
        let second_black = g.mainline()[3];
        let parent = g.node(second_black).parent.unwrap();
        assert_eq!(g.node(parent).children.len(), 3);
        assert_eq!(g.node(g.mainline()[2]).nags, vec![1]);
        assert_eq!(g.node(g.mainline()[2]).comment.as_deref(), Some("Develops"));
        assert_eq!(
            g.node(g.mainline()[0]).pre_comment.as_deref(),
            Some("Opening comment")
        );
        assert!(g.has_annotations());
    }

    #[test]
    fn write_then_read_is_stable() {
        let g = &read_games(SAMPLE)[0];
        let text = g.to_pgn();
        let again = &read_games(&text)[0];
        assert_eq!(again.to_pgn(), text);
        assert_eq!(again.mainline_moves(), g.mainline_moves());
        assert_eq!(again.node_count(), g.node_count());
        let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(
            flat.contains("2. Nf3 $1 {Develops} 2... Nc6 (2... d6 3. d4 (3. Bc4 Be7) 3... Nf6) (2... Nf6 {Petroff}) 3. Bb5"),
            "{text}"
        );
        assert!(text.lines().all(|l| l.len() <= 80));
    }

    #[test]
    fn tag_values_stay_on_one_line() {
        // `\` before a line break makes the value contain a newline.
        let pgn = "[Event \"a\\\nb\"]\n[White \"x\"]\n\n1. e4 e5 *\n";
        let g = &read_games(pgn)[0];
        assert_eq!(g.tag("Event"), Some("a\nb"));
        let text = g.to_pgn();
        assert!(text.contains("[Event \"a b\"]"), "{text}");
        let again = read_games(&text);
        assert_eq!(again.len(), 1, "{text}");
        assert_eq!(again[0].mainline_moves().len(), 2);
        assert_eq!(again[0].tag("White"), Some("x"));
    }

    #[test]
    fn custom_start_position_and_bad_moves() {
        let pgn = "[FEN \"4k3/8/8/8/8/8/4P3/4K3 w - - 0 1\"]\n[SetUp \"1\"]\n\n1. e4 Kd7 2. Qh5 *";
        let g = &read_games(pgn)[0];
        assert_eq!(g.mainline_moves().len(), 2);
        assert_eq!(g.errors.len(), 1);
        let text = g.to_pgn();
        assert!(text.contains("1. e4 Kd7 *"), "{text}");
    }
}
