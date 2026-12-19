//! Exact forced-mate solver, used to verify puzzles: unlike the search it
//! proves that every defence loses.

use sq_rules::{Move, Position};

/// Whether the side to move can force mate within `n` of its moves.
fn attacker_mates(pos: &Position, n: u32) -> bool {
    let moves = pos.legal_moves();
    // Checking moves first: they finish most mates quickly.
    let (checks, quiet): (Vec<Move>, Vec<Move>) = moves
        .iter()
        .copied()
        .partition(|&m| pos.after(m).is_check());
    for m in checks {
        if defender_loses(&pos.after(m), n) {
            return true;
        }
    }
    if n > 1 {
        for m in quiet {
            if defender_loses(&pos.after(m), n) {
                return true;
            }
        }
    }
    false
}

/// Whether the side to move (the defender) is mated now or cannot avoid
/// mate within the attacker's remaining `n - 1` moves.
pub fn mates_within(pos: &Position, n: u32) -> bool {
    defender_loses(pos, n)
}

fn defender_loses(pos: &Position, n: u32) -> bool {
    let moves = pos.legal_moves();
    if moves.is_empty() {
        return pos.is_check();
    }
    if n <= 1 {
        return false;
    }
    moves.iter().all(|&d| attacker_mates(&pos.after(d), n - 1))
}

/// The length (in the attacker's moves) of the shortest forced mate for
/// the side to move, if there is one within `max_moves`.
pub fn mate_length(pos: &Position, max_moves: u32) -> Option<u32> {
    (1..=max_moves).find(|&n| attacker_mates(pos, n))
}

/// The defence that holds out longest against the mate the opponent forces
/// within `max_moves` of their moves (any defence if none is forced), or
/// `None` when the side to move has no move.
pub fn longest_defence(pos: &Position, max_moves: u32) -> Option<Move> {
    let moves = pos.legal_moves();
    let mut best: Option<(u32, Move)> = None;
    for &d in moves.iter() {
        let length = mate_length(&pos.after(d), max_moves).unwrap_or(u32::MAX);
        if best.is_none_or(|(b, _)| length > b) {
            best = Some((length, d));
            if length == u32::MAX {
                break;
            }
        }
    }
    best.map(|(_, d)| d)
}

/// The shortest forced mate for the side to move within `max_moves`:
/// its length and every first move that achieves it.
pub fn mate_in(pos: &Position, max_moves: u32) -> Option<(u32, Vec<Move>)> {
    let moves = pos.legal_moves();
    for n in 1..=max_moves {
        let firsts: Vec<Move> = moves
            .iter()
            .copied()
            .filter(|&m| {
                let child = pos.after(m);
                (n > 1 || child.is_check()) && defender_loses(&child, n)
            })
            .collect();
        if !firsts.is_empty() {
            return Some((n, firsts));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proves_short_mates() {
        let pos = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1").unwrap();
        let (n, firsts) = mate_in(&pos, 2).unwrap();
        assert_eq!(n, 1);
        assert_eq!(
            firsts.iter().map(|&m| pos.san(m)).collect::<Vec<_>>(),
            vec!["Ra8#"]
        );

        let pos = Position::from_fen("k7/8/2K5/8/8/8/8/7R w - - 0 1").unwrap();
        let (n, _) = mate_in(&pos, 2).unwrap();
        assert_eq!(n, 2);

        // Black's best defence after 1.Kb6 is either king move; mate
        // follows in one.
        let pos = Position::from_fen("k7/8/1K6/8/8/8/8/7R b - - 0 1").unwrap();
        let d = longest_defence(&pos, 1).unwrap();
        assert_eq!(mate_length(&pos.after(d), 1), Some(1));
        // A defence that escapes is preferred to one that is mated.
        let pos = Position::from_fen("6k1/5ppp/8/8/8/8/8/R5K1 b - - 0 1").unwrap();
        let d = longest_defence(&pos, 1).unwrap();
        assert_eq!(mate_length(&pos.after(d), 1), None, "{}", pos.san(d));
        assert_eq!(mate_length(&Position::startpos(), 2), None);
        assert_eq!(
            mate_length(
                &Position::from_fen("k7/8/2K5/8/8/8/8/7R w - - 0 1").unwrap(),
                3
            ),
            Some(2)
        );

        // Stalemate is not mate.
        let pos = Position::from_fen("k7/8/1Q6/8/8/8/8/7K b - - 0 1").unwrap();
        assert!(!mates_within(&pos, 1));
        assert!(mate_in(&Position::startpos(), 1).is_none());
    }
}
