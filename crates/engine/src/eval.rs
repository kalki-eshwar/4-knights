//! Static evaluation in centipawns from the side to move's point of view.
//! Material plus simple positional terms computed from square geometry,
//! blended between middlegame and endgame by the remaining material.

use sq_rules::{Color, Position, Role, Square};

pub(crate) const VALUE: [i32; 6] = [100, 320, 330, 500, 900, 0];

/// Distance from the centre: 0 on d4/e4/d5/e5, up to 6 in the corners.
fn centre_distance(sq: Square) -> i32 {
    let f = (2 * sq.file() as i32 - 7).abs();
    let r = (2 * sq.rank() as i32 - 7).abs();
    (f + r) / 2 - 1
}

/// Positional bonus (middlegame, endgame) for a piece of `color` on `sq`.
fn placement(role: Role, color: Color, sq: Square) -> (i32, i32) {
    // Rank from the piece owner's side: 0 = own back rank.
    let rank = if color.is_white() {
        sq.rank()
    } else {
        7 - sq.rank()
    } as i32;
    let file = sq.file() as i32;
    let centre = centre_distance(sq);
    match role {
        Role::Pawn => {
            let central = if (3..=4).contains(&file) && rank >= 3 {
                12
            } else {
                0
            };
            (rank * 4 + central, rank * rank * 3)
        }
        Role::Knight => (-centre * 6, -centre * 5),
        Role::Bishop => (-centre * 3, -centre * 3),
        Role::Rook => (if rank == 6 { 18 } else { 0 }, 0),
        Role::Queen => (-centre, -centre * 3),
        Role::King => {
            let shelter = match file {
                0..=2 | 6..=7 => 12,
                _ => 0,
            };
            (shelter - rank * 18, -centre * 8)
        }
    }
}

/// Material phase: 24 with all minor and major pieces, 0 with none.
fn phase(pos: &Position) -> i32 {
    let minors = (pos.by_role(Role::Knight) | pos.by_role(Role::Bishop)).count() as i32;
    let rooks = pos.by_role(Role::Rook).count() as i32;
    let queens = pos.by_role(Role::Queen).count() as i32;
    (minors + rooks * 2 + queens * 4).min(24)
}

pub fn evaluate(pos: &Position) -> i32 {
    let mut mg = [0i32; 2];
    let mut eg = [0i32; 2];
    for color in Color::ALL {
        let c = color.index();
        for role in Role::ALL {
            for sq in pos.pieces(color, role) {
                let (m, e) = placement(role, color, sq);
                mg[c] += VALUE[role.index()] + m;
                eg[c] += VALUE[role.index()] + e;
            }
        }
        if pos.pieces(color, Role::Bishop).count() >= 2 {
            mg[c] += 30;
            eg[c] += 40;
        }
    }
    let p = phase(pos);
    let white = ((mg[0] - mg[1]) * p + (eg[0] - eg[1]) * (24 - p)) / 24;
    let score = if pos.turn().is_white() { white } else { -white };
    score + 8 // small bonus for having the move
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn symmetric_start_and_material() {
        let start = evaluate(&Position::startpos());
        assert!((0..=20).contains(&start), "{start}");
        let up_a_queen =
            Position::from_fen("rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1").unwrap();
        assert!(evaluate(&up_a_queen) > 800);
        let mirrored =
            Position::from_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR b KQkq - 0 1").unwrap();
        assert_eq!(evaluate(&up_a_queen), evaluate(&mirrored));
    }
}
