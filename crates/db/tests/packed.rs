//! Importing compressed PGN files: zstd and gzip, recognised by their
//! first bytes, not their names.

use std::io::Write;
use std::path::PathBuf;

use ruzstd::encoding::{CompressionLevel, compress_to_vec};
use sq_db::{Database, ImportOptions};

const GAMES: &str = "\
[Event \"A\"]\n[White \"Alpha, A\"]\n[Black \"Beta, B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n\
[Event \"B\"]\n[White \"Gamma, G\"]\n[Black \"Delta, D\"]\n[Result \"0-1\"]\n\n1. d4 d5 2. c4 e6 0-1\n\n";

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sq-db-packed-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn gzip(data: &[u8]) -> Vec<u8> {
    let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    e.write_all(data).unwrap();
    e.finish().unwrap()
}

fn zstd(data: &[u8]) -> Vec<u8> {
    compress_to_vec(data, CompressionLevel::Fastest)
}

/// Imports `bytes` saved under `file_name` and returns the game count and
/// the names of the files left in the database folder.
fn import_as(name: &str, file_name: &str, bytes: &[u8]) -> (u64, Vec<String>) {
    let dir = folder(name);
    let file = dir.join(file_name);
    std::fs::write(&file, bytes).unwrap();
    let mut db = Database::open(dir.join("db")).unwrap();
    let stats = db
        .import_pgn_file(&file, &ImportOptions::default(), &mut |_| {})
        .unwrap();
    assert_eq!(stats.games, db.game_count());
    let mut left: Vec<String> = std::fs::read_dir(dir.join("db"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    left.sort();
    let games = db.game_count();
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
    (games, left)
}

#[test]
fn a_zstd_file_imports_like_a_plain_one() {
    let (games, left) = import_as("zstd", "games.pgn.zst", &zstd(GAMES.as_bytes()));
    assert_eq!(games, 2);
    assert!(left.iter().all(|f| !f.contains("unpacking")), "{left:?}");
}

#[test]
fn a_gzip_file_imports_like_a_plain_one() {
    let (games, left) = import_as("gzip", "games.pgn.gz", &gzip(GAMES.as_bytes()));
    assert_eq!(games, 2);
    assert!(left.iter().all(|f| !f.contains("unpacking")), "{left:?}");
}

#[test]
fn the_name_does_not_matter_only_the_contents() {
    let (games, _) = import_as("misnamed", "games.pgn", &zstd(GAMES.as_bytes()));
    assert_eq!(games, 2);
    let (games, _) = import_as("plain", "games.zst", GAMES.as_bytes());
    assert_eq!(games, 2);
}

#[test]
fn files_made_of_several_parts_are_read_to_the_end() {
    let (first, second) = GAMES.split_at(GAMES.find("[Event \"B\"]").unwrap());
    let mut z = zstd(first.as_bytes());
    z.extend(zstd(second.as_bytes()));
    assert_eq!(import_as("zstd-parts", "g.pgn.zst", &z).0, 2);
    // As `pzstd` packs it: a frame without data before each part.
    let mut z = Vec::new();
    for part in [&first, &second] {
        let frame = zstd(part.as_bytes());
        z.extend([0x50, 0x2a, 0x4d, 0x18, 4, 0, 0, 0]);
        z.extend(u32::try_from(frame.len()).unwrap().to_le_bytes());
        z.extend(frame);
    }
    assert_eq!(import_as("pzstd", "g.pgn.zst", &z).0, 2);
    let mut g = gzip(first.as_bytes());
    g.extend(gzip(second.as_bytes()));
    assert_eq!(import_as("gzip-parts", "g.pgn.gz", &g).0, 2);
}

#[test]
fn a_damaged_file_is_an_error_and_leaves_nothing_behind() {
    let dir = folder("damaged");
    let mut bytes = zstd(GAMES.repeat(200).as_bytes());
    bytes.truncate(bytes.len() / 2);
    let file = dir.join("games.pgn.zst");
    std::fs::write(&file, &bytes).unwrap();
    let mut db = Database::open(dir.join("db")).unwrap();
    let err = db
        .import_pgn_file(&file, &ImportOptions::default(), &mut |_| {})
        .unwrap_err();
    assert!(err.to_string().contains("zstd"), "{err}");
    let names: Vec<_> = std::fs::read_dir(dir.join("db"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(names.iter().all(|f| !f.contains("unpacking")), "{names:?}");
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn progress_is_reported_while_unpacking_and_while_importing() {
    // Over 32 MB once unpacked, so that unpacking reports at least once.
    let pgn = GAMES.repeat(260_000);
    let dir = folder("progress");
    let file = dir.join("big.pgn.zst");
    std::fs::write(&file, zstd(pgn.as_bytes())).unwrap();
    let mut db = Database::open(dir.join("db")).unwrap();
    let mut steps = Vec::new();
    let stats = db
        .import_pgn_file(&file, &ImportOptions::default(), &mut |s| {
            steps.push((s.unpacking, s.bytes_done, s.bytes))
        })
        .unwrap();
    let unpacking: Vec<_> = steps.iter().filter(|s| s.0).collect();
    let reading: Vec<_> = steps.iter().filter(|s| !s.0).collect();
    assert!(!unpacking.is_empty(), "no report while unpacking");
    assert!(!reading.is_empty(), "no report while importing");
    // Unpacking comes first, and every count only grows.
    assert!(steps.iter().take(unpacking.len()).all(|s| s.0));
    assert!(unpacking.windows(2).all(|w| w[0].1 <= w[1].1));
    assert!(reading.windows(2).all(|w| w[0].1 <= w[1].1));
    assert!(
        reading
            .iter()
            .all(|s| s.1 <= s.2 && s.2 == pgn.len() as u64)
    );
    assert_eq!(stats.games, 2);
    drop(db);
    let _ = std::fs::remove_dir_all(&dir);
}
