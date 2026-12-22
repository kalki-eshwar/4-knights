//! Bot opponents. Low levels search shallowly and add noise to their
//! judgement, so they make human-looking mistakes; high levels play the
//! engine's best move with more thinking time.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sq_rules::{Move, Position};

use crate::search::{INF, Limits, Score, Searcher, search};

/// (name, depth, think time in ms, noise in centipawns) per level, 1-based.
pub const BOT_LEVELS: [(&str, u32, u64, i32); 8] = [
    ("Beginner", 1, 0, 250),
    ("Novice", 2, 0, 150),
    ("Casual", 2, 0, 70),
    ("Club", 3, 0, 35),
    ("Strong club", 64, 250, 10),
    ("Expert", 64, 600, 0),
    ("Master", 64, 1500, 0),
    ("Maximum", 64, 4000, 0),
];

struct Rng(u64);

impl Rng {
    fn new() -> Rng {
        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(1, |d| d.as_nanos() as u64);
        Rng(seed | 1)
    }

    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn noise(&mut self, amplitude: i32) -> i32 {
        if amplitude == 0 {
            return 0;
        }
        (self.next() % (2 * amplitude as u64 + 1)) as i32 - amplitude
    }
}

/// The bot's move at `level` (1-8). `history` holds hashes of earlier
/// positions in the game, oldest first.
pub fn bot_move(pos: &Position, history: &[u64], level: u8) -> Option<Move> {
    let (_, depth, time_ms, noise) = BOT_LEVELS[(level.clamp(1, 8) - 1) as usize];
    let legal = pos.legal_moves();
    if legal.len() <= 1 {
        return legal.first().copied();
    }
    let mut noisy_depth = depth;
    let mut fallback = None;
    if noise == 0 || time_ms > 0 {
        let limits = Limits {
            depth,
            time: (time_ms > 0).then(|| Duration::from_millis(time_ms)),
            nodes: None,
            stop: None,
            counter: None,
        };
        let info = search(pos, history, &limits);
        // Never miss a forced mate, whatever the noise.
        if noise == 0 || matches!(info.score, Score::Mate(n) if n > 0) {
            return info.best;
        }
        // Re-score each move at a depth the time budget showed is affordable.
        noisy_depth = info.depth.saturating_sub(1).clamp(1, 4);
        fallback = info.best;
    }
    // Score every move with a shallow search, then pick the best after
    // adding noise. Same convention as `search`: the path ends with the
    // current position, which callers may already have included in
    // `history`.
    let mut path = history.to_vec();
    if path.last() != Some(&pos.hash()) {
        path.push(pos.hash());
    }
    // A level with thinking time gets as much again for the re-scoring;
    // each depth is used only once every move has been scored at it.
    let limits = Limits {
        depth: noisy_depth,
        time: (time_ms > 0).then(|| Duration::from_millis(time_ms)),
        nodes: None,
        stop: None,
        counter: None,
    };
    let mut s = Searcher::new(&path, &limits);
    let mut scores: Option<Vec<i32>> = None;
    for d in 1..=noisy_depth as i32 {
        let mut these = Vec::with_capacity(legal.len());
        for &m in legal.iter() {
            let child = pos.after(m);
            s.path.push(child.hash());
            let score = -s.negamax(&child, d - 1, -INF, INF, 1);
            s.path.pop();
            if s.stopped {
                break;
            }
            these.push(score);
        }
        if s.stopped {
            break;
        }
        scores = Some(these);
    }
    let Some(scores) = scores else {
        return fallback.or(legal.first().copied());
    };
    let mut rng = Rng::new();
    let mut best = None;
    let mut best_score = i32::MIN;
    for (&m, &score) in legal.iter().zip(&scores) {
        let noisy = score + rng.noise(noise);
        if noisy > best_score {
            best_score = noisy;
            best = Some(m);
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_level_plays_legal_moves_and_takes_mates() {
        let mate = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1").unwrap();
        for level in 1..=8 {
            let pos = Position::startpos();
            if level <= 5 {
                let m = bot_move(&pos, &[], level).unwrap();
                assert!(pos.is_legal(m));
            }
            if level <= 4 {
                let m = bot_move(&mate, &[], level).unwrap();
                assert!(mate.after(m).is_checkmate(), "level {level}");
            }
        }
    }

    #[test]
    fn thinking_time_is_kept() {
        // A busy position with many captures: "Strong club" thinks for
        // 250 ms and re-scores its moves in as much again, at most.
        let pos = Position::from_fen(
            "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        )
        .unwrap();
        let started = std::time::Instant::now();
        let m = bot_move(&pos, &[], 5).unwrap();
        assert!(pos.is_legal(m));
        let took = started.elapsed();
        assert!(took < Duration::from_millis(1200), "level 5 took {took:?}");
    }

    #[test]
    fn whole_games_stay_legal_and_end_with_no_move() {
        // Low levels against each other, to the end of the game or 150
        // moves.
        let mut pos = Position::startpos();
        let mut history = vec![pos.hash()];
        let mut plies = 0;
        for ply in 0..300 {
            plies = ply;
            let level = [1, 2, 3, 4][ply % 4];
            match bot_move(&pos, &history, level) {
                Some(m) => {
                    assert!(pos.is_legal(m), "{pos:?}: {m:?}");
                    pos.play(m);
                    history.push(pos.hash());
                }
                None => {
                    assert!(pos.legal_moves().is_empty(), "{pos:?}");
                    return;
                }
            }
            if pos.legal_moves().is_empty() {
                assert_eq!(bot_move(&pos, &history, level), None);
                return;
            }
        }
        assert!(plies > 100);
    }

    #[test]
    fn levels_out_of_range_are_clamped() {
        // Level 0 plays as level 1, and levels above 8 as level 8 (which
        // stops thinking once it sees the mate in one).
        let mate = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1").unwrap();
        for level in [0, 9, u8::MAX] {
            assert_eq!(mate.san(bot_move(&mate, &[], level).unwrap()), "Ra8#");
        }
        // One legal move: played at once, at any level.
        let pos = Position::from_fen("8/8/R7/4k3/2PPp3/2P5/8/K4R2 b - d3 0 1").unwrap();
        let started = std::time::Instant::now();
        assert_eq!(pos.san(bot_move(&pos, &[], 8).unwrap()), "exd3");
        assert!(started.elapsed() < Duration::from_millis(100));
    }
}
