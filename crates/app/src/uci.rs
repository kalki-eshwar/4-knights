//! UCI engines: the Stockfish inside the program, and any others the user
//! adds (Lc0, ...), which run as separate programs.
//!
//! An added engine is a program the user chose; this talks to it over its
//! standard input and output with the UCI protocol. The built-in Stockfish
//! (see `sq-stockfish`) speaks the same protocol through in-memory queues.
//! Either way one engine stays running between analyses, so its tables and
//! network stay loaded.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use sq_engine::Score;

/// The path that names the Stockfish compiled into the program.
pub const BUILTIN_STOCKFISH: &str = "builtin:stockfish";

/// How long an engine may take to answer `uci` and `isready`: networks
/// load from disk first.
const START_WAIT: Duration = Duration::from_secs(15);

/// How often a search in progress reports what it has found so far.
const UPDATE_EVERY: Duration = Duration::from_millis(250);

/// How long an engine may take to end a search once told to `stop`.
const STOP_WAIT: Duration = Duration::from_secs(3);

/// One line of an analysis: the engine's thoughts on one candidate move.
#[derive(Clone, Debug, PartialEq)]
pub struct Info {
    pub multipv: u32,
    pub depth: u32,
    pub nodes: u64,
    pub seldepth: u32,
    pub nps: u64,
    /// Hash table fill, in tenths of a percent (UCI's `hashfull`).
    pub hashfull: u32,
    pub tbhits: u64,
    /// Engine's own search time in milliseconds.
    pub time: u64,
    /// From the point of view of the side to move.
    pub score: Score,
    /// Moves in UCI notation.
    pub pv: Vec<String>,
}

/// An option an engine declares with `option name ... type ...`.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct EngineOption {
    pub name: String,
    /// "spin", "check", "combo", "string" or "button".
    pub kind: String,
    pub default: String,
    pub min: Option<i64>,
    pub max: Option<i64>,
    pub vars: Vec<String>,
}

/// Reads the text after `option name `, such as
/// `Hash type spin default 16 min 1 max 33554432`.
pub fn parse_option(rest: &str) -> Option<EngineOption> {
    let (name, tail) = rest.split_once(" type ")?;
    let mut words = tail.split_whitespace();
    let kind = words.next()?.to_owned();
    let mut opt = EngineOption {
        name: name.trim().to_owned(),
        kind,
        default: String::new(),
        min: None,
        max: None,
        vars: Vec::new(),
    };
    #[derive(PartialEq)]
    enum Field {
        None,
        Default,
    }
    let mut field = Field::None;
    let mut default: Vec<&str> = Vec::new();
    while let Some(w) = words.next() {
        match w {
            "default" => field = Field::Default,
            "min" => {
                opt.min = words.next().and_then(|v| v.parse().ok());
                field = Field::None;
            }
            "max" => {
                opt.max = words.next().and_then(|v| v.parse().ok());
                field = Field::None;
            }
            "var" => {
                if let Some(v) = words.next() {
                    opt.vars.push(v.to_owned());
                }
                field = Field::None;
            }
            other if field == Field::Default => default.push(other),
            _ => {}
        }
    }
    opt.default = default.join(" ");
    Some(opt)
}

/// The logical cores of this computer.
pub fn cores() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get())
}

/// The threads an engine gets when the user has not chosen: half the cores.
pub fn default_threads() -> usize {
    (cores() / 2).max(1)
}

/// The threads for one of `share` engines analysing side by side on `cores`
/// cores: what was chosen for it, but no more than an even share, or the
/// greediest engine would leave the others standing still. One core always
/// stays free: an engine on all of them, or on more threads than there are
/// cores, holds up everything else on the computer, this program's own
/// screen included.
pub fn shared_threads(chosen: usize, share: usize, cores: usize) -> usize {
    let free = cores.saturating_sub(1).max(1);
    chosen.min(free).min(cores / share.max(1)).max(1)
}

