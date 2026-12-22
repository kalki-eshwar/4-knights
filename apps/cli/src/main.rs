//! `sq`: command-line front end to the 4Knights core.

mod bench;
mod generate;
mod serve;

use std::io::Write;
use std::path::PathBuf;
use std::time::Instant;

use anyhow::{Context, Result, bail};
use clap::{Args, Parser, Subcommand};
use sq_db::{Database, GameResult, ImportOptions, Material, Query, SearchMethod, TreeSource};
use sq_rules::{Position, perft, perft_divide};

/// Product name, kept in one place while the name is still being decided.
pub const PRODUCT_NAME: &str = "4Knights";

const ABOUT: &str =
    "4Knights core tools: game databases, opening trees, search and move generation";

#[derive(Parser)]
#[command(name = "sq", version, about = ABOUT)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Import PGN files into a database (created if missing).
    Import {
        db: PathBuf,
        #[arg(required = true)]
        files: Vec<PathBuf>,
        /// Keep games identical to ones already stored.
        #[arg(long)]
        keep_duplicates: bool,
    },
    /// Summary of a database.
    Stats { db: PathBuf },
    /// Opening tree for a position.
    Tree {
        db: PathBuf,
        #[command(flatten)]
        position: PositionArgs,
        /// Replay every game if the index has nothing (a check on the index).
        #[arg(long)]
        deep: bool,
        /// Show at most this many moves.
        #[arg(long, default_value_t = 20)]
        top: usize,
    },
    /// Search games by header fields, position or material.
    Search {
        db: PathBuf,
        #[command(flatten)]
        filters: SearchArgs,
    },
    /// Write matching games to a PGN file.
    Export {
        db: PathBuf,
        out: PathBuf,
        #[command(flatten)]
        filters: SearchArgs,
    },
    /// Print one game as PGN.
    Show { db: PathBuf, id: u32 },
    /// Rebuild the position index from stored games.
    Reindex { db: PathBuf },
    /// Count leaf nodes of the move tree (move-generator check).
    Perft {
        depth: u32,
        #[arg(long)]
        fen: Option<String>,
        /// Break the count down by first move.
        #[arg(long)]
        divide: bool,
    },
    /// Write random legal games as PGN, for testing and benchmarks.
    Gen {
        out: PathBuf,
        #[arg(long, default_value_t = 10_000)]
        games: usize,
        #[arg(long, default_value_t = 64)]
        seed: u64,
    },
    /// Make the ready-made puzzle sets the apps download, from the puzzle
    /// file of lichess.org (see content/README.md).
    PuzzleSets {
        /// lichess_db_puzzle.csv.zst, or `-` to read it from a pipe.
        collection: PathBuf,
        /// The folder for the sets.
        out: PathBuf,
        /// How many puzzles in each; one with all of them comes last.
        #[arg(long, value_delimiter = ',', default_value = "100000,300000,1000000")]
        sizes: Vec<u64>,
    },
    /// Measure move generation, import and query speed on synthetic games.
    Bench {
        #[arg(long, default_value_t = 100_000)]
        games: usize,
        /// Keep the benchmark database in this folder instead of deleting it.
        #[arg(long)]
        keep: Option<PathBuf>,
    },
    /// Serve the application API over HTTP on 127.0.0.1, for running the
    /// desktop interface in a browser during development.
    Serve {
        #[arg(long, default_value_t = 8164)]
        port: u16,
        /// Database to open at startup.
        #[arg(long)]
        db: Option<PathBuf>,
    },
}

#[derive(Args, Clone, Default)]
struct PositionArgs {
    /// Position as FEN.
    #[arg(long, conflicts_with = "moves")]
    fen: Option<String>,
    /// Position after these moves from the start, e.g. "e4 e5 Nf3".
    #[arg(long)]
    moves: Option<String>,
}

impl PositionArgs {
    fn position(&self) -> Result<Option<Position>> {
        if let Some(fen) = &self.fen {
            return Ok(Some(
                Position::from_fen(fen).with_context(|| format!("bad FEN: {fen}"))?,
            ));
        }
        if let Some(moves) = &self.moves {
            let mut pos = Position::startpos();
            for word in moves.split_whitespace() {
                let san = strip_move_number(word);
                if san.is_empty() {
                    continue;
                }
                let m = sq_pgn::parse_san_lenient(&pos, san.as_bytes())
                    .with_context(|| format!("move '{san}' in {}", pos.to_fen()))?;
                pos.play(m);
            }
            return Ok(Some(pos));
        }
        Ok(None)
    }
}

