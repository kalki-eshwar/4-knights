//! Iterative-deepening alpha-beta with quiescence search, check
//! extensions, repetition detection, killer moves and a move-ordering
//! table. Scores never come from the table, which keeps mate distances and
//! repetition draws exact.
//!
//! Draws inside the search follow the game's rules: a position that
//! repeats one from earlier in the search line (the side that repeated
//! could do so again), or that occurred twice before in the game (a
//! threefold repetition); the fifty-move rule; and positions where neither
//! side can ever mate. A position seen only once before the search started
//! is not a draw, as the game would go on.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use sq_rules::{Move, Position};

use crate::eval::{VALUE, evaluate};

pub(crate) const MATE: i32 = 30_000;
pub(crate) const INF: i32 = 32_000;
const MAX_PLY: usize = 96;
const ORDER_TABLE: usize = 1 << 18;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Score {
    /// Centipawns from the side to move's point of view.
    Cp(i32),
    /// Mate in this many moves; negative when the side to move is mated.
    Mate(i32),
}

impl Score {
    pub(crate) fn from_internal(v: i32) -> Score {
        if v.abs() >= MATE - MAX_PLY as i32 * 2 {
            let plies = MATE - v.abs();
            let moves = (plies + 1) / 2;
            Score::Mate(if v > 0 { moves } else { -moves })
        } else {
            Score::Cp(v)
        }
    }
}

#[derive(Clone, Debug)]
pub struct Limits {
    pub depth: u32,
    pub time: Option<Duration>,
    pub nodes: Option<u64>,
    /// Set from another thread to stop the search early; it then returns
    /// the best result found so far.
    pub stop: Option<Arc<AtomicBool>>,
    /// Kept at about the number of positions looked at so far, for a
    /// screen that shows the search at work between two depths.
    pub counter: Option<Arc<AtomicU64>>,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits {
            depth: 64,
            time: Some(Duration::from_millis(500)),
            nodes: None,
            stop: None,
            counter: None,
        }
    }
}

#[derive(Clone, Debug)]
pub struct SearchInfo {
    pub best: Option<Move>,
    pub score: Score,
    pub depth: u32,
    pub pv: Vec<Move>,
    pub nodes: u64,
    pub elapsed: Duration,
}

pub(crate) struct Searcher {
    pub nodes: u64,
    deadline: Option<Instant>,
    node_limit: Option<u64>,
    stop: Option<Arc<AtomicBool>>,
    counter: Option<Arc<AtomicU64>>,
    pub stopped: bool,
    /// Hashes of positions on the path from the game start to the node.
    pub path: Vec<u64>,
    /// Index in `path` of the position the search started from.
    root: usize,
    killers: [[Move; 2]; MAX_PLY],
    order: Vec<(u64, Move)>,
    pv: Vec<Vec<Move>>,
}

/// Value of the piece a move captures (0 for a quiet move). Castling is
/// stored as the king taking its own rook, and captures nothing.
fn victim_value(pos: &Position, m: Move) -> i32 {
    if m.is_castle() {
        return 0;
    }
    match pos.role_at(m.to()) {
        Some(r) => VALUE[r.index()],
        None if pos.role_at(m.from()) == Some(sq_rules::Role::Pawn)
            && m.from().file() != m.to().file() =>
        {
            VALUE[0]
        }
        None => 0,
    }
}

impl Searcher {
    /// A searcher for the position at the end of `history` (the hashes of
    /// the game's positions, oldest first, ending with the root).
    pub fn new(history: &[u64], limits: &Limits) -> Searcher {
        let started = Instant::now();
        Searcher {
            nodes: 0,
            deadline: limits.time.map(|t| started + t),
            node_limit: limits.nodes,
            stop: limits.stop.clone(),
            counter: limits.counter.clone(),
            stopped: false,
            path: history.to_vec(),
            root: history.len().saturating_sub(1),
            killers: [[Move::default(); 2]; MAX_PLY],
            order: vec![(0, Move::default()); ORDER_TABLE],
            pv: vec![Vec::new(); MAX_PLY + 1],
        }
    }

    fn check_limits(&mut self) {
        if self.nodes & 2047 == 0 {
            if let Some(c) = &self.counter {
                c.store(self.nodes, Ordering::Relaxed);
            }
            if let Some(d) = self.deadline
                && Instant::now() >= d
            {
                self.stopped = true;
            }
            if self
                .stop
                .as_ref()
                .is_some_and(|s| s.load(Ordering::Relaxed))
            {
                self.stopped = true;
            }
        }
        if let Some(n) = self.node_limit
            && self.nodes >= n
        {
            self.stopped = true;
        }
    }

