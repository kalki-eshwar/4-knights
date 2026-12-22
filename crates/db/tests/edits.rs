//! Deleting, restoring and editing stored games.

use sq_db::{
    Database, GameDetails, GameResult, ImportOptions, Material, Query, SortBy, normalize_name,
};
use sq_rules::Position;

const PGN: &str = r#"[Event "Club Ch"]
[Site "Here"]
[Date "2021.03.04"]
[White "Carlsen, Magnus"]
[Black "Doe, Jane"]
[Result "1-0"]
[WhiteElo "2850"]
[BlackElo "2100"]
[ECO "C60"]
[TimeControl "300+3"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0

[Event "Club Ch"]
[Site "Here"]
[Date "2021.03.05"]
[White "Doe, Jane"]
[Black "Carlsen, Magnus"]
[Result "0-1"]
[Annotator "Says \"hi\""]

1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 {Nimzo} 4. e3 (4. Qc2 O-O) 4... O-O 0-1

[Event "Rapid"]
[Date "2022.??.??"]
[White "Roe, Rick"]
[Black "Doe, Jane"]
[Result "1/2-1/2"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 1/2-1/2

[Event "Broken"]
[White "X"]
[Black "Y"]
[Result "*"]

1. e4 e5 2. Ke3 Nc6 *
"#;

struct Dir(std::path::PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open(name: &str) -> (Dir, Database) {
    let dir = std::env::temp_dir().join(format!("sq-db-edits-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut db = Database::open(&dir).unwrap();
    import(&mut db, PGN);
    (Dir(dir), db)
}

fn import(db: &mut Database, pgn: &str) -> (u64, u64) {
    let s = db
        .import_pgn_bytes(pgn.as_bytes(), &ImportOptions::default(), &mut |_| {})
        .unwrap();
    (s.games, s.duplicates)
}

fn after(moves: &str) -> Position {
    let mut pos = Position::startpos();
    for san in moves.split_whitespace() {
        let m = pos.parse_san(san).unwrap();
        pos.play(m);
    }
    pos
}

/// The games every way of looking at the database finds.
fn found(db: &Database) -> Vec<u32> {
    let all = db.search(&Query::default()).unwrap();
    assert_eq!(all.total, all.ids.len());
    let ids = all.ids;
    let n = ids.len() as u64;
    assert_eq!(db.game_count(), n);
    assert_eq!(db.stats().unwrap().games, n);
    let count = |q: &Query| db.search(q).unwrap().total as u64;
    let start = Position::startpos();
    let at_start = Query {
        position: Some(start.clone()),
        ..Query::default()
    };
    assert_eq!(count(&at_start), n);
    let deep = Query {
        deep: true,
        ..at_start
    };
    assert_eq!(count(&deep), n);
    let material = Query {
        material: Some(Material::of(&start)),
        ..Query::default()
    };
    assert_eq!(count(&material), n);
    assert_eq!(db.tree(&start, false).unwrap().games, n);
    let mut seen = db
        .map_games(&Query::default(), |id, _, _| Some(id))
        .unwrap();
    seen.sort_unstable();
    assert_eq!(seen, ids);
    let every: Vec<u32> = (1..=db.last_game_id()).collect();
    assert_eq!(db.headers(&every).unwrap().len() as u64, n);
    assert_eq!(
        every.iter().filter(|&&id| db.game(id).is_ok()).count() as u64,
        n
    );
    ids
}

fn player(name: &str) -> Query {
    Query {
        player: Some(name.into()),
        ..Query::default()
    }
}

#[test]
fn deleted_games_are_gone_everywhere_until_restored() {
    let (dir, mut db) = open("delete");
    assert_eq!(found(&db), [1, 2, 3, 4]);
    assert_eq!(db.delete_games(&[2, 2, 99, 0]).unwrap(), [2]);
    assert_eq!(found(&db), [1, 3, 4]);
    // An unusual ECO prefix is answered by SQL, names by their index.
    assert_eq!(db.search(&player("carlsen")).unwrap().ids, [1]);
    let nimzo = Query {
        position: Some(after("d4 Nf6 c4 e6 Nc3 Bb4")),
        ..Query::default()
    };
    assert_eq!(db.search(&nimzo).unwrap().total, 0);
    assert_eq!(db.deleted_games(), [2]);
    // Nothing left to delete a second time.
    assert!(db.delete_games(&[2]).unwrap().is_empty());
    drop(db);
    let mut db = Database::open(&dir.0).unwrap();
    assert_eq!(found(&db), [1, 3, 4]);
    // Also once the summary records are built again from the games.
    std::fs::remove_file(dir.0.join("meta2.bin")).unwrap();
    drop(db);
    db = Database::open(&dir.0).unwrap();
    assert_eq!(found(&db), [1, 3, 4]);
    db.rebuild_index().unwrap();
    assert_eq!(found(&db), [1, 3, 4]);
    assert_eq!(db.restore_games(&[1, 2]).unwrap(), [2]);
    assert_eq!(found(&db), [1, 2, 3, 4]);
    assert_eq!(db.search(&nimzo).unwrap().ids, [2]);
    assert!(db.game(2).unwrap().to_pgn().contains("{Nimzo}"));
}

#[test]
fn a_deleted_game_can_be_imported_again_but_a_sync_leaves_it_out() {
    let (_dir, mut db) = open("again");
    db.delete_games(&[1]).unwrap();
    let sync = ImportOptions {
        skip_deleted: true,
        ..ImportOptions::default()
    };
    let s = db
        .import_pgn_bytes(PGN.as_bytes(), &sync, &mut |_| {})
        .unwrap();
    assert_eq!((s.games, s.duplicates), (0, 4));
    assert_eq!(import(&mut db, PGN), (1, 3));
    // Its number is not used again.
    assert_eq!(found(&db), [2, 3, 4, 5]);
    // All of them deleted: an empty database.
    db.delete_games(&[2, 3, 4, 5]).unwrap();
    assert!(found(&db).is_empty());
}

#[test]
fn notes_are_saved_in_place_and_other_tags_kept() {
    let (dir, mut db) = open("notes");
    let pgn = "[Event \"Club Ch\"]\n[Site \"Here\"]\n[Date \"2021.03.04\"]\n[White \"Carlsen, Magnus\"]\n[Black \"Doe, Jane\"]\n[Result \"1-0\"]\n[WhiteElo \"2850\"]\n[ECO \"C60\"]\n\n1. e4 {Best by test} e5 2. Nf3 (2. f4 exf4) 2... Nc6 3. Bb5 a6 1-0\n";
    assert_eq!(db.update_game(1, pgn).unwrap(), 1);
    let g = db.game(1).unwrap();
    let text = g.to_pgn();
    assert!(text.contains("{Best by test}") && text.contains("(2. f4 exf4)"));
    assert!(text.contains("[TimeControl \"300+3\"]\n\n1. e4"), "{text}");
    assert_eq!(g.extra_tags, [("TimeControl".into(), "300+3".into())]);
    assert_eq!(g.black_elo, None);
    assert_eq!(db.stats().unwrap().annotated, 2);
    assert_eq!(found(&db), [1, 2, 3, 4]);
    // Without notes again, no text is kept for it.
    let plain = pgn
        .replace("{Best by test} ", "")
        .replace("(2. f4 exf4) 2... ", "");
    assert_eq!(db.update_game(1, &plain).unwrap(), 1);
    assert_eq!(db.game(1).unwrap().annotated_pgn, None);
    drop(db);
    let db = Database::open(&dir.0).unwrap();
    assert_eq!(db.stats().unwrap().annotated, 1);
}

#[test]
fn a_game_with_other_moves_gets_a_new_number() {
    let (dir, mut db) = open("moves");
    let pgn = db.game(2).unwrap().to_pgn().replace("4. e3", "4. a3");
    let id = db
        .update_game(2, &pgn.replace("4... O-O", "4... Bxc3+"))
        .unwrap();
    assert_eq!(id, 5);
    // The old version is not a game the user deleted.
    assert!(db.deleted_games().is_empty());
    assert!(db.restore_games(&[2]).unwrap().is_empty());
    assert_eq!(found(&db), [1, 3, 4, 5]);
    let samisch = Query {
        position: Some(after("d4 Nf6 c4 e6 Nc3 Bb4 a3 Bxc3+")),
        ..Query::default()
    };
    assert_eq!(db.search(&samisch).unwrap().ids, [5]);
    assert!(db.game(5).unwrap().to_pgn().contains("Says \\\"hi\\\""));
    drop(db);
    let mut db = Database::open(&dir.0).unwrap();
    assert_eq!(found(&db), [1, 3, 4, 5]);
    // Importing goes on after it.
    assert_eq!(
        import(&mut db, "[White \"N\"]\n[Black \"M\"]\n\n1. c4 *\n"),
        (1, 0)
    );
    assert_eq!(found(&db), [1, 3, 4, 5, 6]);
}

#[test]
fn text_that_is_not_one_readable_game_changes_nothing() {
    let (_dir, mut db) = open("refused");
    let before = db.game(1).unwrap().to_pgn();
    for bad in ["", PGN, "[White \"A\"]\n\n1. e4 e5 2. Ke3 *\n"] {
        assert!(db.update_game(1, bad).is_err(), "{bad}");
    }
    // A game cut short keeps the text it has.
    assert!(db.update_game(4, "[White \"X\"]\n\n1. e4 e5 *\n").is_err());
    assert!(db.update_game(9, "1. e4 *").is_err());
    db.delete_games(&[3]).unwrap();
    assert!(db.update_game(3, "1. e4 *").is_err());
    assert_eq!(db.game(1).unwrap().to_pgn(), before);
    assert_eq!(found(&db), [1, 2, 4]);
}

#[test]
fn details_change_without_touching_moves_or_notes() {
    let (_dir, mut db) = open("details");
    for id in [1, 2, 4] {
        let old = db.game(id).unwrap();
        let details = GameDetails {
            white: "New,Name".into(),
            black: "Quote \"Q\" \\ back".into(),
            white_elo: Some(1500),
            event: "Other".into(),
            date: "2019.12.??".into(),
            round: Some("3.1".into()),
            result: GameResult::Draw,
            eco: Some("B90".into()),
            ..GameDetails::default()
        };
        db.update_details(id, details).unwrap();
        let g = db.game(id).unwrap();
        assert_eq!(g.white, normalize_name("New,Name"));
        assert_eq!(g.black, "Quote \"Q\" \\ back");
        assert_eq!((g.white_elo, g.black_elo), (Some(1500), None));
        assert_eq!((g.date, g.site.as_str()), (20191200, "?"));
        assert_eq!(
            (g.result, g.eco.as_deref()),
            (GameResult::Draw, Some("B90"))
        );
        assert_eq!((&g.moves, g.truncated), (&old.moves, old.truncated));
        assert_eq!(g.extra_tags, old.extra_tags);
        assert_eq!(g.annotated_pgn.is_some(), old.annotated_pgn.is_some());
        let read = sq_pgn::read_games(&g.to_pgn());
        assert_eq!(read.len(), 1);
        assert_eq!(read[0].tag("Result"), Some("1/2-1/2"));
        assert!(g.to_pgn().trim_end().ends_with("1/2-1/2"));
    }
    let two = db.game(2).unwrap().to_pgn();
    assert!(two.contains("3. Nc3 Bb4 {Nimzo} 4. e3 (4. Qc2 O-O) 4... O-O"));
    assert!(db.game(4).unwrap().to_pgn().contains("2. Ke3 Nc6"));
    // Searches and orders see the new details at once.
    assert_eq!(db.search(&player("new, name")).unwrap().ids, [1, 2, 4]);
    let y2019 = Query {
        year_to: Some(2019),
        ..Query::default()
    };
    assert_eq!(db.search(&y2019).unwrap().ids, [1, 2, 4]);
    let mut ids = found(&db);
    db.sort_ids(&mut ids, SortBy::Date, false).unwrap();
    assert_eq!(ids, [1, 2, 4, 3]);
}

#[test]
fn another_program_sees_the_change_and_a_crash_part_way_is_repaired() {
    let (dir, mut db) = open("shared");
    let mut other = Database::open(&dir.0).unwrap();
    db.delete_games(&[1]).unwrap();
    assert!(other.refresh().unwrap());
    assert_eq!(found(&other), [2, 3, 4]);
    assert!(!other.refresh().unwrap());
    // Each change starts from what the other made.
    other.delete_games(&[3]).unwrap();
    assert_eq!(db.delete_games(&[3, 4]).unwrap(), [4]);
    assert_eq!(found(&db), [2]);
    drop((db, other));
    // The change was stored but the records were not: the marker is there.
    let records = dir.0.join("meta2.bin");
    let mut bytes = std::fs::read(&records).unwrap();
    for r in bytes.chunks_mut(10) {
        r[1] &= !16;
    }
    std::fs::write(&records, bytes).unwrap();
    std::fs::write(dir.0.join("meta2.changing"), "").unwrap();
    let db = Database::open(&dir.0).unwrap();
    assert_eq!(found(&db), [2]);
    assert!(!dir.0.join("meta2.changing").exists());
}

#[test]
fn the_name_travels_with_the_folder() {
    let (dir, db) = open("name");
    assert_eq!(db.name().unwrap(), None);
    db.set_name(Some("Open games")).unwrap();
    db.set_role("lichess").unwrap();
    drop(db);
    let moved = Dir(dir.0.with_extension("moved"));
    std::fs::rename(&dir.0, &moved.0).unwrap();
    assert_eq!(Database::role_of(&moved.0).as_deref(), Some("lichess"));
    let db = Database::open_existing(&moved.0).unwrap();
    assert_eq!(db.name().unwrap().as_deref(), Some("Open games"));
    db.set_name(None).unwrap();
    assert_eq!(db.name().unwrap(), None);
    assert_eq!(found(&db).len(), 4);
}