/// "12.e4" -> "e4", "3..." -> "": only digits followed by dots are a move
/// number, so castling written "0-0" stays as it is.
/// Writes `puzzles-<how many>.csv` for each size, `puzzles-all.csv`, and
/// `sets.json`, which says how many each has.
fn puzzle_sets(collection: &std::path::Path, out: &std::path::Path, sizes: &[u64]) -> Result<()> {
    let from: Box<dyn std::io::Read> = if collection.as_os_str() == "-" {
        Box::new(std::io::stdin().lock())
    } else {
        Box::new(
            std::fs::File::open(collection)
                .with_context(|| format!("opening {}", collection.display()))?,
        )
    };
    std::fs::create_dir_all(out).with_context(|| format!("creating {}", out.display()))?;
    let mut names: Vec<(u64, String)> = sizes
        .iter()
        .map(|n| (*n, format!("puzzles-{n}.csv")))
        .collect();
    names.push((u64::MAX, "puzzles-all.csv".into()));
    let mut sets: Vec<(u64, Box<dyn Write>)> = Vec::new();
    for (most, name) in &names {
        let file = std::fs::File::create(out.join(name))?;
        sets.push((*most, Box::new(std::io::BufWriter::new(file))));
    }
    let got = sq_db::pack_puzzles(from, &mut sets)?;
    drop(sets);
    let all = *got.last().unwrap_or(&0);
    if all == 0 {
        bail!("there are no puzzles in it");
    }
    let mut made = Vec::new();
    for ((most, name), n) in names.iter().zip(got) {
        // A size the collection does not reach is no set of its own.
        if *most != u64::MAX && all <= *most {
            std::fs::remove_file(out.join(name))?;
            continue;
        }
        println!("{name}: {n} puzzles");
        made.push(serde_json::json!({ "file": name, "puzzles": n }));
    }
    std::fs::write(
        out.join("sets.json"),
        serde_json::to_string_pretty(&serde_json::Value::from(made))?,
    )?;
    Ok(())
}

fn strip_move_number(word: &str) -> &str {
    let digits = word.trim_start_matches(|c: char| c.is_ascii_digit());
    if digits.len() < word.len() && digits.starts_with('.') {
        digits.trim_start_matches('.')
    } else {
        word
    }
}

/// Opens a database that must already exist (every command but `import`).
fn open_existing(dir: &std::path::Path) -> Result<Database> {
    Database::open_existing(dir).with_context(|| format!("opening {}", dir.display()))
}

#[derive(Args, Clone, Default)]
struct SearchArgs {
    #[arg(long)]
    white: Option<String>,
    #[arg(long)]
    black: Option<String>,
    /// Either player.
    #[arg(long)]
    player: Option<String>,
    #[arg(long)]
    event: Option<String>,
    #[arg(long)]
    site: Option<String>,
    /// 1-0, 0-1 or 1/2-1/2.
    #[arg(long)]
    result: Option<String>,
    /// Both players rated at least this.
    #[arg(long)]
    min_elo: Option<u16>,
    #[arg(long = "from")]
    year_from: Option<u16>,
    #[arg(long = "to")]
    year_to: Option<u16>,
    /// ECO prefix such as B9.
    #[arg(long)]
    eco: Option<String>,
    #[command(flatten)]
    position: PositionArgs,
    /// Exact material, e.g. "KRPkr" or "RPvR".
    #[arg(long)]
    material: Option<String>,
    /// Replay every game for the position instead of using the index (a check on it).
    #[arg(long)]
    deep: bool,
    #[arg(long, default_value_t = 25)]
    limit: usize,
}

