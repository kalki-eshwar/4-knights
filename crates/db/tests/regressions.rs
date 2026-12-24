//! Regression tests for bugs found in review, and checks of the index,
//! tree and search against brute force.

use std::collections::HashMap;

use sq_db::{
    Database, Error, GameResult, INDEX_PLIES, ImportOptions, Material, Query, SearchMethod,
    TreeSource,
};
use sq_rules::{Color, Move, Position};

fn temp_db(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("sq-db-regress-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn import(db: &mut Database, pgn: &[u8]) -> sq_db::ImportStats {
    db.import_pgn_bytes(pgn, &ImportOptions::default(), &mut |_| {})
        .unwrap()
}

fn ids(db: &Database, q: Query) -> Vec<u32> {
    db.search(&q).unwrap().ids
}

#[test]
fn an_unknown_year_is_outside_every_year_range() {
    let dir = temp_db("years");
    let mut db = Database::open(&dir).unwrap();
    import(
        &mut db,
        b"[White \"A\"]\n[Date \"????.05.17\"]\n\n1. e4 *\n\n\
          [White \"B\"]\n[Date \"2020.??.??\"]\n\n1. d4 *\n\n\
          [White \"C\"]\n[Date \"2021.12.31\"]\n\n1. c4 *\n\n\
          [White \"D\"]\n\n1. Nf3 *\n",
    );
    let years = |from: Option<u16>, to: Option<u16>| {
        ids(
            &db,
            Query {
                year_from: from,
                year_to: to,
                ..Query::default()
            },
        )
    };
    assert_eq!(years(None, Some(2030)), vec![2, 3]);
    assert_eq!(years(Some(2020), Some(2020)), vec![2]);
    assert_eq!(years(Some(2021), None), vec![3]);
    assert_eq!(years(Some(2020), Some(2021)), vec![2, 3]);
    assert_eq!(years(Some(2022), Some(2021)), Vec::<u32>::new());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_fen_tag_with_the_standard_start_is_not_a_set_up_game() {
    let dir = temp_db("startfen");
    let mut db = Database::open(&dir).unwrap();
    let stats = import(
        &mut db,
        b"[White \"E\"]\n[Black \"F\"]\n[SetUp \"1\"]\n\
          [FEN \"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\"]\n\n1. e4 e5 *\n\n\
          [White \"E\"]\n[Black \"F\"]\n\n1. e4 e5 *\n",
    );
    assert_eq!((stats.games, stats.duplicates), (1, 1));
    let g = db.game(1).unwrap();
    assert!(!g.custom_start);
    assert!(!g.to_pgn().contains("FEN"), "{}", g.to_pgn());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn keeping_duplicates_once_does_not_hide_them_from_later_imports() {
    let dir = temp_db("dedup");
    let mut db = Database::open(&dir).unwrap();
    let game = b"[White \"X\"]\n[Black \"Y\"]\n\n1. c4 c5 *\n";
    import(&mut db, b"[White \"P\"]\n\n1. e4 *\n"); // loads the keys
    let keep = ImportOptions {
        skip_duplicates: false,
        ..ImportOptions::default()
    };
    let kept = db.import_pgn_bytes(game, &keep, &mut |_| {}).unwrap();
    assert_eq!(kept.games, 1);
    let again = import(&mut db, game);
    assert_eq!((again.games, again.duplicates), (0, 1));
    // Within one file too.
    let twice = [&game[..], &game[..]].concat();
    let both = db.import_pgn_bytes(&twice, &keep, &mut |_| {}).unwrap();
    assert_eq!(both.games, 2);
    assert_eq!(import(&mut db, game).duplicates, 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn latin1_names_are_decoded_and_found_ignoring_case() {
    let dir = temp_db("latin1");
    let mut db = Database::open(&dir).unwrap();
    import(
        &mut db,
        b"[White \"M\xfcller, J\xf6rg\"]\n[Black \"\xc5str\xf6m\"]\n[Event \"Z\xfcrich\"]\n\n\
          1. e4 {G\xe9nial} e5 *\n\n\
          [White \"\xd0\x98\xd0\xb2\xd0\xb0\xd0\xbd\xd0\xbe\xd0\xb2\"]\n[Black \"B\"]\n\n1. d4 *\n",
    );
    let g = db.game(1).unwrap();
    assert_eq!(g.white, "Müller, Jörg");
    assert_eq!(g.event, "Zürich");
    assert!(g.annotated_pgn.as_deref().unwrap().contains("{Génial}"));
    let player = |s: &str| {
        ids(
            &db,
            Query {
                player: Some(s.into()),
                ..Query::default()
            },
        )
    };
    assert_eq!(player("müller"), vec![1]);
    assert_eq!(player("MÜLLER"), vec![1]);
    assert_eq!(player("åström"), vec![1]);
    assert_eq!(player("иванов"), vec![2]);
    assert_eq!(player("ller, j"), vec![1]);
    assert_eq!(player("weiß"), Vec::<u32>::new());
    let white = ids(
        &db,
        Query {
            white: Some("ÅSTRÖM".into()),
            ..Query::default()
        },
    );
    assert!(white.is_empty(), "Åström played Black");
    let event = ids(
        &db,
        Query {
            event: Some("zürich".into()),
            ..Query::default()
        },
    );
    assert_eq!(event, vec![1]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_wildcards_match_themselves() {
    let dir = temp_db("like");
    let mut db = Database::open(&dir).unwrap();
    import(
        &mut db,
        b"[White \"100% Bot\"]\n[ECO \"B90\"]\n\n1. e4 *\n\n\
          [White \"Snake_Case\"]\n\n1. d4 *\n\n[White \"Other\"]\n\n1. c4 *\n",
    );
    let white = |s: &str| {
        ids(
            &db,
            Query {
                white: Some(s.into()),
                ..Query::default()
            },
        )
    };
    assert_eq!(white("%"), vec![1]);
    assert_eq!(white("_"), vec![2]);
    assert_eq!(white("e_C"), vec![2]);
    assert_eq!(white("o"), vec![1, 3]);
    let eco = |s: &str| {
        ids(
            &db,
            Query {
                eco: Some(s.into()),
                ..Query::default()
            },
        )
    };
    assert_eq!(eco("b9"), vec![1]);
    assert_eq!(eco("_9"), Vec::<u32>::new());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn games_cut_short_keep_their_whole_text() {
    let dir = temp_db("truncated");
    let mut db = Database::open(&dir).unwrap();
    let pgn = b"[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Ke3 Nc6 3. Kd3 1-0\n";
    let stats = import(&mut db, pgn);
    assert_eq!(stats.with_errors, 1);
    let g = db.game(1).unwrap();
    assert!(g.truncated);
    assert_eq!(g.moves.len(), 2);
    // Showing or exporting the game gives every move that was imported.
    assert!(
        g.to_pgn().contains("2. Ke3 Nc6 3. Kd3 1-0"),
        "{}",
        g.to_pgn()
    );
    assert_eq!(db.stats().unwrap().annotated, 0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_comment_cut_off_at_the_end_of_a_file_stays_in_its_game() {
    let dir = temp_db("opencomment");
    let mut db = Database::open(&dir).unwrap();
    import(&mut db, b"[White \"A\"]\n\n1. e4 e5 {Cut off here");
    import(&mut db, b"[White \"B\"]\n\n1. d4 d5 *\n");
    let mut exported = String::new();
    for id in 1..=2 {
        exported.push_str(&db.game(id).unwrap().to_pgn());
        exported.push('\n');
    }
    let again = sq_pgn::read_games(&exported);
    assert_eq!(again.len(), 2, "{exported}");
    assert_eq!(again[1].tag("White"), Some("B"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn result_in_the_movetext_is_used_when_the_tag_says_nothing() {
    let dir = temp_db("results");
    let mut db = Database::open(&dir).unwrap();
    import(
        &mut db,
        b"[White \"A\"]\n[Result \"*\"]\n\n1. e4 0-1\n\n\
          [White \"B\"]\n[Result \"1-0\"]\n\n1. d4 0-1\n\n\
          [White \"C\"]\n\n1. c4 1/2\n\n\
          [White \"D\"]\n[Result \"?\"]\n\n1. Nf3 *\n",
    );
    let results: Vec<GameResult> = (1..=4).map(|id| db.game(id).unwrap().result).collect();
    assert_eq!(
        results,
        [
            GameResult::BlackWins,
            GameResult::WhiteWins,
            GameResult::Draw,
            GameResult::Unknown
        ]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn loosely_written_moves_are_imported_in_full() {
    let dir = temp_db("loose");
    let mut db = Database::open(&dir).unwrap();
    let stats = import(
        &mut db,
        b"[White \"A\"]\n\n1. e4 e5 2. nf3 nc6 3. bb5 a6 4. o-o *\n\r\
          [White \"B\"]\r\r1. e4 ; comment\r1... d5 2. exd5 *\r",
    );
    assert_eq!((stats.games, stats.with_errors), (2, 0), "{stats:?}");
    assert_eq!(db.game(1).unwrap().moves.len(), 7);
    assert_eq!(db.game(2).unwrap().moves.len(), 3);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn material_strings_never_overflow() {
    let many = "P".repeat(1000);
    let m: Material = many.parse().unwrap();
    assert_eq!(m.0[0][0], u8::MAX);
}

#[test]
fn open_existing_refuses_a_missing_database() {
    let dir = temp_db("missing");
    assert!(matches!(
        Database::open_existing(&dir),
        Err(Error::NotFound(_))
    ));
    assert!(!dir.exists());
    Database::open(&dir).unwrap();
    Database::open_existing(&dir).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn imports_by_another_process_are_picked_up() {
    // The app keeps a database open while the command-line tool imports
    // into it: the app's next import must not reuse game ids, names or
    // segment numbers the other one took.
    let dir = temp_db("twoproc");
    let mut app = Database::open(&dir).unwrap();
    import(&mut app, b"[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 *\n");
    {
        let mut cli = Database::open(&dir).unwrap();
        import(&mut cli, b"[White \"C\"]\n[Black \"A\"]\n\n1. d4 d5 *\n");
    }
    let stats = import(
        &mut app,
        b"[White \"C\"]\n[Black \"D\"]\n\n1. c4 c5 *\n\n[White \"C\"]\n[Black \"A\"]\n\n1. d4 d5 *\n",
    );
    assert_eq!((stats.games, stats.duplicates), (1, 1));
    assert_eq!(app.game_count(), 3);
    assert_eq!(app.game(3).unwrap().white, "C");
    let tree = app.tree(&Position::startpos(), false).unwrap();
    assert_eq!(tree.games, 3);
    drop(app);
    let reopened = Database::open(&dir).unwrap();
    assert_eq!(
        reopened.tree(&Position::startpos(), false).unwrap().games,
        3
    );
    assert_eq!(reopened.stats().unwrap().players, 4);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn random_bytes_never_break_an_import() {
    let dir = temp_db("fuzz");
    let mut db = Database::open(&dir).unwrap();
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    const PIECES: [&[u8]; 16] = [
        b"[FEN \"",
        b"8/8/8/8/8/8/8/8 w - - 0 1",
        b"\"]\n",
        b"[White \"A\"]\n",
        b"1. e4 ",
        b"e5 ",
        b"{",
        b"}",
        b"(",
        b")",
        b"-- ",
        b"1-0\n\n",
        b"\xff\xfe",
        b"[Date \"99999.99.99\"]\n",
        b"[WhiteElo \"99999\"]\n",
        b"\r",
    ];
    for _ in 0..300 {
        let mut data = Vec::new();
        for _ in 0..next() % 40 {
            let r = next();
            if r % 3 == 0 {
                data.push((r >> 16) as u8);
            } else {
                data.extend_from_slice(PIECES[(r % PIECES.len() as u64) as usize]);
            }
        }
        db.import_pgn_bytes(&data, &ImportOptions::default(), &mut |_| {})
            .unwrap();
    }
    for id in 1..=db.game_count() as u32 {
        let g = db.game(id).unwrap();
        let _ = g.to_pgn();
    }
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- Checks against brute force ----------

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

struct TestGame {
    start: Position,
    moves: Vec<Move>,
    result: &'static str,
    white_elo: u16,
}

/// Random games that share their openings (few choices early on) so
/// positions repeat across games, transpose, and include promotions.
fn random_games(rng: &mut Rng, count: usize) -> Vec<TestGame> {
    let starts = [
        Position::startpos(),
        // Pawns about to promote, to have promotions inside the index.
        Position::from_fen("4k3/1P4P1/8/8/8/8/1p4p1/4K3 w - - 0 1").unwrap(),
    ];
    (0..count)
        .map(|i| {
            let start = starts[usize::from(i % 7 == 0)].clone();
            let mut pos = start.clone();
            let mut moves = Vec::new();
            for ply in 0..rng.below(70) {
                let legal = pos.legal_moves();
                if legal.is_empty() {
                    break;
                }
                // Narrow choices early so games meet and transpose.
                let choices = if ply < 6 {
                    legal.len().min(3)
                } else {
                    legal.len()
                };
                let m = legal[rng.below(choices)];
                moves.push(m);
                pos.play(m);
            }
            TestGame {
                start,
                moves,
                result: ["1-0", "0-1", "1/2-1/2", "*"][rng.below(4)],
                white_elo: if rng.below(3) == 0 {
                    0
                } else {
                    1500 + rng.below(1000) as u16
                },
            }
        })
        .collect()
}

fn to_pgn(games: &[TestGame]) -> String {
    let mut out = String::new();
    for (i, g) in games.iter().enumerate() {
        out.push_str(&format!(
            "[White \"W{i}\"]\n[Black \"B{i}\"]\n[Result \"{}\"]\n",
            g.result
        ));
        if g.white_elo > 0 {
            out.push_str(&format!("[WhiteElo \"{}\"]\n", g.white_elo));
        }
        if g.start.to_fen() != Position::STARTPOS_FEN {
            out.push_str(&format!("[SetUp \"1\"]\n[FEN \"{}\"]\n", g.start.to_fen()));
        }
        out.push('\n');
        let mut pos = g.start.clone();
        for &m in &g.moves {
            if pos.turn() == Color::White {
                out.push_str(&format!("{}. ", pos.fullmoves()));
            }
            out.push_str(&pos.san(m));
            out.push(' ');
            pos.play(m);
        }
        out.push_str(g.result);
        out.push_str("\n\n");
    }
    out
}

/// For each game, the first ply at which it reaches `hash` (if within
/// `max_ply`) and the move played there (None if it ended there).
fn first_visit(g: &TestGame, hash: u64, max_ply: usize) -> Option<Option<Move>> {
    let mut pos = g.start.clone();
    for (ply, &m) in g.moves.iter().enumerate() {
        if ply > max_ply {
            return None;
        }
        if pos.hash() == hash {
            return Some(Some(m));
        }
        pos.play(m);
    }
    (g.moves.len() <= max_ply && pos.hash() == hash).then_some(None)
}

#[test]
fn tree_and_position_search_match_brute_force() {
    let dir = temp_db("brute");
    let mut db = Database::open(&dir).unwrap();
    let mut rng = Rng(0x1234_5678_9ABC_DEF1);
    let games = random_games(&mut rng, 600);
    let text = to_pgn(&games);
    // Two imports, so the index has more than one segment.
    let half = text.match_indices("[White \"W300\"]").next().unwrap().0;
    import(&mut db, &text.as_bytes()[..half]);
    import(&mut db, &text.as_bytes()[half..]);
    assert_eq!(db.game_count(), 600);

    // Positions to ask about: some from the games (early and late), the
    // start, and positions right after a promotion.
    let mut probes: Vec<Position> = vec![Position::startpos()];
    let mut promotions = 0;
    for g in games.iter().step_by(7) {
        let mut pos = g.start.clone();
        for (ply, &m) in g.moves.iter().enumerate() {
            pos.play(m);
            if m.promotion_role().is_some() && ply < INDEX_PLIES {
                promotions += 1;
                probes.push(pos.clone());
            } else if ply % 9 == 0 {
                probes.push(pos.clone());
            }
        }
    }
    assert!(promotions > 0, "no position after a promotion is checked");
    for pos in &probes {
        let hash = pos.hash();
        // Opening tree, from the index: every game reaching the position,
        // early or late, with the move played at its first visit.
        let mut by_move: HashMap<Option<Move>, (u64, [u64; 3])> = HashMap::new();
        let mut reached = 0;
        for g in &games {
            if let Some(next) = first_visit(g, hash, usize::MAX) {
                reached += 1;
                let e = by_move.entry(next).or_default();
                e.0 += 1;
                match g.result {
                    "1-0" => e.1[0] += 1,
                    "1/2-1/2" => e.1[1] += 1,
                    "0-1" => e.1[2] += 1,
                    _ => {}
                }
            }
        }
        let tree = db.tree(pos, false).unwrap();
        assert_eq!(tree.games, reached, "{}", pos.to_fen());
        assert_eq!(tree.ended_here, by_move.get(&None).map_or(0, |e| e.0));
        for tm in &tree.moves {
            let (n, [w, d, b]) = by_move[&Some(tm.mv)];
            assert_eq!(
                (tm.games, tm.white_wins, tm.draws, tm.black_wins),
                (n, w, d, b),
                "{} {}",
                pos.to_fen(),
                tm.san
            );
        }
        assert_eq!(
            tree.moves.len(),
            by_move.keys().filter(|k| k.is_some()).count()
        );
        // Position search: the index finds every game, as the replay of
        // every ply does.
        let any: Vec<u32> = (0..games.len())
            .filter(|&i| first_visit(&games[i], hash, usize::MAX).is_some())
            .map(|i| i as u32 + 1)
            .collect();
        let quick = db
            .search(&Query {
                position: Some(pos.clone()),
                ..Query::default()
            })
            .unwrap();
        assert_eq!(quick.method, SearchMethod::PositionIndex);
        assert_eq!(quick.ids, any, "{}", pos.to_fen());
        let deep = db
            .search(&Query {
                position: Some(pos.clone()),
                deep: true,
                ..Query::default()
            })
            .unwrap();
        assert_eq!(deep.ids, any, "{}", pos.to_fen());
        assert_eq!(deep.method, SearchMethod::Scan);
        assert_eq!(tree.source, TreeSource::Index);
    }

    // Material search agrees with a replay of every ply.
    let target = Material::of(&probes[probes.len() / 2]);
    let expected: Vec<u32> = (0..games.len())
        .filter(|&i| {
            let g = &games[i];
            let mut pos = g.start.clone();
            let mut found = Material::of(&pos) == target;
            for &m in &g.moves {
                pos.play(m);
                found |= Material::of(&pos) == target;
            }
            found
        })
        .map(|i| i as u32 + 1)
        .collect();
    let r = db
        .search(&Query {
            material: Some(target),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(r.ids, expected);

    // Only White has ratings here, and the Elo filter needs both.
    let rated = db
        .search(&Query {
            min_elo: Some(1),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(rated.total, 0);
    let everything = db.search(&Query::default()).unwrap();
    assert_eq!(everything.total, 600);
    let page = db
        .search(&Query {
            limit: Some(50),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(page.total, 600);
    assert_eq!(page.ids, (1..=50).collect::<Vec<u32>>());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn import_export_import_round_trips() {
    let dir = temp_db("roundtrip");
    let mut db = Database::open(&dir).unwrap();
    let pgn = "[Event \"Club, Ch\"]\n[Site \"Here\"]\n[Date \"2024.??.??\"]\n[Round \"3.1\"]\n\
               [White \"Carlsen,Magnus\"]\n[Black \"Doe, Jane\"]\n[Result \"1-0\"]\n\
               [WhiteElo \"2850\"]\n[BlackElo \"2100\"]\n[ECO \"C60\"]\n[Annotator \"Me \\\"Q\\\"\"]\n\n\
               {Start} 1. e4 e5 2. Nf3 $1 (2. f4 exf4 (2... d5)) 2... Nc6 3. Bb5 a6 1-0\n\n\
               [White \"A\"]\n[Black \"B\"]\n[Result \"1/2-1/2\"]\n[SetUp \"1\"]\n\
               [FEN \"4k3/8/8/8/8/8/4P3/4K3 w - - 0 1\"]\n\n1. e4 Kd7 2. Kd2 1/2-1/2\n\n\
               [White \"C\"]\n[Black \"D\"]\n[Variant \"Chess960\"]\n[Result \"0-1\"]\n\
               [FEN \"nrbbqkrn/pppppppp/8/8/8/8/PPPPPPPP/NRBBQKRN w GBgb - 0 1\"]\n\n\
               1. O-O O-O 2. g3 Ng6 3. Nb3 b6 0-1\n\n\
               [White \"E\"]\n[Black \"F\"]\n[Result \"*\"]\n\n1. d4 d5 2. Kd3 *\n\n\
               [White \"G\"]\n[Black \"H\"]\n[Result \"0-1\"]\n[PlyCount \"2\"]\n\n1. c4 c5 0-1\n";
    let first = import(&mut db, pgn.as_bytes());
    assert_eq!(first.games, 5);
    let export = |db: &Database| -> String {
        (1..=db.game_count() as u32)
            .map(|id| db.game(id).unwrap().to_pgn() + "\n")
            .collect()
    };
    let text = export(&db);
    let dir2 = temp_db("roundtrip2");
    let mut db2 = Database::open(&dir2).unwrap();
    let second = import(&mut db2, text.as_bytes());
    assert_eq!(second.games, 5, "{text}");
    for id in 1..=5 {
        let (a, b) = (db.game(id).unwrap(), db2.game(id).unwrap());
        assert_eq!(
            (
                &a.white, &a.black, &a.event, &a.site, a.date, &a.round, a.result
            ),
            (
                &b.white, &b.black, &b.event, &b.site, b.date, &b.round, b.result
            ),
            "game {id}"
        );
        assert_eq!(
            (a.white_elo, a.black_elo, &a.eco),
            (b.white_elo, b.black_elo, &b.eco)
        );
        assert_eq!(a.moves, b.moves, "game {id}");
        assert_eq!(a.start.to_fen(), b.start.to_fen());
        assert_eq!(a.custom_start, b.custom_start);
        assert_eq!(a.truncated, b.truncated);
        assert_eq!(a.extra_tags, b.extra_tags, "game {id}");
    }
    // Comments and variations survive, and the 960 game castles.
    let annotated = sq_pgn::read_games(&db2.game(1).unwrap().to_pgn());
    assert!(annotated[0].has_annotations());
    let castled = db2.game(3).unwrap();
    assert!(!castled.truncated);
    assert_eq!(castled.moves.len(), 6);
    assert_eq!(db2.stats().unwrap().chess960, 1);
    assert_eq!(export(&db2), text);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&dir2);
}

// ---------- Index segments merged after small imports ----------

/// Everything the index answers about a position, to compare databases.
#[allow(clippy::type_complexity)]
fn index_answers(
    db: &Database,
    pos: &Position,
) -> (
    u64,
    u64,
    Vec<(Move, u64, u64, u64, u64, Option<u32>, u16)>,
    Vec<u32>,
) {
    let tree = db.tree(pos, false).unwrap();
    let mut moves: Vec<_> = tree
        .moves
        .iter()
        .map(|m| {
            (
                m.mv,
                m.games,
                m.white_wins,
                m.draws,
                m.black_wins,
                m.avg_elo(),
                m.last_year,
            )
        })
        .collect();
    moves.sort_by_key(|m| m.0.raw());
    (
        tree.games,
        tree.ended_here,
        moves,
        db.games_with_position(pos.hash()),
    )
}

/// Positions in the indexed plies of every third game, and the start.
fn probe_positions(games: &[TestGame]) -> Vec<Position> {
    let mut probes = vec![Position::startpos()];
    for g in games.iter().step_by(3) {
        let mut pos = g.start.clone();
        for &m in g.moves.iter().take(INDEX_PLIES + 2) {
            pos.play(m);
            probes.push(pos.clone());
        }
    }
    probes
}

/// The PGN of `games`, cut into imports of `per_import` games.
fn pieces(text: &str, per_import: usize) -> Vec<&str> {
    let starts: Vec<usize> = text.match_indices("[White \"W").map(|(i, _)| i).collect();
    starts
        .chunks(per_import)
        .enumerate()
        .map(|(i, chunk)| {
            let end = starts
                .get((i + 1) * per_import)
                .copied()
                .unwrap_or(text.len());
            &text[chunk[0]..end]
        })
        .collect()
}

fn idx_files(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut files: Vec<_> = std::fs::read_dir(dir.join("positions"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "idx"))
        .collect();
    files.sort();
    files
}

#[test]
fn many_small_imports_are_merged_and_answer_the_same() {
    let mut rng = Rng(0x0BAD_5EED_1234_5678);
    let games = random_games(&mut rng, 1_200);
    let text = to_pgn(&games);
    let one_dir = temp_db("merge-one");
    let mut one = Database::open(&one_dir).unwrap();
    import(&mut one, text.as_bytes());
    assert_eq!(one.stats().unwrap().index_segments, 1);

    // 120 imports of 10 games: without merging, 120 segments.
    let dir = temp_db("merge-small");
    let mut small = Database::open(&dir).unwrap();
    let mut most = 0;
    for piece in pieces(&text, 10) {
        import(&mut small, piece.as_bytes());
        let segments = small.stats().unwrap().index_segments;
        assert_eq!(idx_files(&dir).len(), segments, "files left behind");
        most = most.max(segments);
    }
    assert_eq!(small.game_count(), 1_200);
    assert!(most <= 12, "{most} segments after small imports");

    let probes = probe_positions(&games);
    for pos in &probes {
        assert_eq!(
            index_answers(&small, pos),
            index_answers(&one, pos),
            "{}",
            pos.to_fen()
        );
    }
    // The same after opening again, and after a rebuild.
    drop(small);
    let mut small = Database::open(&dir).unwrap();
    for pos in probes.iter().step_by(5) {
        assert_eq!(index_answers(&small, pos), index_answers(&one, pos));
    }
    small.rebuild_index().unwrap();
    for pos in probes.iter().step_by(5) {
        assert_eq!(index_answers(&small, pos), index_answers(&one, pos));
    }
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&one_dir);
}

#[test]
fn a_merge_cut_short_by_a_crash_leaves_a_whole_index() {
    let mut rng = Rng(0x5151_7777_0000_0001);
    let games = random_games(&mut rng, 80);
    let text = to_pgn(&games);
    let one_dir = temp_db("crash-one");
    let mut one = Database::open(&one_dir).unwrap();
    import(&mut one, text.as_bytes());

    let dir = temp_db("crash-merge");
    let mut db = Database::open(&dir).unwrap();
    let parts = pieces(&text, 20);
    for piece in &parts[..3] {
        import(&mut db, piece.as_bytes());
    }
    // Three small segments: not yet worth merging.
    let before = idx_files(&dir);
    assert_eq!(before.len(), 3);
    let saved: Vec<(std::path::PathBuf, Vec<u8>)> = before
        .iter()
        .map(|p| (p.clone(), std::fs::read(p).unwrap()))
        .collect();
    import(&mut db, parts[3].as_bytes());
    assert_eq!(db.stats().unwrap().index_segments, 1);
    assert_eq!(idx_files(&dir).len(), 1);
    drop(db);

    // As if the process died after writing the merged segment but before
    // deleting the ones it replaces.
    for (path, bytes) in &saved {
        std::fs::write(path, bytes).unwrap();
    }
    let db = Database::open(&dir).unwrap();
    assert_eq!(db.game_count(), 80);
    let segments = db.stats().unwrap().index_segments;
    assert_eq!(idx_files(&dir).len(), segments, "overlapping files kept");
    for pos in &probe_positions(&games) {
        assert_eq!(index_answers(&db, pos), index_answers(&one, pos));
    }
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&one_dir);
}

#[test]
fn duplicates_and_names_are_found_without_loading_them() {
    // Duplicates and names are looked up in SQLite during an import, so
    // they are found across imports, within one import, and when another
    // program added them.
    let dir = temp_db("lookups");
    let mut db = Database::open(&dir).unwrap();
    let game = |w: &str, b: &str, moves: &str| {
        format!("[White \"{w}\"]\n[Black \"{b}\"]\n[Result \"*\"]\n\n{moves} *\n\n")
    };
    let first = game("Ann", "Bob", "1. e4 e5") + &game("Ann", "Bob", "1. e4 e5");
    let s = import(&mut db, first.as_bytes());
    assert_eq!((s.games, s.duplicates), (1, 1));
    {
        let mut other = Database::open(&dir).unwrap();
        let s = import(&mut other, game("Cid", "Ann", "1. d4").as_bytes());
        assert_eq!((s.games, s.duplicates), (1, 0));
    }
    let again = game("Ann", "Bob", "1. e4 e5")
        + &game("Cid", "Ann", "1. d4")
        + &game("Cid", "Dee", "1. c4");
    let s = import(&mut db, again.as_bytes());
    assert_eq!((s.games, s.duplicates), (1, 2));
    assert_eq!(db.stats().unwrap().players, 4);
    assert_eq!(db.game(3).unwrap().white, "Cid");
    assert_eq!(
        ids(
            &db,
            Query {
                player: Some("Cid".into()),
                ..Query::default()
            }
        ),
        vec![2, 3]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn header_searches_match_brute_force_whichever_way_they_are_answered() {
    // Header filters are answered from the records in memory (result,
    // rating, years), or in SQL through the index of the most selective
    // filter, or by reading every row; each way must find the same games.
    let dir = temp_db("headers");
    let mut db = Database::open(&dir).unwrap();
    let mut rng = Rng(0x0DDB_A115_EED1_2345);
    let games = random_games(&mut rng, 1500);
    let first = [
        "Anna", "Boris", "Chen", "Dana", "Émile", "Jürgen", "Kofi", "Zoë",
    ];
    let last = [
        "Larsen", "Sato", "Müller", "Ivanov", "Okafor", "Garcia", "Abel", "Nguyen", "Park", "Rossi",
    ];
    let events = ["Open", "Classic", "Spring Rapid", "Zürich Cup", "Blitz"];
    let sites = ["Oslo", "Chennai", "Köln", "Lima"];
    let results = [
        GameResult::WhiteWins,
        GameResult::BlackWins,
        GameResult::Draw,
        GameResult::Unknown,
    ];
    struct Header {
        white: String,
        black: String,
        event: &'static str,
        site: &'static str,
        date: u32,
        result: GameResult,
        white_elo: Option<u16>,
        black_elo: Option<u16>,
        eco: Option<String>,
    }
    let mut headers = Vec::new();
    let mut pgn = String::new();
    for g in &games {
        let mut name = || format!("{}, {}", last[rng.below(10)], first[rng.below(8)]);
        let (white, black) = (name(), name());
        let mut elo = || (rng.below(4) > 0).then(|| 1200 + rng.below(1600) as u16);
        let (white_elo, black_elo) = (elo(), elo());
        let date = match rng.below(20) {
            0 | 1 => 0,
            2 => 517,
            3 | 4 => 20010000,
            _ => (1990 + rng.below(36) as u32) * 10_000 + 100 + rng.below(1200) as u32,
        };
        let h = Header {
            white,
            black,
            event: events[rng.below(events.len())],
            site: sites[rng.below(sites.len())],
            date,
            result: results[rng.below(4)],
            white_elo,
            black_elo,
            eco: match rng.below(12) {
                0..=5 => None,
                // Tags of unusual form, compared as stored.
                6 => Some(["B9", "b90a", "X01", "c", "E99/A00"][rng.below(5)].to_owned()),
                _ => Some(format!(
                    "{}{:02}",
                    ["A", "B", "C", "D", "E", "a", "e"][rng.below(7)],
                    rng.below(100)
                )),
            },
        };
        pgn.push_str(&format!(
            "[Event \"{}\"]\n[Site \"{}\"]\n[White \"{}\"]\n[Black \"{}\"]\n[Result \"{}\"]\n",
            h.event,
            h.site,
            h.white,
            h.black,
            h.result.as_pgn()
        ));
        if h.date != 0 {
            let (y, m, d) = (h.date / 10_000, h.date / 100 % 100, h.date % 100);
            let part = |n: u32, w: usize| {
                if n == 0 {
                    "?".repeat(w)
                } else {
                    format!("{n:0w$}")
                }
            };
            pgn.push_str(&format!(
                "[Date \"{}.{}.{}\"]\n",
                part(y, 4),
                part(m, 2),
                part(d, 2)
            ));
        }
        for (tag, elo) in [("WhiteElo", h.white_elo), ("BlackElo", h.black_elo)] {
            if let Some(e) = elo {
                pgn.push_str(&format!("[{tag} \"{e}\"]\n"));
            }
        }
        if let Some(eco) = &h.eco {
            pgn.push_str(&format!("[ECO \"{eco}\"]\n"));
        }
        if g.start.to_fen() != Position::STARTPOS_FEN {
            pgn.push_str(&format!("[SetUp \"1\"]\n[FEN \"{}\"]\n", g.start.to_fen()));
        }
        pgn.push('\n');
        let mut pos = g.start.clone();
        for &m in &g.moves {
            if pos.turn() == Color::White {
                pgn.push_str(&format!("{}. ", pos.fullmoves()));
            }
            pgn.push_str(&pos.san(m));
            pgn.push(' ');
            pos.play(m);
        }
        pgn.push_str(h.result.as_pgn());
        pgn.push_str("\n\n");
        headers.push(h);
    }
    let options = ImportOptions {
        skip_duplicates: false,
        ..ImportOptions::default()
    };
    let stats = db
        .import_pgn_bytes(pgn.as_bytes(), &options, &mut |_| {})
        .unwrap();
    assert_eq!(stats.games, 1500);

    let needles = [
        "a",
        "an",
        "e",
        "Larsen",
        "larsen, kofi",
        "Sato, Anna",
        "müller",
        "MÜLLER",
        "zoë",
        "x",
        "%",
        "Zürich",
        "cup",
        "köln",
        "OSLO",
    ];
    let has = |hay: &str, needle: &str| hay.to_lowercase().contains(&needle.trim().to_lowercase());
    let matches = |q: &Query, h: &Header| {
        let year = (h.date / 10_000) as u16;
        q.white.as_deref().is_none_or(|n| has(&h.white, n))
            && q.black.as_deref().is_none_or(|n| has(&h.black, n))
            && q.player
                .as_deref()
                .is_none_or(|n| has(&h.white, n) || has(&h.black, n))
            && q.event.as_deref().is_none_or(|n| has(h.event, n))
            && q.site.as_deref().is_none_or(|n| has(h.site, n))
            && q.result.is_none_or(|r| h.result == r)
            && q.min_elo.is_none_or(|e| {
                h.white_elo.is_some_and(|w| w >= e) && h.black_elo.is_some_and(|b| b >= e)
            })
            && q.year_from.is_none_or(|y| year >= y)
            && q.year_to.is_none_or(|y| year >= 1 && year <= y)
            && q.eco.as_deref().is_none_or(|p| {
                h.eco
                    .as_deref()
                    .is_some_and(|e| e.to_lowercase().starts_with(&p.trim().to_lowercase()))
            })
    };
    let expected = |q: &Query| -> Vec<u32> {
        (1..=headers.len() as u32)
            .filter(|&id| matches(q, &headers[id as usize - 1]))
            .collect()
    };
    let years = [0, 1, 1990, 2001, 2010, 2025, 2030];
    let pick = |rng: &mut Rng, p: usize| rng.below(10) < p;
    let start_material: Material = "KQRRBBNNPPPPPPPPkqrrbbnnpppppppp".parse().unwrap();
    for round in 0..600 {
        let mut q = Query::default();
        let needle =
            |rng: &mut Rng, p| pick(rng, p).then(|| needles[rng.below(needles.len())].to_owned());
        q.white = needle(&mut rng, 2);
        q.black = needle(&mut rng, 1);
        q.player = needle(&mut rng, 2);
        q.event = needle(&mut rng, 1);
        q.site = needle(&mut rng, 1);
        q.eco = pick(&mut rng, 2).then(|| {
            [
                "A", "b1", "C0", "E99", "Z", "B9", "b90", "B90a", "x", "c", "E99/", " e",
            ][rng.below(12)]
            .to_owned()
        });
        q.result = pick(&mut rng, 3).then(|| results[rng.below(4)]);
        q.min_elo = pick(&mut rng, 3).then(|| [0, 1, 1500, 2000, 2400, 2700][rng.below(6)]);
        q.year_from = pick(&mut rng, 4).then(|| years[rng.below(years.len())]);
        q.year_to = pick(&mut rng, 4).then(|| years[rng.below(years.len())]);
        q.limit = pick(&mut rng, 3).then(|| rng.below(10));
        // Every match, whatever the limit.
        let want = expected(&q);
        let shown = want.len().min(q.limit.unwrap_or(usize::MAX));
        let found = db.search(&q).unwrap();
        assert_eq!(found.total, want.len(), "round {round}: {q:?}");
        assert_eq!(found.ids, &want[..shown], "round {round}: {q:?}");

        // With a position (from the index, or replayed when the index has
        // none) or material: what those find alone, filtered the same way.
        let g = &games[rng.below(games.len())];
        let mut pos = g.start.clone();
        for &m in g.moves.iter().take(rng.below(4)) {
            pos.play(m);
        }
        let only = |q: Query| db.search(&q).unwrap().ids;
        let with_position = Query {
            position: Some(pos.clone()),
            limit: None,
            ..q.clone()
        };
        let alone = only(Query {
            position: Some(pos),
            ..Query::default()
        });
        let filtered = |alone: Vec<u32>| -> Vec<u32> {
            alone
                .into_iter()
                .filter(|id| want.binary_search(id).is_ok())
                .collect()
        };
        assert_eq!(
            only(with_position),
            filtered(alone),
            "round {round}: position and {q:?}"
        );
        if round % 10 == 0 {
            let with_material = Query {
                material: Some(start_material),
                limit: None,
                ..q.clone()
            };
            let alone = only(Query {
                material: Some(start_material),
                ..Query::default()
            });
            assert_eq!(
                only(with_material),
                filtered(alone),
                "round {round}: material and {q:?}"
            );
        }
    }

    // Games another process added since the records were loaded are found
    // all the same (by SQL, until the records catch up).
    {
        let mut other = Database::open(&dir).unwrap();
        let late = "[White \"Late, Comer\"]\n[Date \"2031.01.01\"]\n[WhiteElo \"2900\"]\n\
                    [BlackElo \"2900\"]\n[Result \"1-0\"]\n\n1. e4 1-0\n";
        import(&mut other, late.as_bytes());
    }
    let late = Query {
        year_from: Some(2031),
        min_elo: Some(2800),
        ..Query::default()
    };
    assert_eq!(ids(&db, late), vec![1501]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn records_of_earlier_versions_are_rebuilt_with_eco_codes() {
    // Databases made before ECO codes were kept in memory have 8-byte
    // records in `meta.bin`; opening one builds `meta2.bin` from the games.
    let dir = temp_db("old-records");
    {
        let mut db = Database::open(&dir).unwrap();
        let pgn = "[White \"A\"]\n[ECO \"B90\"]\n[WhiteElo \"2700\"]\n[BlackElo \"2650\"]\n[Result \"1-0\"]\n\n1. e4 c5 1-0\n\n\
                   [White \"B\"]\n[ECO \"C42\"]\n[Result \"0-1\"]\n\n1. e4 e5 0-1\n\n\
                   [White \"C\"]\n[ECO \"B9\"]\n[WhiteElo \"2700\"]\n[BlackElo \"2700\"]\n[Result \"*\"]\n\n1. d4 *\n";
        import(&mut db, pgn.as_bytes());
    }
    std::fs::remove_file(dir.join("meta2.bin")).unwrap();
    std::fs::write(dir.join("meta.bin"), [0u8; 24]).unwrap();
    let db = Database::open(&dir).unwrap();
    assert!(!dir.join("meta.bin").exists());
    assert_eq!(std::fs::metadata(dir.join("meta2.bin")).unwrap().len(), 30);
    let eco = |prefix: &str, min_elo: Option<u16>| {
        ids(
            &db,
            Query {
                eco: Some(prefix.into()),
                min_elo,
                ..Query::default()
            },
        )
    };
    assert_eq!(eco("B9", None), vec![1, 3]);
    assert_eq!(eco("b90", None), vec![1]);
    assert_eq!(eco("C", None), vec![2]);
    assert_eq!(eco("B", Some(2600)), vec![1, 3]);
    assert_eq!(eco("B", Some(2680)), vec![3]);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn positions_reached_after_the_first_plies_are_found_through_the_index() {
    // Knights out and back return to the start every four plies, so the
    // same position comes early in one game and late in another.
    let dir = temp_db("late");
    let mut db = Database::open(&dir).unwrap();
    let shuffle = "Nf3 Nf6 Ng1 Ng8 ".repeat(11);
    let games = [
        // 1: e4 e5 at plies 1-2, then shuffling into the late plies.
        format!("e4 e5 {}Ke2", "Nf3 Nf6 Ng1 Ng8 ".repeat(12)),
        // 2: e4 e5 only after 44 plies of shuffling, then Nf3.
        format!("{shuffle}e4 e5 Nf3"),
        // 3: same pawns and material as after e4 e5, but the knight is on
        // f3 first: never the position itself, only its late key.
        format!("{shuffle}Nf3 e5 e4"),
        // 4: e4 e5 late, and the game ends there.
        format!("{shuffle}e4 e5"),
        // 5: neither.
        format!("{shuffle}d4 d5"),
    ];
    let mut pgn = String::new();
    for (i, moves) in games.iter().enumerate() {
        pgn.push_str(&format!(
            "[White \"P{i}\"]\n[Result \"1-0\"]\n[WhiteElo \"{elo}\"]\n[BlackElo \"{elo}\"]\n\n{moves} 1-0\n\n",
            elo = 2000 + 100 * i
        ));
    }
    import(&mut db, pgn.as_bytes());
    assert_eq!(db.game_count(), 5);

    let mut target = Position::startpos();
    for san in ["e4", "e5"] {
        let m = target.parse_san(san).unwrap();
        target.play(m);
    }
    let found = db
        .search(&Query {
            position: Some(target.clone()),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(found.method, SearchMethod::PositionIndex);
    assert_eq!(found.ids, vec![1, 2, 4]);
    let deep = db
        .search(&Query {
            position: Some(target.clone()),
            deep: true,
            ..Query::default()
        })
        .unwrap();
    assert_eq!(deep.ids, found.ids);
    // Header filters apply to the games found late as well.
    let rated = db
        .search(&Query {
            position: Some(target.clone()),
            min_elo: Some(2150),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(rated.ids, vec![4]);
    let named = db
        .search(&Query {
            position: Some(target.clone()),
            white: Some("P1".into()),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(named.ids, vec![2]);

    // The tree counts each game once, with the move from its first visit.
    let tree = db.tree(&target, false).unwrap();
    assert_eq!(tree.source, TreeSource::Index);
    assert_eq!((tree.games, tree.ended_here), (3, 1));
    let moves: Vec<(&str, u64)> = tree
        .moves
        .iter()
        .map(|m| (m.san.as_str(), m.games))
        .collect();
    assert_eq!(moves, vec![("Nf3", 2)]);

    // A position no game reaches in its first plies: only game 5, at ply 46.
    let mut late = Position::startpos();
    for san in ["d4", "d5"] {
        let m = late.parse_san(san).unwrap();
        late.play(m);
    }
    let only_late = db
        .search(&Query {
            position: Some(late.clone()),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(only_late.ids, vec![5]);
    let tree = db.tree(&late, false).unwrap();
    assert_eq!((tree.games, tree.ended_here), (1, 1));

    // Rebuilt from the stored games, the index answers the same.
    db.rebuild_index().unwrap();
    let again = db
        .search(&Query {
            position: Some(target),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(again.ids, vec![1, 2, 4]);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_photo_or_a_letter_is_not_a_game() {
    let dir = std::env::temp_dir().join(format!("sq-db-noise-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut db = Database::open(&dir).unwrap();
    let mut add = |bytes: &[u8]| {
        db.import_pgn_bytes(bytes, &ImportOptions::default(), &mut |_| {})
            .unwrap()
            .games
    };
    assert_eq!(
        add(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR a b c 1x2 \xff\xfe"),
        0
    );
    assert_eq!(
        add(b"Dear Sir,\n\nthank you for 3 letters. See you at 1-0.\n"),
        0
    );
    // Random bytes have a tag or a move in them by chance.
    let mut x = 0x9E37_79B9_7F4A_7C15_u64;
    let mut noise: Vec<u8> = std::iter::repeat_with(|| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x >> 32) as u8
    })
    .take(8_000_000)
    .collect();
    noise.extend_from_slice(b"\x01[Q \"\"]\x02 e4 \x03 e5 \x04");
    assert_eq!(add(&noise), 0);
    // Moves without tags are a game, and so are tags without moves.
    assert_eq!(add(b"1. e4 e5 *"), 1);
    assert_eq!(add(b"[Opening \"English\"]\n\n1. c4 *\n"), 1);
    assert_eq!(add(b"[White \"A\"]\n[Black \"B\"]\n\n1-0\n"), 1);
    std::fs::remove_dir_all(&dir).unwrap();
}