    /// Whether the position at the end of `path` (with this hash) is a draw
    /// by repetition: it repeats a position inside the search line (after
    /// the root), or it occurred twice before. Only positions since the
    /// last capture or pawn move can repeat, and only those with the same
    /// side to move: an even number of plies back, at least four.
    fn is_repetition(&self, hash: u64, halfmoves: u32) -> bool {
        let current = self.path.len() - 1;
        let mut earlier = 0;
        for (back, &h) in self
            .path
            .iter()
            .rev()
            .enumerate()
            .take((halfmoves as usize).saturating_add(1))
            .skip(4)
            .step_by(2)
        {
            if h == hash {
                earlier += 1;
                if current - back > self.root || earlier >= 2 {
                    return true;
                }
            }
        }
        false
    }

    fn ordered(&self, pos: &Position, moves: &[Move], ply: usize) -> Vec<Move> {
        let slot = &self.order[(pos.hash() as usize) & (ORDER_TABLE - 1)];
        let hinted = (slot.0 == pos.hash()).then_some(slot.1);
        let mut scored: Vec<(i32, Move)> = moves
            .iter()
            .map(|&m| {
                let s = if Some(m) == hinted {
                    1_000_000
                } else if let Some(p) = m.promotion_role() {
                    900_000 + VALUE[p.index()]
                } else {
                    let victim = victim_value(pos, m);
                    if victim > 0 {
                        let attacker = pos.role_at(m.from()).map_or(0, |r| VALUE[r.index()]);
                        800_000 + victim * 10 - attacker / 10
                    } else if ply < MAX_PLY && self.killers[ply].contains(&m) {
                        700_000
                    } else {
                        0
                    }
                };
                (s, m)
            })
            .collect();
        scored.sort_by_key(|a| std::cmp::Reverse(a.0));
        scored.into_iter().map(|(_, m)| m).collect()
    }

    pub fn negamax(
        &mut self,
        pos: &Position,
        mut depth: i32,
        mut alpha: i32,
        beta: i32,
        ply: usize,
    ) -> i32 {
        self.nodes += 1;
        self.check_limits();
        if self.stopped {
            return 0;
        }
        self.pv[ply].clear();
        if ply > 0 {
            if self.is_repetition(pos.hash(), pos.halfmoves()) || pos.is_insufficient_material() {
                return 0;
            }
            // Checkmate on the hundredth half-move still wins.
            if pos.halfmoves() >= 100 {
                return if pos.is_checkmate() {
                    -MATE + ply as i32
                } else {
                    0
                };
            }
        }
        let in_check = pos.is_check();
        if in_check && ply < MAX_PLY / 2 {
            depth += 1;
        }
        if depth <= 0 || ply >= MAX_PLY - 1 {
            return self.quiesce(pos, alpha, beta, ply, 0);
        }
        let legal = pos.legal_moves();
        if legal.is_empty() {
            return if in_check { -MATE + ply as i32 } else { 0 };
        }
        let moves = self.ordered(pos, &legal, ply);
        let mut best = -INF;
        let mut best_move = moves[0];
        for m in moves {
            let child = pos.after(m);
            self.path.push(child.hash());
            let score = -self.negamax(&child, depth - 1, -beta, -alpha, ply + 1);
            self.path.pop();
            if self.stopped {
                return 0;
            }
            if score > best {
                best = score;
                best_move = m;
                if score > alpha {
                    alpha = score;
                    let (head, tail) = self.pv.split_at_mut(ply + 1);
                    head[ply].clear();
                    head[ply].push(m);
                    head[ply].extend_from_slice(&tail[0]);
                    if alpha >= beta {
                        if victim_value(pos, m) == 0 && ply < MAX_PLY {
                            self.killers[ply][1] = self.killers[ply][0];
                            self.killers[ply][0] = m;
                        }
                        break;
                    }
                }
            }
        }
        self.order[(pos.hash() as usize) & (ORDER_TABLE - 1)] = (pos.hash(), best_move);
        best
    }