impl SearchArgs {
    fn query(&self) -> Result<Query> {
        let result = match self.result.as_deref() {
            None => None,
            Some(r) => match GameResult::from_pgn(r) {
                GameResult::Unknown => bail!("result must be 1-0, 0-1 or 1/2-1/2"),
                g => Some(g),
            },
        };
        let material = match &self.material {
            Some(m) => Some(m.parse::<Material>()?),
            None => None,
        };
        Ok(Query {
            white: self.white.clone(),
            black: self.black.clone(),
            player: self.player.clone(),
            event: self.event.clone(),
            site: self.site.clone(),
            result,
            min_elo: self.min_elo,
            year_from: self.year_from,
            year_to: self.year_to,
            eco: self.eco.clone(),
            position: self.position.position()?,
            deep: self.deep,
            material,
            pattern: None,
            comment: None,
            annotated: false,
            label: None,
            min_stars: None,
            limit: Some(self.limit),
        })
    }
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Command::Import {
            db,
            files,
            keep_duplicates,
        } => import(db, files, keep_duplicates),
        Command::Stats { db } => stats(db),
        Command::Tree {
            db,
            position,
            deep,
            top,
        } => tree(db, position, deep, top),
        Command::Search { db, filters } => search(db, filters),
        Command::Export { db, out, filters } => export(db, out, filters),
        Command::Show { db, id } => {
            let db = open_existing(&db)?;
            let last = db.last_game_id();
            if id == 0 || id > last {
                bail!("there is no game {id}: the database's games are numbered from 1 to {last}");
            }
            print!("{}", db.game(id)?.to_pgn());
            Ok(())
        }
        Command::Reindex { db } => {
            let started = Instant::now();
            let mut db = open_existing(&db)?;
            db.rebuild_index()?;
            println!(
                "Rebuilt the position index for {} games in {:.1?}",
                db.game_count(),
                started.elapsed()
            );
            Ok(())
        }
        Command::Perft { depth, fen, divide } => run_perft(depth, fen, divide),
        Command::PuzzleSets {
            collection,
            out,
            sizes,
        } => puzzle_sets(&collection, &out, &sizes),
        Command::Gen { out, games, seed } => {
            let started = Instant::now();
            // Written a chunk at a time: a million games is about 700 MB of
            // text, which need not all be in memory at once.
            let file = std::fs::File::create(&out)
                .with_context(|| format!("creating {}", out.display()))?;
            let mut file = std::io::BufWriter::new(file);
            let bytes = generate::write_random_games(&mut file, games, seed)?;
            file.flush()?;
            println!(
                "Wrote {games} games ({:.1} MB) to {} in {:.1?}",
                bytes as f64 / 1e6,
                out.display(),
                started.elapsed()
            );
            Ok(())
        }
        Command::Bench { games, keep } => bench::run(games, keep),
        Command::Serve { port, db } => serve::run(port, db),
    }
}

fn import(db: PathBuf, files: Vec<PathBuf>, keep_duplicates: bool) -> Result<()> {
    let mut db = Database::open(&db).with_context(|| format!("opening {}", db.display()))?;
    let options = ImportOptions {
        skip_duplicates: !keep_duplicates,
        ..ImportOptions::default()
    };
    for file in files {
        let mut last = Instant::now();
        let stats = db
            .import_pgn_file(&file, &options, &mut |s| {
                if last.elapsed().as_secs_f64() > 1.0 {
                    eprint!(
                        "\r  {} games, {:.0} games/s ",
                        s.games,
                        s.games_per_second()
                    );
                    last = Instant::now();
                }
            })
            .with_context(|| format!("importing {}", file.display()))?;
        eprint!("\r");
        println!(
            "{}: {} games imported, {} duplicates skipped, {} with errors, {:.1} MB in {:.2?} ({:.0} games/s)",
            file.display(),
            stats.games,
            stats.duplicates,
            stats.with_errors,
            stats.bytes as f64 / 1e6,
            stats.elapsed,
            stats.games_per_second()
        );
    }
    Ok(())
}

fn stats(db: PathBuf) -> Result<()> {
    let db = open_existing(&db)?;
    let s = db.stats()?;
    let pct = |n: u64| {
        if s.games > 0 {
            100.0 * n as f64 / s.games as f64
        } else {
            0.0
        }
    };
    println!("{PRODUCT_NAME} database {}", db.dir().display());
    println!("  games          {}", s.games);
    println!("  players        {}", s.players);
    println!("  events         {}", s.events);
    println!(
        "  results        1-0 {:.1}%  draw {:.1}%  0-1 {:.1}%  unknown {:.1}%",
        pct(s.white_wins),
        pct(s.draws),
        pct(s.black_wins),
        pct(s.unknown_results)
    );
    if let (Some(a), Some(b)) = (s.first_year, s.last_year) {
        println!("  years          {a}-{b}");
    }
    println!("  annotated      {}", s.annotated);
    println!("  Chess960       {}", s.chess960);
    println!("  with errors    {}", s.truncated);
    println!(
        "  position index {} segments, {} positions, {:.1} MB",
        s.index_segments,
        s.index_keys,
        s.index_bytes as f64 / 1e6
    );
    println!("  game store     {:.1} MB", s.sqlite_bytes as f64 / 1e6);
    Ok(())
}

