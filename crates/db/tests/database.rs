//! End-to-end database behaviour on a small PGN collection.

use sq_db::{Database, GameResult, ImportOptions, Material, Query, SearchMethod, TreeSource};
use sq_rules::Position;

const PGN: &str = r#"[Event "Club Ch"]
[Site "Here"]
[Date "2021.03.04"]
[Round "1"]
[White "Carlsen,Magnus"]
[Black "Doe, Jane"]
[Result "1-0"]
[WhiteElo "2850"]
[BlackElo "2100"]
[ECO "C60"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 1-0

[Event "Club Ch"]
[Site "Here"]
[Date "2021.03.05"]
[White "Doe, Jane"]
[Black "Carlsen, Magnus"]
[Result "0-1"]
[WhiteElo "2100"]
[BlackElo "2850"]

1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 {Nimzo} 4. e3 (4. Qc2 O-O) 4... O-O 0-1

[Event "Rapid"]
[Date "2022.??.??"]
[White "Roe, Rick"]
[Black "Doe, Jane"]
[Result "1/2-1/2"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 1/2-1/2

[Event "Club Ch"]
[Site "Here"]
[Date "2021.03.04"]
[Round "1"]
[White "Carlsen, Magnus"]
[Black "Doe, Jane"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 1-0

[Event "Broken"]
[White "X"]
[Black "Y"]
[Result "*"]

1. e4 e5 2. Ke3 Nc6 *

[Event "Endgame"]
[White "A"]
[Black "B"]
[SetUp "1"]
[FEN "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1"]
[Result "1/2-1/2"]

1. Kd3 Kd5 2. e4+ Ke5 3. Ke3 Ke6 4. Kf4 Kf6 5. e5+ Ke6 6. Ke4 Ke7 7. Kf5 Kf7 8. e6+ Ke7 9. Ke5 Ke8 10. Kf6 Kf8 11. e7+ Ke8 12. Ke6 1/2-1/2
"#;

fn temp_db(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("sq-db-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn play(moves: &str) -> Position {
    let mut pos = Position::startpos();
    for san in moves.split_whitespace() {
        let m = pos.parse_san(san).unwrap();
        pos.play(m);
    }
    pos
}

#[test]
fn import_search_tree_and_reopen() {
    let dir = temp_db("main");
    let mut db = Database::open(&dir).unwrap();
    let stats = db
        .import_pgn_bytes(PGN.as_bytes(), &ImportOptions::default(), &mut |_| {})
        .unwrap();
    assert_eq!(stats.games, 5, "{stats:?}");
    assert_eq!(stats.duplicates, 1);
    assert_eq!(stats.with_errors, 1);

    // Names are normalised, so "Carlsen,Magnus" and "Carlsen, Magnus" match.
    let r = db
        .search(&Query {
            player: Some("carlsen".into()),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(r.method, SearchMethod::Headers);
    assert_eq!(r.ids, vec![1, 2]);
    let r = db
        .search(&Query {
            white: Some("Doe".into()),
            result: Some(GameResult::BlackWins),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(r.ids, vec![2]);
    let r = db
        .search(&Query {
            year_from: Some(2022),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(r.ids, vec![3]);

    // Position after 1.e4 e5 2.Nf3 Nc6 3.Bb5: index and scan agree.
    let ruy = play("e4 e5 Nf3 Nc6 Bb5");
    let indexed = db
        .search(&Query {
            position: Some(ruy.clone()),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(indexed.method, SearchMethod::PositionIndex);
    let scanned = db
        .search(&Query {
            position: Some(ruy.clone()),
            deep: true,
            ..Query::default()
        })
        .unwrap();
    assert_eq!(scanned.method, SearchMethod::Scan);
    assert_eq!(indexed.ids, vec![1, 3]);
    assert_eq!(scanned.ids, indexed.ids);

    // Opening tree from the start position.
    let tree = db.tree(&Position::startpos(), false).unwrap();
    assert_eq!(tree.source, TreeSource::Index);
    assert_eq!(tree.games, 4);
    let e4 = tree.moves.iter().find(|m| m.san == "e4").unwrap();
    assert_eq!(
        (e4.games, e4.white_wins, e4.draws, e4.black_wins),
        (3, 1, 1, 0)
    );
    let d4 = tree.moves.iter().find(|m| m.san == "d4").unwrap();
    assert_eq!(d4.black_wins, 1);
    assert_eq!(d4.avg_elo(), Some(2100));

    // Tree after 3.Bb5: a6 once, Nf6 once.
    let tree = db.tree(&ruy, false).unwrap();
    let mut sans: Vec<_> = tree
        .moves
        .iter()
        .map(|m| (m.san.as_str(), m.games))
        .collect();
    sans.sort();
    assert_eq!(sans, vec![("Nf6", 1), ("a6", 1)]);

    // Material search finds the pawn ending (K+P v K) by replay.
    let m: Material = "KPk".parse().unwrap();
    let r = db
        .search(&Query {
            material: Some(m),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(r.method, SearchMethod::Scan);
    assert_eq!(r.ids, vec![5]);

    // Game retrieval.
    let g = db.game(1).unwrap();
    assert_eq!(g.white, "Carlsen, Magnus");
    assert_eq!(g.moves.len(), 10);
    assert_eq!(g.white_elo, Some(2850));
    let pgn = g.to_pgn();
    assert!(pgn.contains("[White \"Carlsen, Magnus\"]"), "{pgn}");
    assert!(pgn.contains("5. O-O Be7 1-0"), "{pgn}");
    let annotated = db.game(2).unwrap();
    assert!(
        annotated
            .annotated_pgn
            .as_deref()
            .unwrap()
            .contains("{Nimzo}")
    );
    let broken = db.game(4).unwrap();
    assert!(broken.truncated);
    assert_eq!(broken.moves.len(), 2);
    let ending = db.game(5).unwrap();
    assert!(ending.custom_start);
    assert_eq!(ending.moves.len(), 23);
    assert!(
        ending
            .to_pgn()
            .contains("[FEN \"8/8/4k3/8/8/4K3/4P3/8 w - - 0 1\"]")
    );

    // Re-importing the same file adds nothing.
    let again = db
        .import_pgn_bytes(PGN.as_bytes(), &ImportOptions::default(), &mut |_| {})
        .unwrap();
    assert_eq!(again.games, 0);
    assert_eq!(again.duplicates, 6);
    drop(db);

    // Reopen: caches load, and a lost index is rebuilt automatically.
    for entry in std::fs::read_dir(dir.join("positions")).unwrap() {
        std::fs::remove_file(entry.unwrap().path()).unwrap();
    }
    std::fs::remove_file(dir.join("meta2.bin")).unwrap();
    let db = Database::open(&dir).unwrap();
    assert_eq!(db.game_count(), 5);
    let tree = db.tree(&Position::startpos(), false).unwrap();
    assert_eq!(tree.games, 4);
    let stats = db.stats().unwrap();
    assert_eq!((stats.white_wins, stats.black_wins, stats.draws), (1, 1, 2));
    assert_eq!(stats.players, 7); // Carlsen, Doe, Roe, X, Y, A, B
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}

const MORE: &str = r#"[White "P"]
[Black "Q"]
[Result "1-0"]

1. c4 e5 2. Nc3 Nf6 3. g3 d5 1-0

[White "R"]
[Black "S"]
[Result "0-1"]

1. c4 c5 2. Nf3 Nc6 0-1
"#;

fn segment_files(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut files: Vec<_> = std::fs::read_dir(dir.join("positions"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "idx"))
        .collect();
    files.sort();
    files
}

fn indexed(db: &Database, moves: &str) -> Vec<u32> {
    let r = db
        .search(&Query {
            position: Some(play(moves)),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(r.method, SearchMethod::PositionIndex);
    r.ids
}

#[test]
fn the_index_mends_itself() {
    let dir = temp_db("mend");
    {
        let mut db = Database::open(&dir).unwrap();
        db.import_pgn_bytes(PGN.as_bytes(), &ImportOptions::default(), &mut |_| {})
            .unwrap();
        db.import_pgn_bytes(MORE.as_bytes(), &ImportOptions::default(), &mut |_| {})
            .unwrap();
    }
    let ruy = "e4 e5 Nf3 Nc6 Bb5";
    let english = "c4";
    let files = segment_files(&dir);
    assert_eq!(files.len(), 2, "{files:?}");

    // The first segment goes missing (as after an interrupted rebuild):
    // its games are indexed again rather than left out.
    std::fs::remove_file(&files[0]).unwrap();
    {
        let db = Database::open(&dir).unwrap();
        assert_eq!(indexed(&db, ruy), vec![1, 3]);
        assert_eq!(indexed(&db, english), vec![6, 7]);
    }

    // A damaged segment is dropped and rebuilt instead of stopping the
    // database from opening.
    let files = segment_files(&dir);
    std::fs::write(&files[0], b"not an index at all").unwrap();
    {
        let db = Database::open(&dir).unwrap();
        assert_eq!(indexed(&db, ruy), vec![1, 3]);
        assert_eq!(indexed(&db, english), vec![6, 7]);
    }

    // A stray copy overlapping the others would count games twice in the
    // opening tree; it is removed.
    let files = segment_files(&dir);
    let stray = dir.join("positions").join("999999.idx");
    std::fs::copy(&files[0], &stray).unwrap();
    {
        let db = Database::open(&dir).unwrap();
        assert_eq!(db.tree(&Position::startpos(), false).unwrap().games, 6);
        assert!(!stray.exists());
    }

    // Rebuilding leaves one complete index and no old files.
    {
        let mut db = Database::open(&dir).unwrap();
        let before = segment_files(&dir);
        db.rebuild_index().unwrap();
        let after = segment_files(&dir);
        assert!(after.iter().all(|f| !before.contains(f)), "{after:?}");
        assert_eq!(indexed(&db, ruy), vec![1, 3]);
        assert_eq!(indexed(&db, english), vec![6, 7]);
        assert_eq!(db.tree(&Position::startpos(), false).unwrap().games, 6);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn games_sort_by_rating_date_and_length() {
    use sq_db::SortBy;

    let dir = temp_db("sort");
    let mut db = Database::open(&dir).unwrap();
    db.import_pgn_bytes(PGN.as_bytes(), &ImportOptions::default(), &mut |_| {})
        .unwrap();
    let all = db.search(&Query::default()).unwrap().ids;
    let sorted = |by: SortBy, descending: bool| {
        let mut ids = all.clone();
        db.sort_ids(&mut ids, by, descending).unwrap();
        ids
    };

    // Games 1 and 2 are the only rated ones: they lead (tied, so in the
    // order they were added) when the highest ratings come first, and also
    // when the lowest do, because a game without a rating always goes last.
    for descending in [true, false] {
        let by_elo = sorted(SortBy::Elo, descending);
        assert_eq!(&by_elo[..2], &[1, 2], "descending: {descending}");
        assert_eq!(by_elo.len(), all.len());
    }
    // One side's rating on its own: White has 2850 in game 1 and 2100 in game 2.
    assert_eq!(sorted(SortBy::WhiteElo, true)[..2], [1, 2]);
    assert_eq!(sorted(SortBy::BlackElo, true)[..2], [2, 1]);
    assert_eq!(sorted(SortBy::WhiteElo, false)[..2], [2, 1]);

    // The 2022 game has no month or day but still sorts as 2022, after
    // the 2021 games; ascending puts the oldest first.
    let by_date = sorted(SortBy::Date, false);
    assert_eq!(&by_date[..2], &[1, 2]);
    assert!(by_date.iter().position(|&i| i == 3) > by_date.iter().position(|&i| i == 2));
    assert_eq!(sorted(SortBy::Date, true)[..2], [3, 2]);

    // The longest game (the endgame) leads when the longest come first.
    let longest = *sorted(SortBy::Moves, true).first().unwrap();
    let plies = |id: u32| db.headers(&[id]).unwrap()[0].plies;
    assert!(all.iter().all(|&i| plies(i) <= plies(longest)));
    assert_eq!(
        sorted(SortBy::Moves, false).first().map(|&i| plies(i)),
        all.iter().map(|&i| plies(i)).min()
    );

    // Names sort without regard to case; the default order leaves ids alone, and can run backwards.
    let by_white = sorted(SortBy::White, false);
    let first_white = db.headers(&[by_white[0]]).unwrap()[0].white.clone();
    assert!(first_white.starts_with('A'), "{first_white}");
    assert_eq!(sorted(SortBy::Id, false), all);
    assert_eq!(
        sorted(SortBy::Id, true),
        all.iter().rev().copied().collect::<Vec<_>>()
    );
    assert!("rating".parse::<SortBy>().is_ok());
    assert!("nonsense".parse::<SortBy>().is_err());
    std::fs::remove_dir_all(&dir).unwrap();
}
