//! Mate puzzles: a built-in starter set of classic patterns, and puzzles
//! mined from the open database out of games that ended in checkmate.
//! Every puzzle is proved with the exact mate solver: the first move must
//! be the only one that mates in the stated number of moves, and every
//! later move of the solution must keep the mate forced.

use std::sync::atomic::{AtomicUsize, Ordering};

use serde::Serialize;
use sq_db::{Database, Query};
use sq_engine::{longest_defence, mate_in, mates_within};
use sq_rules::{Move, Position};

use crate::color_code;

#[derive(Serialize, Clone, Debug)]
pub struct Puzzle {
    /// Stable across databases and runs: "s1".. for the starter set, and
    /// "d" with the position's hash for mined puzzles, so the same puzzle
    /// has the same id in every database and different ones never share
    /// one.
    pub id: String,
    pub title: String,
    pub fen: String,
    /// Side to move, which is the side that mates: "w" or "b".
    pub side: String,
    pub mate_in: u32,
    /// Full solution in UCI, attacker and defender moves alternating.
    pub solution: Vec<String>,
    pub solution_san: Vec<String>,
    /// "starter" or "database".
    pub source: String,
    pub game_id: Option<u32>,
}

/// Classic mating patterns. Two are final positions of famous historical
/// games (Morphy's "Opera Game", 1858, and Légal's mate).
const STARTER: [(&str, &str); 10] = [
    ("Back-rank mate", "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1"),
    ("Smothered mate", "6rk/6pp/8/6N1/8/8/8/6K1 w - - 0 1"),
    ("Arabian mate", "7k/1R6/5N2/8/8/8/8/6K1 w - - 0 1"),
    ("Anastasia's mate", "8/4N1pk/8/8/8/4R3/8/6K1 w - - 0 1"),
    (
        "Back rank, Black to play",
        "r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1",
    ),
    ("King and rook", "1k6/8/2K5/8/8/8/8/7R w - - 0 1"),
    (
        "Fool's mate",
        "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
    ),
    (
        "Scholar's mate",
        "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
    ),
    (
        "Morphy's Opera Game",
        "4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 1 16",
    ),
    (
        "Légal's mate",
        "r2qkbnr/ppp2ppp/2np4/4N3/2B1P3/2N4P/PPPP1PP1/R1BbK2R w KQkq - 0 7",
    ),
];

/// Builds a full solution line: the unique first move, then for each
/// defence the reply that holds out longest, then a fastest mate.
fn solution_line(start: &Position, first: Move, n: u32) -> (Vec<Move>, Vec<String>) {
    let mut pos = start.clone();
    let mut line = vec![first];
    let mut sans = vec![pos.san(first)];
    pos.play(first);
    let mut remaining = n;
    while remaining > 1 && !pos.is_checkmate() {
        remaining -= 1;
        // Defender: the reply after which mate takes longest.
        let defence = longest_defence(&pos, remaining).expect("defender has a move");
        sans.push(pos.san(defence));
        line.push(defence);
        pos.play(defence);
        let Some((_, mates)) = mate_in(&pos, remaining) else {
            break;
        };
        sans.push(pos.san(mates[0]));
        line.push(mates[0]);
        pos.play(mates[0]);
    }
    (line, sans)
}

#[allow(clippy::too_many_arguments)] // One call site per puzzle source; a struct would only rename the fields.
fn make_puzzle(
    id: String,
    title: String,
    pos: &Position,
    n: u32,
    line: Vec<Move>,
    sans: Vec<String>,
    source: &str,
    game_id: Option<u32>,
) -> Puzzle {
    let mut p = pos.clone();
    let solution = line
        .iter()
        .map(|&m| {
            let u = p.uci(m);
            p.play(m);
            u
        })
        .collect();
    Puzzle {
        id,
        title,
        fen: pos.to_fen(),
        side: color_code(pos.turn()),
        mate_in: n,
        solution,
        solution_san: sans,
        source: source.to_owned(),
        game_id,
    }
}

