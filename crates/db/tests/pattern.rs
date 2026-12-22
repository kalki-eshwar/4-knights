//! Searching for kinds of positions, things that happen, and comments.

use sq_db::{Database, Event, Feature, ImportOptions, Pattern, Query};
use sq_rules::Square;

// 1: a smothered mate after a queen sacrifice. 2: a Greek gift that wins.
// 3: even trades. 4: an isolated queen's pawn (Black's), with comments.
// 5: a rook and pawn ending. 6: stalemate from a set position.
const PGN: &str = r#"[White "Smother"]
[Black "B"]
[Result "1-0"]
[FEN "r6k/6pp/8/6N1/8/1Q6/6PP/6K1 w - - 0 1"]

1. Nf7+ Kg8 2. Nh6+ Kh8 3. Qg8+ Rxg8 4. Nf7# 1-0

[White "Greek"]
[Black "Gift"]
[Result "1-0"]

1. e4 e6 2. d4 d5 3. Nc3 Nf6 4. e5 Nfd7 5. Nf3 Be7 6. Bd3 O-O 7. Bxh7+ Kxh7 8. Ng5+ Kg8 9. Qh5 Bxg5 10. Bxg5 f6 1-0

[White "Even"]
[Black "Trades"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nf6 3. Nxe5 d6 4. Nf3 Nxe4 5. d3 Nf6 6. Qe2+ Qe7 7. Qxe7+ Bxe7 8. Nc3 O-O 1-0

[White "Tarrasch"]
[Black "Iqp"]
[Result "1/2-1/2"]

1. d4 d5 2. c4 e6 3. Nc3 c5 {The  Tarrasch
defence [%clk 0:01:00] is sound.} 4. cxd5 exd5 5. dxc5 Bxc5 6. e3 Nf6 1/2-1/2

[White "Rook"]
[Black "Ending"]
[Result "0-1"]
[FEN "8/5k2/6p1/1r6/6P1/5K2/R7/8 b - - 0 40"]

40... Kf6 41. Ra6+ Kg5 42. Ra7 0-1

[White "Stale"]
[Black "Mate"]
[Result "1/2-1/2"]
[FEN "7k/8/5KQ1/8/8/8/8/8 w - - 0 1"]

1. Qe8+ Kh7 2. Qe7+ Kh8 3. Qf7 1/2-1/2
"#;

struct Dir(std::path::PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn import(db: &mut Database, pgn: &str) -> (u64, u64) {
    let s = db
        .import_pgn_bytes(pgn.as_bytes(), &ImportOptions::default(), &mut |_| {})
        .unwrap();
    (s.games, s.duplicates)
}

fn open(name: &str) -> (Dir, Database) {
    let dir = std::env::temp_dir().join(format!("sq-db-pattern-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut db = Database::open(&dir).unwrap();
    import(&mut db, PGN);
    assert_eq!(db.game_count(), 6);
    (Dir(dir), db)
}

fn find(db: &Database, pattern: Pattern) -> Vec<u32> {
    let q = Query {
        pattern: Some(pattern),
        ..Query::default()
    };
    db.search(&q).unwrap().ids
}
fn on(squares: &[(&str, &str)]) -> Pattern {
    Pattern {
        squares: squares
            .iter()
            .map(|(s, p)| (Square::parse(s).unwrap(), (*p).to_owned()))
            .collect(),
        ..Pattern::default()
    }
}
fn event(e: Event) -> Pattern {
    Pattern {
        events: vec![e],
        ..Pattern::default()
    }
}
fn feature(f: Feature) -> Pattern {
    Pattern {
        features: vec![f],
        ..Pattern::default()
    }
}

#[test]
fn pieces_on_squares() {
    let (_d, db) = open("squares");
    assert_eq!(find(&db, on(&[("h7", "B")])), [2]);
    // Empty squares, and one of several pieces.
    assert_eq!(find(&db, on(&[("d2", "."), ("e4", "P"), ("e2", ".")])), [2]);
    assert_eq!(find(&db, on(&[("c5", "bp")])), [4]);
    assert_eq!(find(&db, on(&[("c5", "-"), ("d5", "+")])), [4]);
    // Black's bishop on c5 is White's on c4 with the colours exchanged,
    // and Black's on f5 or White's on f4 mirrored.
    let c4 = on(&[("c4", "B")]);
    assert!(find(&db, c4.clone()).is_empty());
    let swapped = Pattern {
        either_color: true,
        ..c4
    };
    assert_eq!(find(&db, swapped), [4]);
    let f4 = Pattern {
        mirrored: true,
        either_color: true,
        ..on(&[("f4", "B")])
    };
    assert_eq!(find(&db, f4), [4]);
    assert!(
        db.search(&Query {
            pattern: Some(on(&[("c4", "x")])),
            ..Query::default()
        })
        .is_err()
    );
}

#[test]
fn material_ranges_and_balance() {
    let (_d, db) = open("material");
    let mut rooks = Pattern::default();
    for side in &mut rooks.material {
        side[sq_rules::Role::Rook.index()] = Some((1, 1));
        side[sq_rules::Role::Queen.index()] = Some((0, 0));
        side[sq_rules::Role::Knight.index()] = Some((0, 0));
        side[sq_rules::Role::Bishop.index()] = Some((0, 0));
    }
    assert_eq!(find(&db, rooks.clone()), [5]);
    // Five positions: the one it began with and one after each move.
    assert_eq!(
        find(
            &db,
            Pattern {
                lasting: 5,
                ..rooks.clone()
            }
        ),
        [5]
    );
    assert!(
        find(
            &db,
            Pattern {
                lasting: 6,
                ..rooks.clone()
            }
        )
        .is_empty()
    );
    assert!(
        find(
            &db,
            Pattern {
                moves: (None, Some(39)),
                ..rooks.clone()
            }
        )
        .is_empty()
    );
    assert_eq!(
        find(
            &db,
            Pattern {
                moves: (Some(41), None),
                ..rooks
            }
        ),
        [5]
    );
    let queen_up = Pattern {
        // Longer than an exchange of queens takes.
        lasting: 3,
        balance: Some((9, 9)),
        ..Pattern::default()
    };
    assert_eq!(find(&db, queen_up.clone()), [6]);
    let down = Pattern {
        lasting: 3,
        balance: Some((-9, -9)),
        ..Pattern::default()
    };
    assert!(find(&db, down.clone()).is_empty());
    assert_eq!(
        find(
            &db,
            Pattern {
                either_color: true,
                ..down
            }
        ),
        [6]
    );
}

#[test]
fn features_and_events() {
    let (_d, db) = open("events");
    assert_eq!(find(&db, feature(Feature::IsolatedQueensPawn)), [4]);
    assert_eq!(find(&db, event(Event::Sacrifice)), [2]);
    assert_eq!(find(&db, event(Event::Checkmate)), [1]);
    assert_eq!(find(&db, event(Event::SmotheredMate)), [1]);
    assert_eq!(find(&db, event(Event::QueenSacrifice)), [1]);
    assert_eq!(find(&db, event(Event::Stalemate)), [6]);
    assert!(find(&db, event(Event::Underpromotion)).is_empty());
    let p = event(Event::SmotheredMate);
    assert_eq!(db.pattern_ply(1, &p).unwrap(), Some(7));
    assert_eq!(db.pattern_ply(2, &p).unwrap(), None);
    assert_eq!(db.pattern_ply(2, &on(&[("h7", "B")])).unwrap(), Some(13));
    // Both, in one game.
    let both = Pattern {
        events: vec![Event::Sacrifice],
        ..on(&[("h5", "Q")])
    };
    assert_eq!(find(&db, both), [2]);
    // Together with the other filters.
    let q = Query {
        pattern: Some(event(Event::Sacrifice)),
        white: Some("smother".into()),
        ..Query::default()
    };
    assert!(db.search(&q).unwrap().ids.is_empty());
}

#[test]
fn text_in_comments() {
    let (_d, mut db) = open("comments");
    let search = |db: &Database, text: &str| {
        let q = Query {
            comment: Some(text.into()),
            ..Query::default()
        };
        db.search(&q).unwrap().ids
    };
    assert_eq!(search(&db, "tarrasch DEFENCE is"), [4]);
    assert!(search(&db, "clk").is_empty());
    // A player's name or a move is not a comment.
    assert!(search(&db, "Iqp").is_empty());
    assert!(search(&db, "cxd5").is_empty());
    let annotated = Query {
        annotated: true,
        ..Query::default()
    };
    assert_eq!(db.search(&annotated).unwrap().ids, [4]);
    db.delete_games(&[4]).unwrap();
    assert!(search(&db, "tarrasch").is_empty());
    assert!(db.search(&annotated).unwrap().ids.is_empty());
}
