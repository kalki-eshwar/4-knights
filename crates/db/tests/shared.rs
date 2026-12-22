//! Two programs using one database at once (the app and `sq`, say): one
//! importing while the other reads, and two importing. Each `Database`
//! here is opened separately, as another program would, and they take the
//! database's lock in turn just as separate processes do.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use sq_db::{Database, Error, ImportOptions};
use sq_rules::{Color, Move, Position};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// Random games that share their first moves often, so positions are
/// reached by many games.
fn games(seed: u64, count: usize) -> Vec<Vec<Move>> {
    let mut rng = Rng(seed);
    (0..count)
        .map(|_| {
            let mut pos = Position::startpos();
            let mut moves = Vec::new();
            for ply in 0..(5 + rng.below(60)) {
                let legal = pos.legal_moves();
                if legal.is_empty() {
                    break;
                }
                let n = if ply < 6 {
                    legal.len().min(3)
                } else {
                    legal.len()
                };
                let m = legal[rng.below(n)];
                moves.push(m);
                pos.play(m);
            }
            moves
        })
        .collect()
}

/// PGN for `games`, named from `first` so every game is distinct, with
/// results and ratings that vary (they go into `meta2.bin`).
fn pgn(games: &[Vec<Move>], first: usize) -> String {
    let mut out = String::new();
    for (i, g) in games.iter().enumerate() {
        let n = first + i;
        let result = ["1-0", "0-1", "1/2-1/2", "*"][n % 4];
        out.push_str(&format!(
            "[White \"W{n}\"]\n[Black \"B\"]\n[Date \"{}.01.01\"]\n[WhiteElo \"{}\"]\n[Result \"{result}\"]\n\n",
            1990 + n % 30,
            1500 + n % 900
        ));
        let mut pos = Position::startpos();
        for &m in g {
            if pos.turn() == Color::White {
                out.push_str(&format!("{}. ", pos.fullmoves()));
            }
            out.push_str(&pos.san(m));
            out.push(' ');
            pos.play(m);
        }
        out.push_str(result);
        out.push_str("\n\n");
    }
    out
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sq-shared-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn import(db: &mut Database, text: &str) -> sq_db::Result<()> {
    db.import_pgn_bytes(text.as_bytes(), &ImportOptions::default(), &mut |_| {})
        .map(|_| ())
}

type Answer = (u64, Vec<u32>, u64, Vec<(String, u64, u64, u64, u64)>);

/// What the index and `meta2.bin` answer for positions from `games`.
fn answers(db: &Database, games: &[Vec<Move>]) -> Vec<Answer> {
    let mut out = Vec::new();
    for g in games.iter().step_by(7) {
        let mut pos = Position::startpos();
        for &m in g.iter().take(10) {
            pos.play(m);
            let tree = db.tree(&pos, false).unwrap();
            let moves = tree
                .moves
                .iter()
                .map(|t| (t.san.clone(), t.games, t.white_wins, t.draws, t.black_wins))
                .collect();
            out.push((
                pos.hash(),
                db.games_with_position(pos.hash()),
                tree.games,
                moves,
            ));
        }
    }
    out
}

/// The index built while programs took turns matches one built from
/// scratch, and `meta2.bin` matches one rebuilt from the stored games.
fn check_against_rebuilt(dir: &Path, games: &[Vec<Move>], expected_games: u64) {
    let mut db = Database::open(dir).unwrap();
    assert_eq!(db.game_count(), expected_games);
    let start = Position::startpos();
    assert_eq!(db.tree(&start, false).unwrap().games, expected_games);
    let built = answers(&db, games);
    db.rebuild_index().unwrap();
    assert_eq!(
        answers(&db, games),
        built,
        "index differs from a rebuilt one"
    );
    drop(db);
    std::fs::remove_file(dir.join("meta2.bin")).unwrap();
    let db = Database::open(dir).unwrap();
    assert_eq!(
        answers(&db, games),
        built,
        "meta2.bin differs from a rebuilt one"
    );
}

/// A reader refreshing while another program imports small batches (which
/// writes and merges segments all the time) never fails, never answers
/// from a partial index, and the writer never trips over the reader.
#[test]
fn a_reader_refreshing_while_another_program_imports() {
    for seed in [0xABCD_EF01u64, 0x1234_5678, 0x0F0F_F0F0] {
        let dir = temp_dir(&format!("reader-{seed:x}"));
        let all = games(seed, 1_500);
        {
            let mut db = Database::open(&dir).unwrap();
            import(&mut db, &pgn(&all[..10], 0)).unwrap();
        }
        // Open before the writer starts: on a slow computer it could be done
        // by the time the reader is open, with nothing left to read during.
        let mut reader = Database::open(&dir).unwrap();
        let done = Arc::new(AtomicBool::new(false));
        let writer = {
            let (dir, all, done) = (dir.clone(), all.clone(), done.clone());
            std::thread::spawn(move || {
                // Set however the thread ends, so the reader's loop stops
                // even if this one panics.
                struct Done(Arc<AtomicBool>);
                impl Drop for Done {
                    fn drop(&mut self) {
                        self.0.store(true, Ordering::SeqCst);
                    }
                }
                let _done = Done(done);
                let mut db = Database::open(&dir).unwrap();
                let mut errors = Vec::new();
                for i in 1..150 {
                    if let Err(e) = import(&mut db, &pgn(&all[i * 10..(i + 1) * 10], i * 10)) {
                        errors.push(e.to_string());
                    }
                }
                errors
            })
        };
        let start = Position::startpos();
        let mut refreshes = 0;
        // Looked at before the refresh, so that one follows the last import.
        let mut last = false;
        while !last {
            last = done.load(Ordering::SeqCst);
            reader.refresh().unwrap();
            refreshes += 1;
            assert_eq!(
                reader.tree(&start, false).unwrap().games,
                reader.game_count(),
                "the index does not cover the games after refresh {refreshes}"
            );
        }
        assert_eq!(writer.join().unwrap(), Vec::<String>::new());
        assert_eq!(reader.game_count(), 1_500);
        drop(reader);
        check_against_rebuilt(&dir, &all, 1_500);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

/// Two programs importing at once: a batch that would interleave with the
/// other's games is refused with a message saying so, the games stored
/// up to then are indexed, and importing again adds the rest.
#[test]
fn two_programs_importing_at_once() {
    let dir = temp_dir("writers");
    let all = games(0x5EED_0002, 1_200);
    Database::open(&dir).unwrap();
    let run = |half: usize| {
        let (dir, all) = (dir.clone(), all.clone());
        std::thread::spawn(move || {
            let mut db = Database::open(&dir).unwrap();
            let mut refused = 0;
            for i in 0..60 {
                let n = (half * 60 + i) * 10;
                let text = pgn(&all[n..n + 10], n);
                loop {
                    match import(&mut db, &text) {
                        Ok(()) => break,
                        Err(Error::Busy(m)) => {
                            assert!(m.contains("Another program"), "{m}");
                            refused += 1;
                        }
                        Err(e) => panic!("import failed: {e}"),
                    }
                }
            }
            refused
        })
    };
    let (a, b) = (run(0), run(1));
    let refused = a.join().unwrap() + b.join().unwrap();
    println!("batches refused and imported again: {refused}");
    check_against_rebuilt(&dir, &all, 1_200);
    std::fs::remove_dir_all(&dir).unwrap();
}

fn segment_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir.join("positions"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "idx"))
        .collect();
    files.sort();
    files
}

/// A segment file that could not be deleted (on Windows, while another
/// program has it mapped) is no longer current: it is never loaded, does
/// not undo the rebuild that replaced it, and does not make every refresh
/// load the index again.
#[test]
fn segment_files_left_behind_are_ignored() {
    let dir = temp_dir("leftovers");
    let all = games(0x1EF7_0BE5, 400);
    let mut db = Database::open(&dir).unwrap();
    for i in 0..3 {
        import(&mut db, &pgn(&all[i * 100..(i + 1) * 100], i * 100)).unwrap();
    }
    let old: Vec<(PathBuf, Vec<u8>)> = segment_files(&dir)
        .into_iter()
        .map(|p| {
            let bytes = std::fs::read(&p).unwrap();
            (p, bytes)
        })
        .collect();
    assert_eq!(old.len(), 3);
    db.rebuild_index().unwrap();
    let rebuilt = segment_files(&dir);
    assert_eq!(rebuilt.len(), 1);
    // As if deleting the old files had failed.
    let put_back = || {
        for (path, bytes) in &old {
            std::fs::write(path, bytes).unwrap();
        }
    };
    put_back();
    let mut reader = Database::open(&dir).unwrap();
    assert_eq!(answers(&reader, &all[..300]), answers(&db, &all[..300]));
    assert_eq!(
        segment_files(&dir),
        rebuilt,
        "the leftovers replaced the rebuilt index"
    );
    put_back();
    assert!(
        !reader.refresh().unwrap(),
        "leftover files made a refresh load the index again"
    );
    import(&mut db, &pgn(&all[300..], 300)).unwrap();
    assert!(reader.refresh().unwrap());
    assert_eq!(answers(&reader, &all), answers(&db, &all));
    drop((db, reader));
    check_against_rebuilt(&dir, &all, 400);
    std::fs::remove_dir_all(&dir).unwrap();
}
