//! Opening tree: for a position, every move played from it with game
//! counts, results, average rating of the player making it and the most
//! recent year it was seen.

use std::collections::HashMap;

use sq_rules::{Color, Move, Position};

use crate::db::Database;
use crate::encode::decode_moves;
use crate::error::Result;
use crate::meta::GameResult;

#[derive(Clone, Debug)]
pub struct TreeMove {
    pub mv: Move,
    pub san: String,
    pub games: u64,
    pub white_wins: u64,
    pub draws: u64,
    pub black_wins: u64,
    elo_sum: u64,
    elo_games: u64,
    pub last_year: u16,
}

impl TreeMove {
    /// Average rating of the player who made the move, over rated games.
    pub fn avg_elo(&self) -> Option<u32> {
        (self.elo_games > 0).then(|| (self.elo_sum / self.elo_games) as u32)
    }

    /// Score from the mover's point of view (0.0-1.0), over games with a
    /// known result.
    pub fn score_for(&self, mover: Color) -> Option<f64> {
        let decided = self.white_wins + self.draws + self.black_wins;
        if decided == 0 {
            return None;
        }
        let wins = match mover {
            Color::White => self.white_wins,
            Color::Black => self.black_wins,
        };
        Some((wins as f64 + self.draws as f64 / 2.0) / decided as f64)
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum TreeSource {
    /// Answered from the position index.
    Index,
    /// Answered by replaying every game.
    Scan,
}

#[derive(Clone, Debug)]
pub struct Tree {
    /// Games reaching the position.
    pub games: u64,
    /// Games that ended in the position.
    pub ended_here: u64,
    /// Moves sorted by popularity.
    pub moves: Vec<TreeMove>,
    pub source: TreeSource,
}

#[derive(Default)]
struct Counts {
    games: u64,
    results: [u64; 4],
    elo_sum: u64,
    elo_games: u64,
    last_year: u16,
}

impl Database {
    /// The opening tree for `pos`, from the index: the games reaching it in
    /// their first plies directly, and those reaching it later by replaying
    /// the games under its late key. When the index has nothing and
    /// `allow_scan` is set, replays every game (which finds nothing more
    /// unless the index is damaged).
    pub fn tree(&self, pos: &Position, allow_scan: bool) -> Result<Tree> {
        let hash = pos.hash();
        let mover = pos.turn();
        let mut counts: HashMap<u16, Counts> = HashMap::new();
        let mut record = |gid: u32, next: u16| {
            // A damaged index may name games that do not exist.
            let Some(m) = (gid as usize).checked_sub(1).and_then(|i| self.meta.get(i)) else {
                return;
            };
            if m.is_deleted() {
                return;
            }
            let c = counts.entry(next).or_default();
            c.games += 1;
            c.results[m.result.code() as usize] += 1;
            let elo = match mover {
                Color::White => m.white_elo,
                Color::Black => m.black_elo,
            };
            if elo > 0 {
                c.elo_sum += elo as u64;
                c.elo_games += 1;
            }
            c.last_year = c.last_year.max(m.year);
        };

        let mut source = TreeSource::Index;
        let mut early = Vec::new();
        for seg in &self.segments {
            if let Some(postings) = seg.lookup(hash) {
                for (gid, next) in postings {
                    early.push(gid);
                    record(gid, next);
                }
            }
        }
        early.sort_unstable();
        let late = self.late_hits(pos, &early, None)?;
        let found = !early.is_empty() || !late.is_empty();
        for (gid, next) in late {
            record(gid, next);
        }
        if !found && allow_scan {
            source = TreeSource::Scan;
            let hits = self.scan_games("1", Vec::new(), |id, start, moves| {
                let mut next = None;
                let end = decode_moves(start, moves, |p, m| {
                    if p.hash() == hash {
                        next = Some(m.raw());
                        false
                    } else {
                        true
                    }
                });
                match next {
                    Some(n) => Some((id, n)),
                    None => end.filter(|e| e.hash() == hash).map(|_| (id, 0)),
                }
            })?;
            for (gid, next) in hits {
                record(gid, next);
            }
        }

        let mut tree = Tree {
            games: 0,
            ended_here: 0,
            moves: Vec::new(),
            source,
        };
        for (next, c) in counts {
            tree.games += c.games;
            if next == 0 {
                tree.ended_here += c.games;
                continue;
            }
            let mv = Move::from_raw(next);
            if !pos.is_legal(mv) {
                // A hash collision with another position; ignore it.
                tree.games -= c.games;
                continue;
            }
            tree.moves.push(TreeMove {
                mv,
                san: pos.san(mv),
                games: c.games,
                white_wins: c.results[GameResult::WhiteWins.code() as usize],
                draws: c.results[GameResult::Draw.code() as usize],
                black_wins: c.results[GameResult::BlackWins.code() as usize],
                elo_sum: c.elo_sum,
                elo_games: c.elo_games,
                last_year: c.last_year,
            });
        }
        tree.moves
            .sort_by(|a, b| b.games.cmp(&a.games).then_with(|| a.san.cmp(&b.san)));
        Ok(tree)
    }
}
