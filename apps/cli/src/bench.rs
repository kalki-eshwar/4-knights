//! `sq bench`: one command that measures the core end to end on synthetic
//! data and compares against the plan's targets (scaled to 10M games where
//! the cost grows with database size).

use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use sq_db::{Database, ImportOptions, Material, Query};
use sq_rules::{Position, perft};

use crate::generate;

fn time<T>(f: impl FnOnce() -> T) -> (T, Duration) {
    let started = Instant::now();
    let out = f();
    (out, started.elapsed())
}

fn play(moves: &str) -> Position {
    let mut pos = Position::startpos();
    for san in moves.split_whitespace() {
        let m = pos.parse_san(san).expect("legal benchmark move");
        pos.play(m);
    }
    pos
}

pub fn run(games: usize, keep: Option<PathBuf>) -> Result<()> {
    // Checked before anything is generated. The database to keep goes in
    // a new or empty folder only: never one that holds anything, which
    // would be deleted or mixed in with.
    if let Some(dir) = &keep {
        let empty = match std::fs::read_dir(dir) {
            Ok(mut entries) => entries.next().is_none(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => true,
            Err(e) => bail!("cannot use {} for the database: {e}", dir.display()),
        };
        if !empty {
            bail!(
                "{} already exists and is not an empty folder. Choose a new folder for the database.",
                dir.display()
            );
        }
    }
    let threads = rayon::current_num_threads();
    println!(
        "{} core benchmark, {threads} threads\n",
        crate::PRODUCT_NAME
    );

    // Move generation.
    let (nodes, t) = time(|| perft(&Position::startpos(), 5));
    let kiwi =
        Position::from_fen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1")?;
    let (nodes2, t2) = time(|| perft(&kiwi, 4));
    let nps = (nodes + nodes2) as f64 / (t + t2).as_secs_f64();
    println!(
        "perft (bulk counted, 1 thread)   {:>10.1} M nodes/s",
        nps / 1e6
    );

    // Synthetic games, written to a file rather than held in memory: 10M
    // games are about 7 GB of PGN.
    let pgn_path = std::env::temp_dir().join(format!("sq-bench-{}.pgn", std::process::id()));
    let (written, t) = time(|| -> std::io::Result<u64> {
        let mut out = std::io::BufWriter::new(std::fs::File::create(&pgn_path)?);
        let n = generate::write_random_games(&mut out, games, 64)?;
        out.flush()?;
        Ok(n)
    });
    let written = written.inspect_err(|_| {
        let _ = std::fs::remove_file(&pgn_path);
    })?;
    println!(
        "generate {games} games            {:>10.2?}  ({:.1} MB of PGN)",
        t,
        written as f64 / 1e6
    );

    // Import.
    let dir = match &keep {
        Some(dir) => dir.clone(),
        None => {
            // This run's own folder, named after the process: one left by
            // an earlier run with the same number is cleared.
            let dir = std::env::temp_dir().join(format!("sq-bench-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            dir
        }
    };
    // Declared before the database, so dropped after it: however the run
    // ends from here (a failed query, say), the PGN is deleted, and the
    // database too unless it is to be kept.
    let _cleanup = Cleanup {
        pgn: pgn_path.clone(),
        dir: keep.is_none().then(|| dir.clone()),
    };
    let mut db = Database::open(&dir)?;
    let stats = db.import_pgn_file(&pgn_path, &ImportOptions::default(), &mut |_| {});
    // Gone as soon as it is read: it can be several gigabytes.
    std::fs::remove_file(&pgn_path)?;
    let stats = stats?;
    let rate = stats.games_per_second();
    println!(
        "import                           {:>10.0} games/s  ({} games, {} plies, {:.2?})  target >= 50000",
        rate, stats.games, stats.plies, stats.elapsed
    );

    let scale = 10_000_000.0 / games.max(1) as f64;
    let report = |name: &str, d: Duration, target_ms: f64, scales: bool| {
        let ms = d.as_secs_f64() * 1e3;
        if scales {
            println!(
                "{name:<32} {ms:>10.1} ms   (~{:.0} ms at 10M games, target < {target_ms:.0} ms)",
                ms * scale
            );
        } else {
            println!("{name:<32} {ms:>10.1} ms   (target < {target_ms:.0} ms)");
        }
    };

    // Queries.
    let q = Query {
        player: Some("Larsen".into()),
        limit: Some(50),
        ..Query::default()
    };
    let (r, t) = time(|| db.search(&q));
    let r = r?;
    report(
        &format!("header search ({} hits)", r.total),
        t,
        200.0,
        false,
    );

    let (tree, t) = time(|| db.tree(&Position::startpos(), false));
    let tree = tree?;
    report(
        &format!("tree, start ({} games)", tree.games),
        t,
        100.0,
        true,
    );

    let after = play("e4 e5 Nf3");
    let (tree, t) = time(|| db.tree(&after, false));
    let tree = tree?;
    report(
        &format!("tree, 1.e4 e5 2.Nf3 ({} games)", tree.games),
        t,
        100.0,
        true,
    );

    let q = Query {
        position: Some(play("d4 Nf6 c4")),
        limit: Some(50),
        ..Query::default()
    };
    let (r, t) = time(|| db.search(&q));
    report(
        &format!("position search ({} hits)", r?.total),
        t,
        200.0,
        true,
    );

    let q = Query {
        material: Some("KRkr".parse::<Material>()?),
        limit: Some(50),
        ..Query::default()
    };
    let (r, t) = time(|| db.search(&q));
    report(
        &format!("material scan, R v R ({} hits)", r?.total),
        t,
        10_000.0,
        true,
    );

    let s = db.stats()?;
    println!(
        "\nstorage: {:.1} MB games + {:.1} MB position index = {:.0} bytes per game",
        s.sqlite_bytes as f64 / 1e6,
        s.index_bytes as f64 / 1e6,
        (s.sqlite_bytes + s.index_bytes) as f64 / s.games.max(1) as f64
    );

    drop(db);
    match keep {
        Some(dir) => println!("database kept in {}", dir.display()),
        None => std::fs::remove_dir_all(&dir)?,
    }
    Ok(())
}

/// Deletes the benchmark's temporary files when dropped.
struct Cleanup {
    pgn: PathBuf,
    dir: Option<PathBuf>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.pgn);
        if let Some(dir) = &self.dir {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}