    fn quiesce(
        &mut self,
        pos: &Position,
        mut alpha: i32,
        beta: i32,
        ply: usize,
        qdepth: u32,
    ) -> i32 {
        self.nodes += 1;
        self.check_limits();
        if self.stopped {
            return 0;
        }
        if ply < self.pv.len() {
            self.pv[ply].clear();
        }
        // A capture that leaves neither side able to mate is a dead draw.
        if pos.is_insufficient_material() {
            return 0;
        }
        let in_check = pos.is_check();
        let legal = pos.legal_moves();
        if legal.is_empty() {
            return if in_check { -MATE + ply as i32 } else { 0 };
        }
        if !in_check {
            let stand = evaluate(pos);
            if stand >= beta {
                return stand;
            }
            alpha = alpha.max(stand);
        }
        if ply >= MAX_PLY - 1 || qdepth > 12 {
            return evaluate(pos);
        }
        let candidates: Vec<Move> = legal
            .iter()
            .copied()
            .filter(|&m| in_check || victim_value(pos, m) > 0 || m.promotion_role().is_some())
            .collect();
        let mut best = if in_check { -INF } else { alpha };
        for m in self.ordered(pos, &candidates, MAX_PLY) {
            let child = pos.after(m);
            let score = -self.quiesce(&child, -beta, -alpha, ply + 1, qdepth + 1);
            if self.stopped {
                return 0;
            }
            if score > best {
                best = score;
                if score > alpha {
                    alpha = score;
                    if alpha >= beta {
                        break;
                    }
                }
            }
        }
        best
    }
}

/// Searches `pos`. `history` holds the hashes of earlier positions in the
/// game (oldest first, ending with `pos`) for repetition detection.
pub fn search(pos: &Position, history: &[u64], limits: &Limits) -> SearchInfo {
    search_reporting(pos, history, limits, &mut |_| {})
}