/// Lets everything else on the computer go before the program `pid`: an engine
/// takes all the time there is, and must not take it from the screen.
fn give_way(pid: u32) {
    if cfg!(unix) {
        let _ = Command::new("renice")
            .args(["-n", "10", "-p", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// What a finished (or stopped) search found.
#[derive(Debug)]
pub struct Found {
    /// The last report for each candidate line, best first.
    pub lines: Vec<Info>,
    pub best: Option<String>,
    pub elapsed: Duration,
}

/// How commands reach the engine.
enum Link {
    /// A program of its own.
    Process { child: Child, stdin: ChildStdin },
    /// The Stockfish inside this program.
    Builtin(sq_stockfish::Stockfish),
}

pub struct UciEngine {
    path: PathBuf,
    link: Link,
    lines: Receiver<String>,
    pub name: String,
    /// Options the engine says it has.
    options: Vec<String>,
    /// The options in full, for the engine settings screen.
    pub declared: Vec<EngineOption>,
    /// The values last sent for options set by the user.
    applied: std::collections::HashMap<String, String>,
    multipv: u32,
    /// A search was started and its `bestmove` has not been read yet.
    searching: bool,
}

impl UciEngine {
    /// Starts the program at `path` and says `uci` to it.
    pub fn start(path: &Path) -> Result<UciEngine, String> {
        let meta = std::fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
        if !meta.is_file() {
            return Err(format!("{} is not a program.", path.display()));
        }
        let mut command = Command::new(path);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // The engine keeps its own files (networks, books) beside it.
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            command.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // No console window, and below the usual priority (see `give_way`).
            command.creation_flags(0x0800_0000 | 0x0000_4000);
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("Could not start {}: {e}", path.display()))?;
        // Before it starts its threads: they take after it.
        give_way(child.id());
        let stdin = child.stdin.take().ok_or("The engine has no input.")?;
        let stdout = child.stdout.take().ok_or("The engine has no output.")?;
        let (send, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        let mut engine = UciEngine {
            path: path.to_owned(),
            link: Link::Process { child, stdin },
            lines,
            name: path
                .file_stem()
                .map_or_else(|| "UCI engine".into(), |n| n.to_string_lossy().into_owned()),
            options: Vec::new(),
            declared: Vec::new(),
            applied: std::collections::HashMap::new(),
            multipv: 1,
            searching: false,
        };
        engine.handshake()?;
        Ok(engine)
    }

    /// Starts the Stockfish that is part of the program.
    pub fn start_builtin() -> Result<UciEngine, String> {
        let (stockfish, lines) = sq_stockfish::Stockfish::start()?;
        let mut engine = UciEngine {
            path: PathBuf::from(BUILTIN_STOCKFISH),
            link: Link::Builtin(stockfish),
            lines,
            name: sq_stockfish::VERSION.into(),
            options: Vec::new(),
            declared: Vec::new(),
            applied: std::collections::HashMap::new(),
            multipv: 1,
            searching: false,
        };
        engine.handshake()?;
        // Not offered to the user: they would make the engine write a log
        // file or read a network from anywhere on this computer.
        engine
            .declared
            .retain(|o| o.name != "Debug Log File" && o.name != "EvalFile");
        Ok(engine)
    }

    fn handshake(&mut self) -> Result<(), String> {
        let not_one = format!(
            "{} did not answer `uci`. Is it a UCI chess engine?",
            self.path.display()
        );
        // A program that is no engine may be gone before it is spoken to.
        self.send("uci").map_err(|_| not_one.clone())?;
        let deadline = Instant::now() + START_WAIT;
        loop {
            let line = self.next_line(deadline).ok_or_else(|| not_one.clone())?;
            let line = line.trim();
            if line == "uciok" {
                break;
            }
            if let Some(name) = line.strip_prefix("id name ") {
                self.name = name.trim().to_owned();
            } else if let Some(rest) = line.strip_prefix("option name ") {
                // "option name Hash type spin ..."
                let name = rest.split(" type ").next().unwrap_or(rest);
                self.options.push(name.trim().to_owned());
                if let Some(o) = parse_option(rest) {
                    self.declared.push(o);
                }
            }
        }
        // The usual strength settings, where the engine has them.
        if self.has_option("Threads") {
            let threads = default_threads().to_string();
            self.send(&format!("setoption name Threads value {threads}"))?;
            self.applied.insert("Threads".into(), threads);
        }
        if self.has_option("Hash") {
            // Phones have less memory to spare.
            let mb = if cfg!(any(target_os = "ios", target_os = "android")) {
                64
            } else {
                256
            };
            self.send(&format!("setoption name Hash value {mb}"))?;
        }
        self.ready()
    }

    /// Sends the options the user chose that differ from what the engine
    /// has been given. Unknown names and `button` options are skipped.
    pub fn apply_options(
        &mut self,
        wanted: &std::collections::HashMap<String, String>,
    ) -> Result<(), String> {
        let mut changed = false;
        let mut names: Vec<&String> = wanted.keys().collect();
        names.sort();
        for name in names {
            let value = &wanted[name];
            let Some(decl) = self.declared.iter().find(|o| &o.name == name) else {
                continue;
            };
            if decl.kind == "button" || self.applied.get(name) == Some(value) {
                continue;
            }
            // Keep a line break out of the command.
            if name.contains(['\n', '\r']) || value.contains(['\n', '\r']) {
                continue;
            }
            if !changed {
                self.finish_search()?;
                changed = true;
            }
            let shown = if value.is_empty() { "<empty>" } else { value };
            self.send(&format!("setoption name {name} value {shown}"))?;
            if name == "MultiPV" {
                self.multipv = value.parse().unwrap_or(self.multipv);
            }
            self.applied.insert(name.clone(), value.clone());
        }
        if changed {
            self.ready()?;
        }
        Ok(())
    }

    fn has_option(&self, name: &str) -> bool {
        self.options.iter().any(|o| o == name)
    }

    fn send(&mut self, line: &str) -> Result<(), String> {
        match &mut self.link {
            Link::Process { stdin, .. } => writeln!(stdin, "{line}")
                .and_then(|()| stdin.flush())
                .map_err(|_| format!("{} has stopped.", self.name)),
            Link::Builtin(stockfish) => {
                stockfish.send(line);
                Ok(())
            }
        }
    }

    /// The next line the engine prints, or None at the deadline or when
    /// the engine has gone.
    fn next_line(&mut self, deadline: Instant) -> Option<String> {
        let wait = deadline.saturating_duration_since(Instant::now());
        self.lines.recv_timeout(wait).ok()
    }

    fn ready(&mut self) -> Result<(), String> {
        self.send("isready")?;
        let deadline = Instant::now() + START_WAIT;
        loop {
            match self.next_line(deadline) {
                Some(l) if l.trim() == "readyok" => return Ok(()),
                Some(_) => {}
                None => return Err(format!("{} did not become ready.", self.name)),
            }
        }
    }

    /// Ends the search in progress, if there is one, and waits for its
    /// `bestmove`.
    fn finish_search(&mut self) -> Result<(), String> {
        if !self.searching {
            return Ok(());
        }
        self.send("stop")?;
        let deadline = Instant::now() + STOP_WAIT;
        while let Some(line) = self.next_line(deadline) {
            if line.starts_with("bestmove") {
                self.searching = false;
                return Ok(());
            }
        }
        Err(format!("{} would not stop searching.", self.name))
    }

    /// Looks at the position for `movetime` (None: with no limit) or as far
    /// as `depth`, or until `stop` is set, with `multipv` candidate lines. `position` is a UCI `position` command
    /// body, such as `fen <FEN> moves e2e4 e7e5`.
    pub fn analyse(
        &mut self,
        position: &str,
        multipv: u32,
        movetime: Option<Duration>,
        depth: Option<u32>,
        stop: &AtomicBool,
        on_update: &mut dyn FnMut(&[Info], Duration),
    ) -> Result<Found, String> {
        self.finish_search()?;
        if multipv != self.multipv && self.has_option("MultiPV") {
            self.send(&format!("setoption name MultiPV value {multipv}"))?;
            self.multipv = multipv;
        }
        // Anything left over from before belongs to no search now.
        while self.lines.try_recv().is_ok() {}
        self.send(&format!("position {position}"))?;
        let mut go = String::from("go");
        if let Some(d) = depth {
            go += &format!(" depth {}", d.max(1));
        }
        if let Some(t) = movetime {
            go += &format!(" movetime {}", t.as_millis().max(1));
        }
        if depth.is_none() && movetime.is_none() {
            go += " infinite";
        }
        self.send(&go)?;
        self.searching = true;
        let started = Instant::now();
        let mut latest: Vec<Info> = Vec::new();
        let best;
        let mut stopped = false;
        // What has been reported so far is passed on now and then, so that a
        // long search shows its depth climbing rather than only its end.
        let mut told = Instant::now();
        let mut changed = false;
        // The engine should end by itself at `movetime`; this is for one
        // that does not. A search with no limit has none until it is stopped.
        let mut deadline = movetime.map(|t| started + t + STOP_WAIT);
        loop {
            if !stopped && stop.load(Ordering::Relaxed) {
                stopped = true;
                self.send("stop")?;
                let soon = Instant::now() + STOP_WAIT;
                deadline = Some(deadline.map_or(soon, |d| d.min(soon)));
            }
            let tick = Duration::from_millis(15);
            let wait = deadline.map_or(tick, |d| {
                d.saturating_duration_since(Instant::now()).min(tick)
            });
            match self.lines.recv_timeout(wait) {
                Ok(line) => {
                    if let Some(info) = parse_info(&line) {
                        let slot = info.multipv as usize - 1;
                        if latest.len() <= slot {
                            latest.resize(slot + 1, info.clone());
                        }
                        // A line of shallower depth than one already seen
                        // is not news (engines report each depth in turn).
                        if info.depth >= latest[slot].depth || latest[slot].pv.is_empty() {
                            latest[slot] = info;
                            changed = true;
                        }
                    } else if let Some(rest) = line.trim().strip_prefix("bestmove") {
                        best = rest
                            .split_whitespace()
                            .next()
                            .filter(|m| *m != "(none)" && *m != "0000")
                            .map(str::to_owned);
                        self.searching = false;
                        break;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if deadline.is_some_and(|d| Instant::now() >= d) {
                        return Err(format!("{} did not finish its search.", self.name));
                    }
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(format!("{} has stopped.", self.name));
                }
            }
            if changed && told.elapsed() >= UPDATE_EVERY {
                let seen: Vec<Info> = latest
                    .iter()
                    .filter(|i| !i.pv.is_empty())
                    .cloned()
                    .collect();
                if !seen.is_empty() {
                    on_update(&seen, started.elapsed());
                }
                told = Instant::now();
                changed = false;
            }
        }
        latest.retain(|i| !i.pv.is_empty());
        Ok(Found {
            lines: latest,
            best,
            elapsed: started.elapsed(),
        })
    }
}

impl Drop for UciEngine {
    fn drop(&mut self) {
        // The built-in engine is stopped by its own drop.
        let Link::Process { child, stdin } = &mut self.link else {
            return;
        };
        let _ = writeln!(stdin, "quit");
        let _ = stdin.flush();
        // Given a moment to leave by itself, then made to.
        let until = Instant::now() + Duration::from_millis(300);
        while Instant::now() < until {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Reads an `info` line that carries a score and a line of play, such as
/// `info depth 18 seldepth 24 multipv 2 score cp 31 nodes 1234567 nps 2000000 pv e2e4 e7e5`.
/// Other lines (`info string ...`, `currmove`, bounds that are not exact)
/// give None.
pub fn parse_info(line: &str) -> Option<Info> {
    let mut words = line.split_whitespace();
    if words.next()? != "info" {
        return None;
    }
    let mut info = Info {
        multipv: 1,
        depth: 0,
        nodes: 0,
        seldepth: 0,
        nps: 0,
        hashfull: 0,
        tbhits: 0,
        time: 0,
        score: Score::Cp(0),
        pv: Vec::new(),
    };
    let mut scored = false;
    while let Some(word) = words.next() {
        match word {
            "depth" => info.depth = words.next()?.parse().ok()?,
            "multipv" => info.multipv = words.next()?.parse::<u32>().ok()?.max(1),
            "nodes" => info.nodes = words.next()?.parse().ok()?,
            "seldepth" => info.seldepth = words.next()?.parse().ok()?,
            "nps" => info.nps = words.next()?.parse().ok()?,
            "hashfull" => info.hashfull = words.next()?.parse().ok()?,
            "tbhits" => info.tbhits = words.next()?.parse().ok()?,
            "time" => info.time = words.next()?.parse().ok()?,
            "score" => {
                let kind = words.next()?;
                let value: i32 = words.next()?.parse().ok()?;
                info.score = match kind {
                    "cp" => Score::Cp(value),
                    "mate" => Score::Mate(value),
                    _ => return None,
                };
                scored = true;
            }
            // A bound is a guess, not the engine's answer for the move.
            "lowerbound" | "upperbound" => return None,
            "string" => return None,
            "pv" => {
                info.pv = words.map(str::to_owned).collect();
                break;
            }
            _ => {}
        }
    }
    (scored && !info.pv.is_empty()).then_some(info)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stockfish_info_line_is_read() {
        let i = parse_info(
            "info depth 18 seldepth 24 multipv 2 score cp -31 nodes 1234567 nps 2000000 \
             hashfull 12 tbhits 0 time 617 pv e7e5 g1f3 b8c6",
        )
        .unwrap();
        assert_eq!((i.depth, i.multipv, i.nodes), (18, 2, 1_234_567));
        assert_eq!(i.score, Score::Cp(-31));
        assert_eq!(i.pv, ["e7e5", "g1f3", "b8c6"]);
    }

    #[test]
    fn engines_side_by_side_share_the_cores() {
        assert_eq!(shared_threads(8, 1, 12), 8, "alone, as chosen");
        assert_eq!(shared_threads(16, 1, 12), 11, "one core stays free");
        assert_eq!(shared_threads(4, 0, 1), 1);
        assert_eq!(shared_threads(16, 2, 12), 6);
        assert_eq!(shared_threads(2, 2, 12), 2, "never more than chosen");
        assert_eq!(shared_threads(8, 4, 2), 1, "always one");
    }

    #[test]
    fn mates_are_read_and_the_first_line_is_the_default() {
        let i = parse_info("info depth 30 score mate -3 nodes 9 pv h4h2").unwrap();
        assert_eq!(i.score, Score::Mate(-3));
        assert_eq!(i.multipv, 1);
    }

    #[test]
    fn lines_without_an_answer_are_skipped() {
        for line in [
            "info string NNUE evaluation using nn-1234.nnue",
            "info depth 5 currmove e2e4 currmovenumber 1",
            "info depth 12 score cp 20 lowerbound nodes 5 pv e2e4",
            "info depth 12 score cp 20 upperbound nodes 5 pv e2e4",
            "info depth 12 score cp 20 nodes 5",
            "bestmove e2e4 ponder e7e5",
            "readyok",
        ] {
            assert_eq!(parse_info(line), None, "{line}");
        }
    }

    #[test]
    fn a_line_with_junk_numbers_is_skipped_not_a_panic() {
        assert_eq!(parse_info("info depth x score cp 1 pv e2e4"), None);
        assert_eq!(parse_info("info depth 3 score cp"), None);
        assert_eq!(
            parse_info("info multipv 0 depth 3 score cp 1 pv e2e4")
                .unwrap()
                .multipv,
            1
        );
    }
}

#[cfg(test)]
mod reuse {
    use super::*;

    /// What was searched before a move is used after it: the next position is
    /// searched to the same depth with far fewer nodes than by a fresh engine.
    #[test]
    fn the_search_goes_on_from_the_last_position() {
        let options = [("Threads".to_owned(), "1".to_owned())].into();
        let nodes = |engine: &mut UciEngine, position: &str, depth: u32| {
            let stop = AtomicBool::new(false);
            let f = engine
                .analyse(position, 1, None, Some(depth), &stop, &mut |_, _| {})
                .unwrap();
            f.lines[0].nodes
        };
        let start = "fen r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3";
        let after = format!("{start} moves g8f6");
        let _one_at_a_time = crate::tests::STOCKFISH_TESTS
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut fresh = UciEngine::start_builtin().unwrap();
        fresh.apply_options(&options).unwrap();
        let cold = nodes(&mut fresh, &after, 14);
        drop(fresh);
        let mut engine = UciEngine::start_builtin().unwrap();
        engine.apply_options(&options).unwrap();
        nodes(&mut engine, start, 16);
        let warm = nodes(&mut engine, &after, 14);
        println!("cold {cold}, warm {warm}");
        assert!(warm < cold, "warm {warm}, cold {cold}");
    }
}
