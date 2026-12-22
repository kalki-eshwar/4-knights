//! Finding duplicate games and players with several names.

use sq_db::{Database, ImportOptions, Query};

struct Dir(std::path::PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open(name: &str, pgn: &str) -> (Dir, Database) {
    let dir = std::env::temp_dir().join(format!("sq-db-clean-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut db = Database::open(&dir).unwrap();
    let options = ImportOptions {
        skip_duplicates: false,
        ..Default::default()
    };
    db.import_pgn_bytes(pgn.as_bytes(), &options, &mut |_| {})
        .unwrap();
    (Dir(dir), db)
}

fn game(white: &str, black: &str, date: &str, more: &str, moves: &str) -> String {
    format!(
        "[White \"{white}\"]\n[Black \"{black}\"]\n[Date \"{date}\"]\n[Result \"1-0\"]\n{more}\n{moves} 1-0\n\n"
    )
}

const SHORT: &str = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6";
/// 44 half-moves, and the same game cut at 41.
const LONG: &str = "1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. Nf3 Nf6 6. Ng1 Ng8 7. Nf3 Nf6 8. Ng1 Ng8 9. Nf3 Nf6 10. Ng1 Ng8 11. Nf3 Nf6 12. Ng1 Ng8 13. Nf3 Nf6 14. Ng1 Ng8 15. Nf3 Nf6 16. Ng1 Ng8 17. Nf3 Nf6 18. Ng1 Ng8 19. Nf3 Nf6 20. Ng1 Ng8 21. e4 e5 22. d4 d5";

#[test]
fn the_fullest_version_is_kept() {
    let cut = LONG.split(" e5").next().unwrap();
    let pgn = [
        game("Carlsen, M", "Doe, J", "2021.??.??", "", cut),
        game("Carlsen, Magnus", "Doe, Jane", "2021.03.04", "", LONG),
        game(
            "Carlsen, Magnus",
            "Doe, Jane",
            "2021.03.05",
            "[WhiteElo \"2850\"]\n",
            LONG,
        ),
        // Another year, other players and the colours the other way round.
        game("Carlsen, Magnus", "Doe, Jane", "2020.03.04", "", LONG),
        game("Carlsen, Magnus", "Roe, Rick", "2021.03.04", "", LONG),
        game("Doe, Jane", "Carlsen, Magnus", "2021.03.04", "", LONG),
    ]
    .concat();
    let (_dir, mut db) = open("fullest", &pgn);
    let found = db.duplicates().unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(
        (found[0].keep, found[0].others.as_slice()),
        (3, &[1, 2][..])
    );
    db.delete_games(&found[0].others).unwrap();
    assert!(db.duplicates().unwrap().is_empty());
}

#[test]
fn short_games_must_agree_on_the_day_and_round() {
    let pgn = [
        game("A, B", "C, D", "2021.03.04", "[Round \"1\"]\n", SHORT),
        game("A, B", "C, D", "2021.03.04", "[Round \"2\"]\n", SHORT),
        game("A, B", "C, D", "2021.03.09", "[Round \"1\"]\n", SHORT),
        game("A, B", "C, D", "2021.03.09", "", SHORT),
    ]
    .concat();
    let (_dir, db) = open("short", &pgn);
    let found = db.duplicates().unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].keep, found[0].others.as_slice()), (3, &[4][..]));
}

#[test]
fn a_version_with_its_own_notes_is_not_offered_for_deletion() {
    let pgn = [
        game(
            "A, B",
            "C, D",
            "2021.03.04",
            "",
            &format!("{SHORT} {{Mine}}"),
        ),
        game(
            "A, B",
            "C, D",
            "2021.03.04",
            "",
            &format!("{SHORT} {{Yours}}"),
        ),
        game("A, B", "C, D", "2021.03.04", "", SHORT),
    ]
    .concat();
    let (_dir, db) = open("notes", &pgn);
    let found = db.duplicates().unwrap();
    assert_eq!((found[0].keep, found[0].others.as_slice()), (1, &[3][..]));
}

#[test]
fn spellings_of_one_name_are_found_and_merged() {
    let g = |w: &str, b: &str, elo: u32| {
        game(
            w,
            b,
            "2021.03.04",
            &format!("[WhiteElo \"{elo}\"]\n"),
            SHORT,
        )
    };
    let pgn = [
        g("Müller, Karsten", "Smith, J", 2500),
        g("Müller, Karsten", "Smith, John", 2500),
        g("MULLER, Karsten", "Smith, James", 2500),
        g("Karsten Muller", "Lee, A", 2500),
        g("Muller, K", "Lee, Anna", 2450),
        g("Li, Wei", "Lee, A", 2400),
        g("Wei, Li", "Lee, A", 2400),
        g("Kasparov, G", "Lee, A", 1500),
        g("Kasparov, Garry", "Lee, Anna", 2800),
    ]
    .concat()
    .replace("a6 1-0", "a6 {Fine} 1-0");
    let (_dir, mut db) = open("names", &pgn);
    let found = db.similar_names().unwrap();
    let names: Vec<_> = found
        .iter()
        .map(|s| {
            let others: Vec<&str> = s.others.iter().map(|o| o.name.as_str()).collect();
            (s.keep.name.as_str(), others, s.certain)
        })
        .collect();
    // "Smith, J" could be either Smith, and the two Kasparovs are too far
    // apart in rating.
    assert_eq!(
        names,
        [
            (
                "Müller, Karsten",
                vec!["MULLER, Karsten", "Karsten Muller"],
                true
            ),
            ("Lee, Anna", vec!["Lee, A"], false),
            ("Li, Wei", vec!["Wei, Li"], false),
            ("Müller, Karsten", vec!["Muller, K"], false),
        ]
    );
    let to = |n: &str| (n.to_owned(), "Müller,Karsten".to_owned());
    let undo = db
        .rename_players(&[to("MULLER, Karsten"), to("Karsten Muller"), to("Muller, K")])
        .unwrap();
    assert_eq!(undo.len(), 3);
    let count = |db: &Database| {
        let q = Query {
            white: Some("Müller, Karsten".into()),
            ..Default::default()
        };
        db.search(&q).unwrap().ids
    };
    assert_eq!(count(&db), [1, 2, 3, 4, 5]);
    let g = db.game(5).unwrap();
    assert_eq!(
        (g.white.as_str(), g.black.as_str(), g.white_elo),
        ("Müller, Karsten", "Lee, Anna", Some(2450))
    );
    // The notes stay, under the new name.
    let text = g.annotated_pgn.unwrap();
    assert!(
        text.contains("{Fine}") && text.contains("[White \"Müller, Karsten\"]"),
        "{text}"
    );
    db.set_players(&undo).unwrap();
    assert_eq!(count(&db), [1, 2]);
    assert_eq!(db.game(4).unwrap().white, "Karsten Muller");
}
