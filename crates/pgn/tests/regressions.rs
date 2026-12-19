//! Regression tests for bugs found in review.

use sq_pgn::read_games;

fn mainline_sans(game: &sq_pgn::Game) -> Vec<String> {
    let mut pos = game.start_position().clone();
    game.mainline_moves()
        .into_iter()
        .map(|m| {
            let san = pos.san(m);
            pos.play(m);
            san
        })
        .collect()
}

#[test]
fn a_variation_repeating_the_main_move_stays_a_variation() {
    let games = read_games("1. e4 (1. e4 c5) e5 *");
    assert_eq!(games.len(), 1);
    assert_eq!(mainline_sans(&games[0]), ["e4", "e5"]);
}

#[test]
fn text_after_a_result_is_not_another_game() {
    let games = read_games("1. e4 e5 1-0 junk\n\n[Event \"Next\"]\n\n1. d4 *");
    assert_eq!(games.len(), 2);
    assert_eq!(mainline_sans(&games[0]), ["e4", "e5"]);
    assert_eq!(games[1].tag("Event"), Some("Next"));
}

#[test]
fn a_tag_with_a_line_break_exports_as_one_game() {
    let games = read_games("[Event \"Line \\\nbreak\"]\n\n1. e4 *");
    assert_eq!(games.len(), 1);
    let again = read_games(&games[0].to_pgn());
    assert_eq!(again.len(), 1, "{}", games[0].to_pgn());
    assert_eq!(mainline_sans(&again[0]), ["e4"]);
}

fn read_bytes(data: &[u8]) -> Vec<sq_pgn::Game> {
    let mut reader = sq_pgn::Reader::new(data);
    let mut builder = sq_pgn::GameBuilder::new();
    let mut games = Vec::new();
    while let Some(g) = reader.read_game(&mut builder) {
        games.push(g);
    }
    games
}

#[test]
fn old_mac_line_endings_keep_every_game() {
    // Lone CRs: a ";" comment used to run to the next LF, which never
    // came, so it swallowed the rest of the file.
    let pgn = b"[Event \"A\"]\r[White \"W\"]\r\r1. e4 ; a comment\r1... e5 2. Nf3 *\r\r\
                %escaped line\r[Event \"B\"]\r\r1. d4 d5 *\r";
    let games = read_bytes(pgn);
    assert_eq!(games.len(), 2);
    assert_eq!(games[0].tag("White"), Some("W"));
    assert_eq!(mainline_sans(&games[0]), ["e4", "e5", "Nf3"]);
    assert_eq!(
        games[0].node(games[0].mainline()[0]).comment.as_deref(),
        Some("a comment")
    );
    assert_eq!(games[1].tag("Event"), Some("B"));
    assert_eq!(mainline_sans(&games[1]), ["d4", "d5"]);
    // The same with CRLF, including a "%" line inside the movetext.
    let crlf = String::from_utf8(pgn.to_vec())
        .unwrap()
        .replace('\r', "\r\n");
    let crlf = crlf.replace("1... e5", "\r\n%skip me\r\n1... e5");
    let games = read_bytes(crlf.as_bytes());
    assert_eq!(games.len(), 2);
    assert_eq!(mainline_sans(&games[0]), ["e4", "e5", "Nf3"]);
    assert_eq!(mainline_sans(&games[1]), ["d4", "d5"]);
}

#[test]
fn latin1_names_and_comments_are_decoded() {
    let games = read_bytes(b"[White \"M\xfcller, J\xf6rg\"]\n\n1. e4 {G\xe9nial} e5 *\n");
    assert_eq!(games[0].tag("White"), Some("Müller, Jörg"));
    let e4 = games[0].mainline()[0];
    assert_eq!(games[0].node(e4).comment.as_deref(), Some("Génial"));
}

#[test]
fn loosely_written_moves_are_read() {
    let games = read_games("1. e4 e5 2. nf3 nc6 3. bb5 a6 4. ba4 nf6 5. o-o be7 *");
    assert!(games[0].errors.is_empty(), "{:?}", games[0].errors);
    assert_eq!(
        mainline_sans(&games[0]),
        [
            "e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7"
        ]
    );
    let ep = "[FEN \"rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3\"]\n\n\
              3. exd6 e.p. exd6 4. Nf3 *";
    let games = read_games(ep);
    assert!(games[0].errors.is_empty(), "{:?}", games[0].errors);
    assert_eq!(mainline_sans(&games[0]), ["exd6", "exd6", "Nf3"]);
    let games = read_games("1. e4 e5 2. 0-0-0 *");
    assert_eq!(
        games[0].errors.len(),
        1,
        "an illegal castle is still refused"
    );
}