/// The built-in puzzles that pass verification, easiest first.
pub fn starter_puzzles() -> Vec<Puzzle> {
    let mut out: Vec<Puzzle> = STARTER
        .iter()
        .enumerate()
        .filter_map(|(i, (title, fen))| {
            let pos = Position::from_fen(fen).ok()?;
            let (n, firsts) = mate_in(&pos, 3)?;
            if firsts.len() != 1 {
                return None;
            }
            let (line, sans) = solution_line(&pos, firsts[0], n);
            Some(make_puzzle(
                format!("s{}", i + 1),
                (*title).to_owned(),
                &pos,
                n,
                line,
                sans,
                "starter",
                None,
            ))
        })
        .collect();
    out.sort_by_key(|p| p.mate_in);
    out
}

/// Whether `line` (attacker and defender moves alternating, from `start`)
/// ends in checkmate with every attacker move keeping a forced mate in the
/// moves left: a game's winner may have let the mate slip and still won.
fn line_forces_mate(start: &Position, line: &[Move], n: u32) -> bool {
    let mut pos = start.clone();
    for (i, &m) in line.iter().enumerate() {
        if !pos.is_legal(m) {
            return false;
        }
        pos.play(m);
        // Attacker moves left, the one just played included.
        let left = n.saturating_sub(i as u32 / 2);
        if i % 2 == 0 && !pos.is_checkmate() && !(left > 1 && mates_within(&pos, left)) {
            return false;
        }
    }
    line.len() as u32 == 2 * n - 1 && pos.is_checkmate()
}

/// Finds up to `limit` puzzles in games that ended in checkmate: the
/// longest final sequence (up to mate in 3) whose first move was the only
/// way to force mate that fast, and whose later moves kept it forced. The
/// game's own moves are the solution.
pub fn mine_puzzles(db: &Database, limit: usize) -> sq_db::Result<Vec<Puzzle>> {
    let found = AtomicUsize::new(0);
    let mut puzzles = db.map_games(&Query::default(), |id, start, moves| {
        if found.load(Ordering::Relaxed) >= limit || moves.is_empty() {
            return None;
        }
        let mut positions = Vec::with_capacity(moves.len() + 1);
        positions.push(start.clone());
        for &m in moves {
            let next = positions.last().expect("non-empty").after(m);
            positions.push(next);
        }
        if !positions.last().expect("non-empty").is_checkmate() {
            return None;
        }
        for k in (1..=3u32).rev() {
            let back = (2 * k - 1) as usize;
            if moves.len() < back {
                continue;
            }
            let at = moves.len() - back;
            let pos = &positions[at];
            match mate_in(pos, k) {
                Some((n, firsts))
                    if n == k
                        && firsts == [moves[at]]
                        && line_forces_mate(pos, &moves[at..], k) =>
                {
                    found.fetch_add(1, Ordering::Relaxed);
                    let line = moves[at..].to_vec();
                    let mut p = pos.clone();
                    let sans = line
                        .iter()
                        .map(|&m| {
                            let s = p.san(m);
                            p.play(m);
                            s
                        })
                        .collect();
                    let title = format!("Game {id}, move {}", pos.fullmoves());
                    return Some(make_puzzle(
                        format!("d{:016x}", pos.hash()),
                        title,
                        pos,
                        k,
                        line,
                        sans,
                        "database",
                        Some(id),
                    ));
                }
                _ => {}
            }
        }
        None
    })?;
    puzzles.sort_by(|a, b| b.mate_in.cmp(&a.mate_in).then(a.game_id.cmp(&b.game_id)));
    // The same finish in several games is one puzzle.
    let mut seen = std::collections::HashSet::new();
    puzzles.retain(|p| seen.insert(p.id.clone()));
    puzzles.truncate(limit);
    Ok(puzzles)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_starter_puzzle_is_sound() {
        for (title, fen) in STARTER {
            let pos = Position::from_fen(fen).unwrap_or_else(|e| panic!("{title}: {e}"));
            let (n, firsts) = mate_in(&pos, 3).unwrap_or_else(|| panic!("{title}: no mate in 3"));
            let sans: Vec<String> = firsts.iter().map(|&m| pos.san(m)).collect();
            assert_eq!(
                firsts.len(),
                1,
                "{title}: mate in {n} has several first moves {sans:?}"
            );
        }
        let all = starter_puzzles();
        assert_eq!(all.len(), STARTER.len());
        let opera = all.iter().find(|p| p.title.starts_with("Morphy")).unwrap();
        assert_eq!(opera.solution_san, vec!["Qb8+", "Nxb8", "Rd8#"]);
        assert_eq!(opera.mate_in, 2);
    }
}
