//! Tags and stars on games, and the lists of names.

use sq_db::{Database, ImportOptions, LabelUse, Marks, NameKind, Query, SortBy};

struct Dir(std::path::PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open(name: &str, pgn: &str) -> (Dir, Database) {
    let dir = std::env::temp_dir().join(format!("sq-db-marks-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut db = Database::open(&dir).unwrap();
    db.import_pgn_bytes(pgn.as_bytes(), &ImportOptions::default(), &mut |_| {})
        .unwrap();
    (Dir(dir), db)
}

const PGN: &str = r#"[White "Carlsen, Magnus"]
[Black "Doe, J"]
[Event "Open"]
[Site "Oslo"]
[Date "2020.01.02"]
[Round "2.10"]
[WhiteElo "2850"]
[BlackElo "2650"]
[Result "1-0"]

1. e4 e5 1-0

[White "Doe, J"]
[Black "Carlsen, M"]
[Event "Open Masters"]
[Site "Bergen"]
[Date "2022.01.02"]
[Round "2.9"]
[Result "0-1"]

1. d4 {Solid} d5 0-1

[White "Roe, R"]
[Black "Carlsen, Magnus"]
[Event "Open"]
[Site "?"]
[Round "10"]
[Result "1/2-1/2"]

1. c4 c5 1/2-1/2
"#;

fn s(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| (*x).to_string()).collect()
}
fn found(db: &Database, q: Query) -> Vec<u32> {
    db.search(&q).unwrap().ids
}
fn label(l: &str) -> Query {
    Query {
        label: Some(l.into()),
        ..Query::default()
    }
}

#[test]
fn games_are_found_by_their_marks_and_changes_undone() {
    let (_d, mut db) = open("find", PGN);
    db.mark_games(&[1, 2, 99], &s(&["Model game", " "]), &[], Some(4))
        .unwrap();
    // The spelling there is already is used, whatever the capitals.
    let undo = db
        .mark_games(&[2, 3], &s(&["model GAME", "Rook"]), &[], None)
        .unwrap();
    assert_eq!(undo.len(), 2);
    assert_eq!(found(&db, label("MODEL game")), [1, 2, 3]);
    assert_eq!(
        found(
            &db,
            Query {
                min_stars: Some(4),
                player: Some("Doe".into()),
                ..label("rook")
            }
        ),
        [2]
    );
    let h = &db.headers(&[3]).unwrap()[0];
    assert_eq!(h.marks.labels, ["Model game", "Rook"]);
    db.set_marks(&undo).unwrap();
    assert_eq!(found(&db, label("rook")), [0u32; 0]);
    assert_eq!(found(&db, label("model game")), [1, 2]);
    assert!(db.mark_games(&[1], &[], &[], Some(6)).is_err());

    let mut ids = vec![1, 2, 3];
    db.mark_games(&[2], &[], &[], Some(5)).unwrap();
    db.sort_ids(&mut ids, SortBy::Stars, true).unwrap();
    assert_eq!(ids, [2, 1, 3]);
    db.sort_ids(&mut ids, SortBy::Round, false).unwrap();
    assert_eq!(ids, [2, 1, 3]);
}

#[test]
fn marks_follow_the_game() {
    let (_d, mut db) = open("follow", PGN);
    db.mark_games(&[2], &s(&["A \"quoted\" tag", "B"]), &[], Some(3))
        .unwrap();
    // Other moves: the game is stored again under a new number.
    let new = db
        .update_game(2, "[White \"Doe, J\"]\n\n1. d4 d5 2. c4 *\n")
        .unwrap();
    assert_eq!(new, 4);
    let marks = Marks {
        stars: 3,
        labels: s(&["A \"quoted\" tag", "B"]),
    };
    assert_eq!(db.marks(&[2, 4]).unwrap()[&4], marks);
    // Deleted and brought back.
    db.delete_games(&[4]).unwrap();
    assert!(db.labels().unwrap().is_empty());
    db.restore_games(&[4]).unwrap();
    assert_eq!(db.labels().unwrap().len(), 2);
    // To another database and on to a third, changed on the way.
    let (_e, mut other) = open("follow-2", &db.marked_pgn(4).unwrap());
    assert_eq!(other.marks(&[1]).unwrap()[&1], marks);
    assert!(other.game(1).unwrap().extra_tags.is_empty());
    other.mark_games(&[1], &[], &s(&["b"]), Some(0)).unwrap();
    let text = other.marked_pgn(1).unwrap();
    let (_f, third) = open("follow-3", &text);
    assert_eq!(
        third.headers(&[1]).unwrap()[0].marks.labels,
        [marks.labels[0].clone()]
    );
}

#[test]
fn an_annotated_game_does_not_keep_old_marks_in_its_text() {
    let text = "[White \"A\"]\n[GameTags \"Old\"]\n[GameStars \"2\"]\n\n1. e4 {Good} e5 *\n";
    let (_d, mut db) = open("annotated", text);
    assert_eq!(db.marks(&[1]).unwrap()[&1].labels, ["Old"]);
    db.mark_games(&[1], &[], &s(&["Old"]), Some(0)).unwrap();
    let out = db.marked_pgn(1).unwrap();
    assert!(
        !out.contains("GameTags") && !out.contains("GameStars"),
        "{out}"
    );
    assert!(out.contains("{Good}"));
}

#[test]
fn a_tag_can_be_renamed_merged_and_removed() {
    let (_d, mut db) = open("rename", PGN);
    db.mark_games(&[1, 2], &s(&["One"]), &[], None).unwrap();
    db.mark_games(&[2, 3], &s(&["Two"]), &[], None).unwrap();
    db.rename_label("one", Some("ONE")).unwrap();
    assert_eq!(db.labels().unwrap()[0].label, "ONE");
    let undo = db.rename_label("Two", Some("ONE")).unwrap();
    assert_eq!(
        db.labels().unwrap(),
        [LabelUse {
            label: "ONE".into(),
            games: 3
        }]
    );
    db.set_marks(&undo).unwrap();
    assert_eq!(db.labels().unwrap().len(), 2);
    db.rename_label("Two", None).unwrap();
    assert_eq!(db.labels().unwrap().len(), 1);
    assert!(db.rename_label("ONE", Some(" ")).is_err());
}

#[test]
fn names_are_listed_with_their_games() {
    let (_d, mut db) = open("names", PGN);
    let list = |db: &Database, k| {
        let mut n = db.names(k).unwrap();
        n.sort_by(|a, b| a.name.cmp(&b.name));
        n
    };
    let players = list(&db, NameKind::Player);
    assert_eq!(players.len(), 4);
    let c = &players[1];
    assert_eq!(
        (c.name.as_str(), c.games, c.years, c.avg_elo),
        ("Carlsen, Magnus", 2, Some((2020, 2020)), Some(2850))
    );
    let events = list(&db, NameKind::Event);
    assert_eq!(
        (events[0].name.as_str(), events[0].games, events[0].avg_elo),
        ("Open", 2, Some(2750))
    );
    // "?" is no place.
    assert_eq!(list(&db, NameKind::Site).len(), 2);

    let quoted = |e: &str| Query {
        event: Some(e.into()),
        ..Query::default()
    };
    assert_eq!(found(&db, quoted("open")), [1, 2, 3]);
    assert_eq!(found(&db, quoted("\"open\"")), [1, 3]);
    assert_eq!(found(&db, quoted("\"öpen\"")), [0u32; 0]);

    let undo = db
        .rename_named(NameKind::Event, &[("Open Masters".into(), "Open".into())])
        .unwrap();
    assert_eq!(undo[0].ids, [2]);
    assert_eq!(found(&db, quoted("\"open\"")), [1, 2, 3]);
    assert!(db.game(2).unwrap().to_pgn().contains("{Solid}"));
    db.set_named(NameKind::Event, &undo).unwrap();
    assert_eq!(found(&db, quoted("\"open\"")), [1, 3]);
    db.delete_games(&[2]).unwrap();
    assert_eq!(list(&db, NameKind::Event).len(), 1);
}