fn tree(db: PathBuf, position: PositionArgs, deep: bool, top: usize) -> Result<()> {
    let db = open_existing(&db)?;
    let pos = position.position()?.unwrap_or_else(Position::startpos);
    let started = Instant::now();
    let tree = db.tree(&pos, deep)?;
    let elapsed = started.elapsed();
    println!("{}", pos.to_fen());
    println!(
        "{} games ({}), {} ended here, {:.1?}",
        tree.games,
        match tree.source {
            TreeSource::Index => "position index",
            TreeSource::Scan => "full scan",
        },
        tree.ended_here,
        elapsed
    );
    if tree.games == 0 && tree.source == TreeSource::Index && !deep {
        println!("No game in the database reaches this position.");
        return Ok(());
    }
    println!(
        "{:<8} {:>9} {:>6} {:>7} {:>7} {:>7} {:>7} {:>8} {:>6}",
        "move", "games", "share", "1-0", "draw", "0-1", "score", "avg elo", "last"
    );
    for m in tree.moves.iter().take(top) {
        let total = (m.white_wins + m.draws + m.black_wins).max(1) as f64;
        println!(
            "{:<8} {:>9} {:>5.1}% {:>6.1}% {:>6.1}% {:>6.1}% {:>6.1}% {:>8} {:>6}",
            m.san,
            m.games,
            100.0 * m.games as f64 / tree.games.max(1) as f64,
            100.0 * m.white_wins as f64 / total,
            100.0 * m.draws as f64 / total,
            100.0 * m.black_wins as f64 / total,
            100.0 * m.score_for(pos.turn()).unwrap_or(0.0),
            m.avg_elo().map_or("-".to_owned(), |e| e.to_string()),
            if m.last_year > 0 {
                m.last_year.to_string()
            } else {
                "-".to_owned()
            },
        );
    }
    Ok(())
}

fn search(db: PathBuf, filters: SearchArgs) -> Result<()> {
    let query = filters.query()?;
    let db = open_existing(&db)?;
    let started = Instant::now();
    let result = db.search(&query)?;
    let elapsed = started.elapsed();
    println!(
        "{} games ({}, {:.1?}){}",
        result.total,
        match result.method {
            SearchMethod::Headers => "header search",
            SearchMethod::PositionIndex => "position index",
            SearchMethod::Scan => "full scan",
        },
        elapsed,
        if result.total > result.ids.len() {
            format!(", showing first {}", result.ids.len())
        } else {
            String::new()
        }
    );
    let elo = |e: Option<u16>| e.map_or(String::new(), |e| format!(" ({e})"));
    for g in db.headers(&result.ids)? {
        println!(
            "{:>8}  {}{} - {}{}  {}  {}  {}  {} plies",
            g.id,
            g.white,
            elo(g.white_elo),
            g.black,
            elo(g.black_elo),
            g.result.as_pgn(),
            g.event,
            g.date_string(),
            g.plies
        );
    }
    Ok(())
}

fn export(db: PathBuf, out: PathBuf, mut filters: SearchArgs) -> Result<()> {
    filters.limit = usize::MAX;
    let query = filters.query()?;
    let db = open_existing(&db)?;
    let result = db.search(&query)?;
    let mut file = std::io::BufWriter::new(
        std::fs::File::create(&out).with_context(|| format!("creating {}", out.display()))?,
    );
    for id in &result.ids {
        file.write_all(db.game(*id)?.to_pgn().as_bytes())?;
        file.write_all(b"\n")?;
    }
    file.flush()?;
    println!("Wrote {} games to {}", result.ids.len(), out.display());
    Ok(())
}

fn run_perft(depth: u32, fen: Option<String>, divide: bool) -> Result<()> {
    let pos = match fen {
        Some(f) => Position::from_fen(&f)?,
        None => Position::startpos(),
    };
    let started = Instant::now();
    let nodes = if divide {
        let mut total = 0;
        for (m, n) in perft_divide(&pos, depth) {
            println!("{}: {n}", pos.uci(m));
            total += n;
        }
        total
    } else {
        perft(&pos, depth)
    };
    let secs = started.elapsed().as_secs_f64();
    println!(
        "nodes {nodes}  time {secs:.3}s  {:.1} M nodes/s",
        nodes as f64 / secs.max(1e-9) / 1e6
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn move_lists_keep_castling_written_with_zeros() {
        assert_eq!(strip_move_number("12.e4"), "e4");
        assert_eq!(strip_move_number("3..."), "");
        assert_eq!(strip_move_number("0-0"), "0-0");
        assert_eq!(strip_move_number("0-0-0"), "0-0-0");
        let args = PositionArgs {
            fen: None,
            moves: Some("1.e4 e5 2. Nf3 Nc6 3.Bc4 Bc5 4. 0-0 nf6".into()),
        };
        let pos = args.position().unwrap().unwrap();
        assert_eq!(
            pos.to_fen(),
            "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 w kq - 6 5"
        );
    }
}