#[test]
fn results_in_the_movetext_fill_in_unknown_result_tags() {
    let result = |pgn: &str| read_games(pgn)[0].tag("Result").map(str::to_owned);
    // A real result in the movetext beats "*" in the tag...
    assert_eq!(
        result("[Result \"*\"]\n\n1. e4 e5 0-1").as_deref(),
        Some("0-1")
    );
    assert_eq!(
        result("[Result \"?\"]\n\n1. e4 e5 0-1").as_deref(),
        Some("0-1")
    );
    // ...but a real result in the tag stands.
    assert_eq!(
        result("[Result \"1-0\"]\n\n1. e4 e5 0-1").as_deref(),
        Some("1-0")
    );
    assert_eq!(
        result("[Result \"1-0\"]\n\n1. e4 e5 *").as_deref(),
        Some("1-0")
    );
    // Old spellings of a draw are read, and written the standard way.
    assert_eq!(result("1. e4 e5 1/2").as_deref(), Some("1/2-1/2"));
    let games = read_games("1. e4 e5 1/2");
    assert!(games[0].errors.is_empty(), "{:?}", games[0].errors);
    assert_eq!(
        result("[Result \"½-½\"]\n\n1. e4 e5").as_deref(),
        Some("1/2-1/2")
    );
}

#[test]
fn a_lone_dollar_is_not_a_nag() {
    let games = read_games("1. e4 $ e5 $0 2. Nf3 $14 *");
    let g = &games[0];
    let nags: Vec<Vec<u8>> = g
        .mainline()
        .iter()
        .map(|&id| g.node(id).nags.clone())
        .collect();
    assert_eq!(nags, [vec![], vec![], vec![14]]);
}

