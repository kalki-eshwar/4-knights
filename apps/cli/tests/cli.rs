//! The `sq` binary: clear errors and non-zero exit codes.

use std::path::PathBuf;
use std::process::{Command, Output};

fn sq(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_sq"))
        .args(args)
        .output()
        .expect("run sq")
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sq-cli-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

#[test]
fn read_only_commands_do_not_create_a_database() {
    let dir = scratch("missing");
    let path = dir.to_str().unwrap();
    for args in [
        vec!["stats", path],
        vec!["search", path, "--player", "x"],
        vec!["tree", path],
        vec!["show", path, "1"],
        vec!["reindex", path],
    ] {
        let out = sq(&args);
        assert!(!out.status.success(), "{args:?} succeeded");
        assert!(
            stderr(&out).contains("no database"),
            "{args:?}: {}",
            stderr(&out)
        );
        assert!(!dir.exists(), "{args:?} created {path}");
    }
}

#[test]
fn bad_ids_and_arguments_fail_clearly() {
    let dir = scratch("ids");
    let pgn = dir.with_extension("pgn");
    std::fs::write(
        &pgn,
        "[White \"A\"]\n[Black \"B\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O 1-0\n",
    )
    .unwrap();
    let db = dir.to_str().unwrap();
    let out = sq(&["import", db, pgn.to_str().unwrap()]);
    assert!(out.status.success(), "{}", stderr(&out));

    let shown = sq(&["show", db, "1"]);
    assert!(shown.status.success());
    assert!(String::from_utf8_lossy(&shown.stdout).contains("4. O-O 1-0"));
    for id in ["0", "2"] {
        let out = sq(&["show", db, id]);
        assert!(!out.status.success());
        assert!(
            stderr(&out).contains("numbered from 1 to 1"),
            "{}",
            stderr(&out)
        );
    }
    let out = sq(&["show", db, "-1"]);
    assert!(!out.status.success());
    let out = sq(&["search", db, "--result", "2-0"]);
    assert!(!out.status.success());
    assert!(stderr(&out).contains("result must be"), "{}", stderr(&out));
    let out = sq(&["search", db, "--material", "KXk"]);
    assert!(!out.status.success());
    // Castling written with zeros in a move list.
    let out = sq(&["tree", db, "--moves", "e4 e5 Nf3 Nc6 Bc4 Bc5 0-0"]);
    assert!(out.status.success(), "{}", stderr(&out));
    let out = sq(&["tree", db, "--moves", "e4 e5 Qh9"]);
    assert!(!out.status.success());
    assert!(stderr(&out).contains("Qh9"), "{}", stderr(&out));
    // A missing PGN file is named.
    let out = sq(&["import", db, "/no/such/file.pgn"]);
    assert!(!out.status.success());
    assert!(
        stderr(&out).contains("/no/such/file.pgn"),
        "{}",
        stderr(&out)
    );
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(&pgn);
}

#[test]
fn bench_keeps_its_database_only_in_a_new_or_empty_folder() {
    // `--keep` names where the benchmark database goes: a folder that
    // already holds something is refused, untouched, before any work.
    let dir = scratch("bench-keep");
    std::fs::create_dir_all(&dir).unwrap();
    let precious = dir.join("notes.txt");
    std::fs::write(&precious, "keep me").unwrap();
    let out = sq(&["bench", "--games", "10", "--keep", dir.to_str().unwrap()]);
    assert!(!out.status.success());
    assert!(
        stderr(&out).contains("not an empty folder"),
        "{}",
        stderr(&out)
    );
    assert_eq!(std::fs::read_to_string(&precious).unwrap(), "keep me");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn puzzle_sets_are_made_from_the_collection() {
    let dir = scratch("puzzle-sets");
    std::fs::create_dir_all(&dir).unwrap();
    let row = |id: &str| {
        format!(
            "{id},q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17,e8d7 a2e6 d7d8 f7f8,1760,80,83,72,mate,x\n"
        )
    };
    let file = dir.join("all.csv");
    let text = "PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl\n"
        .to_owned()
        + &row("a")
        + &row("b")
        + &row("c");
    std::fs::write(&file, text).unwrap();
    let out = dir.join("sets");
    let r = sq(&[
        "puzzle-sets",
        file.to_str().unwrap(),
        out.to_str().unwrap(),
        "--sizes",
        "2,50",
    ]);
    assert!(r.status.success(), "{}", stderr(&r));
    let lines = |name: &str| {
        std::fs::read_to_string(out.join(name))
            .unwrap()
            .lines()
            .count()
    };
    assert_eq!((lines("puzzles-2.csv"), lines("puzzles-all.csv")), (3, 4));
    assert!(!out.join("puzzles-50.csv").exists());
    let sets = std::fs::read_to_string(out.join("sets.json")).unwrap();
    let sets: serde_json::Value = serde_json::from_str(&sets).unwrap();
    assert_eq!(
        sets[1],
        serde_json::json!({ "file": "puzzles-all.csv", "puzzles": 3 })
    );
    let _ = std::fs::remove_dir_all(&dir);
}