/// [`search`], which also hands over what it has found after each depth.
pub fn search_reporting(
    pos: &Position,
    history: &[u64],
    limits: &Limits,
    report: &mut dyn FnMut(&SearchInfo),
) -> SearchInfo {
    let started = Instant::now();
    let mut path = history.to_vec();
    if path.last() != Some(&pos.hash()) {
        path.push(pos.hash());
    }
    let mut s = Searcher::new(&path, limits);
    let mut info = SearchInfo {
        best: pos.legal_moves().first().copied(),
        score: Score::Cp(if pos.is_insufficient_material() {
            0
        } else {
            evaluate(pos)
        }),
        depth: 0,
        pv: Vec::new(),
        nodes: 0,
        elapsed: Duration::ZERO,
    };
    if info.best.is_none() {
        info.score = if pos.is_check() {
            Score::Mate(0)
        } else {
            Score::Cp(0)
        };
        return info;
    }
    for depth in 1..=limits.depth.max(1) {
        let score = s.negamax(pos, depth as i32, -INF, INF, 0);
        if s.stopped {
            break;
        }
        info.depth = depth;
        info.score = Score::from_internal(score);
        info.pv = s.pv[0].clone();
        info.best = info.pv.first().copied().or(info.best);
        info.nodes = s.nodes;
        info.elapsed = started.elapsed();
        report(&info);
        // A found mate cannot get shorter with more depth.
        if matches!(info.score, Score::Mate(n) if n > 0 && (n * 2 - 1) as u32 <= depth) {
            break;
        }
    }
    info.nodes = s.nodes;
    info.elapsed = started.elapsed();
    info
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixed(depth: u32) -> Limits {
        Limits {
            depth,
            time: None,
            nodes: None,
            stop: None,
            counter: None,
        }
    }

    #[test]
    fn finds_mate_in_one_and_two() {
        let pos = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(4));
        assert_eq!(info.score, Score::Mate(1));
        assert_eq!(pos.san(info.best.unwrap()), "Ra8#");
        let pos = Position::from_fen("k7/8/2K5/8/8/8/8/7R w - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(6));
        assert_eq!(info.score, Score::Mate(2), "{info:?}");
        let pos = Position::from_fen("8/8/8/2R5/8/8/k2K4/8 w - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(8));
        assert_eq!(info.score, Score::Mate(3), "{info:?}");
        assert_eq!(info.pv.len(), 5, "{info:?}");
    }

    #[test]
    fn each_finished_depth_is_reported() {
        let mut depths = Vec::new();
        let info = search_reporting(&Position::startpos(), &[], &fixed(4), &mut |i| {
            assert!(i.best.is_some() && i.nodes > 0);
            depths.push(i.depth);
        });
        assert_eq!(depths, [1, 2, 3, 4]);
        assert_eq!(info.depth, 4);
    }

    #[test]
    fn wins_material_and_sees_mated() {
        // The black queen on d4 hangs to the knight fork... simply capture it.
        let pos = Position::from_fen("4k3/8/8/8/3q4/8/4N3/4K3 w - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(4));
        assert_eq!(pos.san(info.best.unwrap()), "Nxd4");
        let mated = Position::from_fen("R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1").unwrap();
        assert_eq!(search(&mated, &[], &fixed(3)).score, Score::Mate(0));
    }

    /// Hashes of the positions from `fen` through `moves` (UCI), and the
    /// last position.
    fn line(fen: &str, moves: &[&str]) -> (Position, Vec<u64>) {
        let mut pos = Position::from_fen(fen).unwrap();
        let mut hashes = vec![pos.hash()];
        for uci in moves {
            pos = pos.after(pos.parse_uci(uci).unwrap());
            hashes.push(pos.hash());
        }
        (pos, hashes)
    }

    /// White, a queen down, to move with the knight on b1 and the black
    /// king on h8.
    const QUEEN_DOWN: &str = "7k/8/8/7q/8/8/8/KN6 w - - 0 1";

    #[test]
    fn threefold_repetition_is_a_draw() {
        // Nc3 with the king on h8 has happened twice (the second time via
        // a4), so Nc3 now repeats it a third time.
        let (pos, history) = line(
            QUEEN_DOWN,
            &[
                "b1c3", "h8g8", "c3a4", "g8h8", "a4c3", "h8g8", "c3b1", "g8h8",
            ],
        );
        for depth in 1..=3 {
            let info = search(&pos, &history, &fixed(depth));
            assert_eq!(info.score, Score::Cp(0), "depth {depth}");
            assert_eq!(pos.san(info.best.unwrap()), "Nc3", "depth {depth}");
        }
        // Without the history nothing repeats and the queen deficit shows.
        let info = search(&pos, &[], &fixed(2));
        assert!(matches!(info.score, Score::Cp(cp) if cp < -400), "{info:?}");
    }

    #[test]
    fn a_position_seen_once_before_the_search_is_not_a_draw() {
        // Nc3 would repeat a position for the second time only: the game
        // goes on, so White is still a queen down.
        let (pos, history) = line(QUEEN_DOWN, &["b1c3", "h8g8", "c3b1", "g8h8"]);
        for depth in 1..=4 {
            let info = search(&pos, &history, &fixed(depth));
            assert!(
                matches!(info.score, Score::Cp(cp) if cp < -400),
                "depth {depth}: {info:?}"
            );
        }
    }

    #[test]
    fn repetitions_count_inside_the_search_and_before_it() {
        let limits = fixed(1);
        // Game positions 1 to 7; the search started at 7 and has reached
        // 8, 9, 10, 11 (the node being searched).
        let mut s = Searcher::new(&[1, 2, 3, 4, 5, 6, 7], &limits);
        s.path.extend([8, 9, 10, 11]);
        // The root, four plies back, has been seen once: the game goes on.
        assert!(!s.is_repetition(7, 100));
        // Before the root, seen once: not a draw either.
        assert!(!s.is_repetition(5, 100) && !s.is_repetition(3, 100));
        // Two plies back is too recent to be the same position.
        assert!(!s.is_repetition(9, 100));
        s.path.push(12);
        // 8 is four plies back, inside the search line: a draw, since the
        // side that allowed the repetition could repeat it again.
        assert!(s.is_repetition(8, 100));
        // Positions with the other side to move never match.
        assert!(!s.is_repetition(9, 100) && !s.is_repetition(11, 100));
        // A capture or pawn move three plies ago cuts the history.
        assert!(!s.is_repetition(8, 3));

        // Seen twice before the root: a threefold repetition.
        let mut s = Searcher::new(&[1, 2, 3, 4, 1, 2, 3, 4], &limits);
        s.path.push(1);
        assert!(s.is_repetition(1, 100));
        assert!(!s.is_repetition(1, 4), "only one earlier inside the window");
    }

    #[test]
    fn castling_is_not_a_capture() {
        let pos = Position::from_fen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1").unwrap();
        let castles: Vec<Move> = pos
            .legal_moves()
            .iter()
            .copied()
            .filter(|m| m.is_castle())
            .collect();
        assert_eq!(castles.len(), 2);
        for m in castles {
            assert_eq!(victim_value(&pos, m), 0, "{}", pos.san(m));
        }
        // Chess960: the king on b1 castles queenside onto the rook on a1.
        let pos = Position::from_fen("rk5r/8/8/8/8/8/8/RK5R w KQkq - 0 1").unwrap();
        assert!(
            pos.legal_moves()
                .iter()
                .filter(|m| m.is_castle())
                .all(|&m| victim_value(&pos, m) == 0)
        );
    }

    #[test]
    fn dead_positions_are_draws() {
        // Knight against a bare king can never mate.
        let pos = Position::from_fen("8/8/4k3/8/8/4KN2/8/8 w - - 0 1").unwrap();
        assert_eq!(search(&pos, &[], &fixed(4)).score, Score::Cp(0));
        // Taking the queen leaves a bishop against a bare king: a draw,
        // not a bishop up.
        let pos = Position::from_fen("4k3/8/8/8/3q4/8/1B6/4K3 w - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(3));
        assert_eq!(pos.san(info.best.unwrap()), "Bxd4");
        assert_eq!(info.score, Score::Cp(0));
    }

    #[test]
    fn mate_on_the_hundredth_half_move_is_not_a_draw() {
        let pos = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 99 80").unwrap();
        let info = search(&pos, &[], &fixed(2));
        assert_eq!(info.score, Score::Mate(1));
        assert_eq!(pos.san(info.best.unwrap()), "Ra8#");
    }

    #[test]
    fn mates_are_signed_for_the_side_to_move() {
        // Black to move mates in one.
        let pos = Position::from_fen("r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(3));
        assert_eq!(info.score, Score::Mate(1));
        assert_eq!(pos.san(info.best.unwrap()), "Ra1#");
        // After 1.Kb6 Black is mated next move, whatever it plays.
        let pos = Position::from_fen("k7/8/1K6/8/8/8/8/7R b - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(4));
        assert_eq!(info.score, Score::Mate(-1), "{info:?}");
        assert_eq!(info.pv.len(), 2, "{info:?}");
        assert!(pos.after(info.pv[0]).after(info.pv[1]).is_checkmate());
    }

    #[test]
    fn underpromotion_and_en_passant() {
        // Only the knight promotion mates; a queen on f8 gives no check.
        let pos = Position::from_fen("6bn/5Ppk/7p/8/8/8/8/K7 w - - 0 1").unwrap();
        let info = search(&pos, &[], &fixed(3));
        assert_eq!(info.score, Score::Mate(1));
        assert_eq!(pos.san(info.best.unwrap()), "f8=N#");
        // The pawn that just moved two squares gives check, and taking it
        // en passant is the only legal move.
        let pos = Position::from_fen("8/8/R7/4k3/2PPp3/2P5/8/K4R2 b - d3 0 1").unwrap();
        assert_eq!(pos.legal_moves().len(), 1);
        let info = search(&pos, &[], &fixed(3));
        assert_eq!(pos.san(info.best.unwrap()), "exd3");
        assert_eq!(info.pv.first(), info.best.as_ref());
    }

    #[test]
    fn stops_when_told() {
        let stop = Arc::new(AtomicBool::new(false));
        let limits = Limits {
            depth: 64,
            time: None,
            nodes: None,
            stop: Some(Arc::clone(&stop)),
            counter: None,
        };
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            stop.store(true, Ordering::Relaxed);
        });
        let started = Instant::now();
        let info = search(&Position::startpos(), &[], &limits);
        stopper.join().unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        assert!(info.best.is_some() && info.depth >= 1, "{info:?}");
        // Stopped before it started: still a legal move to show.
        let stop = Arc::new(AtomicBool::new(true));
        let limits = Limits {
            stop: Some(stop),
            ..fixed(64)
        };
        let pos = Position::startpos();
        let info = search(&pos, &[], &limits);
        assert!(pos.is_legal(info.best.unwrap()));
    }

    #[test]
    fn fits_a_small_thread_stack() {
        // Phones give secondary threads 512 KiB; the search's depth is
        // bounded by MAX_PLY, so far less is needed.
        let worker = std::thread::Builder::new()
            .stack_size(256 * 1024)
            .spawn(|| {
                let pos = Position::from_fen("1q2k3/8/8/8/8/8/8/1Q2K2Q w - - 0 1").unwrap();
                let limits = Limits {
                    nodes: Some(400_000),
                    ..fixed(64)
                };
                search(&pos, &[], &limits).depth
            })
            .unwrap();
        assert!(worker.join().unwrap() >= 3);
    }

    #[test]
    fn respects_time_limit() {
        let limits = Limits {
            depth: 64,
            time: Some(Duration::from_millis(100)),
            nodes: None,
            stop: None,
            counter: None,
        };
        let info = search(&Position::startpos(), &[], &limits);
        assert!(
            info.elapsed < Duration::from_millis(400),
            "{:?}",
            info.elapsed
        );
        assert!(info.best.is_some() && info.depth >= 3);
    }
}
