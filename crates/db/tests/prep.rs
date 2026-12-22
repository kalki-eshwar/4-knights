//! Preparing for a player.

use sq_db::{Database, ImportOptions, PlayerGamesOf};
use sq_rules::{Color, Move, Position};

struct Dir(std::path::PathBuf);
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open(name: &str, pgn: &str) -> (Dir, Database) {
    let dir = std::env::temp_dir().join(format!("sq-db-prep-{name}-{}", std::process::id()));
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

/// Games of "Doe, Jane" with Black: she loses the French, wins the
/// Sicilian, and has one old game as White.
fn games() -> String {
    let game = |white: &str, black: &str, year: u32, result: &str, moves: &str| {
        format!(
            "[White \"{white}\"]\n[Black \"{black}\"]\n[Date \"{year}.01.02\"]\n[Result \"{result}\"]\n[WhiteElo \"2400\"]\n[BlackElo \"2400\"]\n\n{moves} {result}\n\n"
        )
    };
    let mut pgn = String::new();
    for i in 0..8 {
        let w = format!("Rival, {}", char::from(b'A' + i));
        pgn += &game(&w, "Doe, Jane", 2024, "1-0", "1. e4 e6 2. d4 d5 3. Nc3 Bb4");
        pgn += &game(&w, "Jane Doe", 2025, "0-1", "1. e4 c5 2. Nf3 d6 3. d4 cxd4");
    }
    // The French again, by another order of moves.
    pgn += &game(
        "Rival, Z",
        "Doe, Jane",
        2010,
        "1-0",
        "1. d4 e6 2. e4 d5 3. Nd2",
    );
    pgn += &game("Doe, Jane", "Rival, A", 2010, "1-0", "1. c4 e5");
    pgn += &game("Doerr, Janet", "Rival, A", 2010, "1-0", "1. c4 e5");
    pgn
}

fn jane(side: Color, year_from: Option<u16>) -> PlayerGamesOf {
    PlayerGamesOf {
        names: vec!["Doe, Jane".into(), "Jane Doe".into()],
        side,
        year_from,
    }
}

fn line(moves: &str) -> (Vec<Move>, Position) {
    let mut pos = Position::startpos();
    let line = moves
        .split(' ')
        .map(|s| {
            let m = pos.parse_san(s).unwrap();
            pos.play(m);
            m
        })
        .collect();
    (line, pos)
}

#[test]
fn a_player_is_found_by_part_of_the_name() {
    let (_dir, db) = open("find", &games());
    let names = |text: &str| -> Vec<Vec<(String, u32)>> {
        db.find_players(text, 5)
            .unwrap()
            .into_iter()
            .map(|p| p.into_iter().map(|n| (n.name, n.games)).collect())
            .collect()
    };
    let jane = vec![("Doe, Jane".to_owned(), 10), ("Jane Doe".to_owned(), 8)];
    assert_eq!(
        names("jane doe"),
        [jane.clone(), vec![("Doerr, Janet".into(), 1)]]
    );
    assert_eq!(names("DOE, J")[0], jane);
    assert!(names("nobody").is_empty() && names(" ").is_empty());
}

#[test]
fn the_tree_has_only_the_players_games() {
    let (_dir, db) = open("tree", &games());
    let (_, e4) = line("e4");
    let t = db.player_tree(&jane(Color::Black, None), &e4).unwrap();
    let moves: Vec<_> = t
        .moves
        .iter()
        .map(|m| (m.san.as_str(), m.record.games, m.record.wins))
        .collect();
    assert_eq!(moves, [("c5", 8, 8), ("e6", 8, 0)]);
    assert_eq!(t.games.len(), 16);
    // A position is one position, whatever the moves to it.
    let (_, french) = line("e4 e6 d4 d5");
    let t = db.player_tree(&jane(Color::Black, None), &french).unwrap();
    assert_eq!((t.record.games, t.record.losses), (9, 9));
    let t = db
        .player_tree(&jane(Color::Black, Some(2020)), &french)
        .unwrap();
    assert_eq!((t.record.games, t.record.last_year), (8, 2024));
    let t = db.player_tree(&jane(Color::White, None), &e4).unwrap();
    assert_eq!(t.record.games, 0);
}

#[test]
fn weak_spots_and_ones_own_lines_are_compared() {
    let (_dir, db) = open("report", &games());
    let french = line("e4 e6 d4 d5 Nc3 Nf6").0;
    let sicilian = line("e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6").0;
    let r = db
        .player_report(&jane(Color::Black, None), &[french, sicilian, line("g4").0])
        .unwrap();
    assert_eq!((r.record.games, r.record.wins), (17, 8));
    assert_eq!(r.weak.len(), 1, "{:?}", r.weak);
    assert_eq!(r.weak[0].sans[..2], ["e4", "e6"]);
    assert!(r.weak[0].record.versus_usual < -0.3);
    assert_eq!(r.strong[0].sans[..2], ["e4", "c5"]);
    // She goes for the French half the time, and then ...Bb4.
    let f = &r.meetings[0];
    assert_eq!((f.known, f.games), (5, 8));
    assert!((f.likely - 0.5).abs() < 1e-9, "{}", f.likely);
    assert_eq!(f.leaves, Some((5, "Bb4".into(), 8, 8)));
    let s = &r.meetings[1];
    assert_eq!((s.known, s.games, &s.leaves), (6, 8, &None));
    assert_eq!((r.meetings[2].known, r.meetings[2].games), (0, 17));
}