#[test]
fn games_set_up_in_code_export_their_start_position() {
    let start = sq_rules::Position::from_fen("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1").unwrap();
    let mut game = sq_pgn::Game::new(start.clone());
    let m = start.parse_san("e4").unwrap();
    game.add_move(sq_pgn::Game::ROOT, m);
    let text = game.to_pgn();
    assert!(
        text.contains("[SetUp \"1\"]")
            && text.contains("[FEN \"4k3/8/8/8/8/8/4P3/4K3 w - - 0 1\"]"),
        "{text}"
    );
    let again = read_games(&text);
    assert!(again[0].errors.is_empty(), "{:?}", again[0].errors);
    assert_eq!(mainline_sans(&again[0]), ["e4"]);
    // The standard start needs no FEN.
    assert!(!read_games("1. e4 *")[0].to_pgn().contains("FEN"));
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

/// Random legal movetext with comments, NAGs and nested variations.
fn random_line(
    rng: &mut Rng,
    pos: &sq_rules::Position,
    plies: usize,
    depth: u32,
    out: &mut String,
) {
    let mut pos = pos.clone();
    let mut number = true;
    for _ in 0..plies {
        let moves = pos.legal_moves();
        if moves.is_empty() {
            return;
        }
        let m = moves[rng.below(moves.len())];
        if pos.turn() == sq_rules::Color::White {
            out.push_str(&format!("{}. ", pos.fullmoves()));
        } else if number {
            out.push_str(&format!("{}... ", pos.fullmoves()));
        }
        number = false;
        out.push_str(&pos.san(m));
        match rng.below(12) {
            0 => out.push_str("!?"),
            1 => out.push_str(" $14"),
            2 => {
                out.push_str(" {a } comment; (with) [brackets]}");
                number = true;
            }
            3 => {
                out.push_str(" ; to the end of the line\n");
                number = true;
            }
            _ => {}
        }
        out.push(' ');
        if depth < 3 && moves.len() > 1 && rng.below(5) == 0 {
            let alt = moves[rng.below(moves.len())];
            out.push_str("( ");
            if rng.below(3) == 0 {
                out.push_str("{before} ");
            }
            let mut text = String::new();
            let after = pos.after(alt);
            text.push_str(&format!(
                "{}{} {} ",
                pos.fullmoves(),
                if pos.turn() == sq_rules::Color::White {
                    "."
                } else {
                    "..."
                },
                pos.san(alt)
            ));
            let plies = rng.below(6);
            random_line(rng, &after, plies, depth + 1, &mut text);
            out.push_str(&text);
            out.push_str(") ");
            number = true;
        }
        pos.play(m);
    }
}

/// Pseudo-random input: never a panic, and whatever is read writes out as
/// PGN that reads back to the same tree.
#[test]
fn random_input_never_panics_and_round_trips() {
    const NOISE: [&str; 24] = [
        "[",
        "]",
        "\"",
        "\\",
        "(",
        ")",
        "{",
        "}",
        ";",
        "$",
        "!?",
        "--",
        "1-0",
        "1/2",
        "*",
        "\n",
        "\r",
        "\r\n",
        "%esc\n",
        "\u{feff}",
        "\u{fc}",
        "Qh9",
        "0-0-0",
        "[Event \"x\"]\n",
    ];
    let mut rng = Rng(0x2545_F491_4F6C_DD1D);
    let mut with_variations = 0;
    for round in 0..3000 {
        let mut text = String::new();
        for _ in 0..1 + rng.below(3) {
            text.push_str("[Event \"E\"]\n[White \"W\"]\n\n");
            let plies = rng.below(60);
            random_line(
                &mut rng,
                &sq_rules::Position::startpos(),
                plies,
                0,
                &mut text,
            );
            text.push_str(["1-0", "0-1", "1/2-1/2", "*", ""][rng.below(5)]);
            text.push_str("\n\n");
        }
        let mut data = text.into_bytes();
        // Line endings of every kind.
        match round % 3 {
            1 => {
                data = String::from_utf8(data)
                    .unwrap()
                    .replace('\n', "\r\n")
                    .into_bytes()
            }
            2 => {
                data = String::from_utf8(data)
                    .unwrap()
                    .replace('\n', "\r")
                    .into_bytes()
            }
            _ => {}
        }
        // Damage: noise spliced in, random bytes, or a cut-off end.
        if round % 2 == 1 {
            for _ in 0..1 + rng.below(4) {
                let at = rng.below(data.len() + 1);
                let piece: Vec<u8> = if rng.below(3) == 0 {
                    (0..1 + rng.below(4)).map(|_| rng.next() as u8).collect()
                } else {
                    NOISE[rng.below(NOISE.len())].as_bytes().to_vec()
                };
                data.splice(at..at, piece);
            }
            if rng.below(4) == 0 {
                data.truncate(rng.below(data.len() + 1));
            }
        }
        if round % 10 == 9 {
            // Nothing like PGN at all.
            data = (0..rng.below(300)).map(|_| rng.next() as u8).collect();
        }
        for game in read_bytes(&data) {
            if (0..game.node_count() as u32).any(|id| game.node(id).children.len() > 1) {
                with_variations += 1;
            }
            let written = game.to_pgn();
            let again = read_games(&written);
            let input = String::from_utf8_lossy(&data);
            assert_eq!(again.len(), 1, "input {input:?}\nwritten {written}");
            assert_eq!(
                again[0].mainline_moves(),
                game.mainline_moves(),
                "{written}"
            );
            assert_eq!(
                again[0].node_count(),
                game.node_count(),
                "input {input:?}\nwritten {written}"
            );
            assert_eq!(again[0].to_pgn(), written);
        }
    }
    assert!(with_variations > 500, "{with_variations}");
}

#[test]
fn deeply_nested_variations_do_not_overflow_the_stack() {
    // Each variation holds the next one: 200,000 levels, a 2.4 MB file.
    // Writing it used to recurse once per level and abort the process.
    let mut pos = sq_rules::Position::startpos();
    let mut text = String::new();
    const LEVELS: usize = 200_000;
    for level in 0..LEVELS {
        let shuffle = pos
            .parse_san(["Nf3", "Nf6", "Ng1", "Ng8"][level % 4])
            .unwrap();
        let other = *pos.legal_moves().iter().find(|&&m| m != shuffle).unwrap();
        text.push_str(&pos.san(other));
        text.push_str(" (");
        text.push_str(&pos.san(shuffle));
        text.push(' ');
        pos.play(shuffle);
    }
    text.push_str(&")".repeat(LEVELS));
    let games = read_games(&text);
    assert_eq!(games[0].node_count(), 2 * LEVELS + 1);
    let written = games[0].to_pgn();
    let again = read_games(&written);
    assert_eq!(again[0].node_count(), 2 * LEVELS + 1);
}
