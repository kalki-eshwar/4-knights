//! Compact move encoding: about one byte per move.
//!
//! A move is stored as its index in a canonical enumeration of the side to
//! move's *pseudo-legal* moves: pieces in square order (a1..h8), each
//! piece's destinations in square order, promotions as four entries
//! (N, B, R, Q), and the king's castling rights (king side, then queen
//! side) after its normal destinations. Decoding needs only attack lookups
//! and popcounts — no legality checks and no sorting — so replaying games
//! for searches is several times faster than with legal-move indices.
//! Indices above 254 (never seen in real games) are written as 255
//! followed by the packed move in two bytes.

use sq_rules::attacks;
use sq_rules::{Bitboard, CastleSide, Move, Position, Role, Square};

const ESCAPE: u8 = 255;

/// Destinations of the piece on `from` in the canonical enumeration, and
/// how many entries each destination takes (4 for promotions).
#[inline]
fn destinations(pos: &Position, from: Square, role: Role) -> (Bitboard, u32) {
    let us = pos.turn();
    let ours = pos.by_color(us);
    let theirs = pos.by_color(!us);
    let occupied = ours | theirs;
    match role {
        Role::Pawn => {
            let mut dests = attacks::pawn(us, from) & theirs;
            if let Some(ep) = pos.ep_square()
                && attacks::pawn(us, from).contains(ep)
            {
                dests = dests.with(ep);
            }
            let forward = us.forward();
            if let Some(one) = from.offset(0, forward)
                && !occupied.contains(one)
            {
                dests = dests.with(one);
                let start_rank = if us.is_white() { 1 } else { 6 };
                if from.rank() == start_rank
                    && let Some(two) = one.offset(0, forward)
                    && !occupied.contains(two)
                {
                    dests = dests.with(two);
                }
            }
            let promoting_rank = if us.is_white() { 6 } else { 1 };
            (dests, if from.rank() == promoting_rank { 4 } else { 1 })
        }
        Role::Knight => (attacks::knight(from) & !ours, 1),
        Role::Bishop => (attacks::bishop(from, occupied) & !ours, 1),
        Role::Rook => (attacks::rook(from, occupied) & !ours, 1),
        Role::Queen => (attacks::queen(from, occupied) & !ours, 1),
        Role::King => (attacks::king(from) & !ours, 1),
    }
}

#[inline]
fn role_of(pos: &Position, sq: Square) -> Role {
    pos.role_at(sq).expect("square of a piece")
}

fn castle_entries(pos: &Position) -> impl Iterator<Item = CastleSide> + '_ {
    CastleSide::ALL
        .into_iter()
        .filter(|&side| pos.castling().has(pos.turn(), side))
}

const PROMOTION_ORDER: [Role; 4] = [Role::Knight, Role::Bishop, Role::Rook, Role::Queen];

/// Appends the encoding of a legal move to `out`.
pub fn encode_move(pos: &Position, m: Move, out: &mut Vec<u8>) {
    let mut base: u32 = 0;
    for from in pos.by_color(pos.turn()) {
        let role = role_of(pos, from);
        let (dests, mult) = destinations(pos, from, role);
        if from == m.from() {
            let index = if m.is_castle() {
                let side = if m.to().file() > m.from().file() {
                    CastleSide::King
                } else {
                    CastleSide::Queen
                };
                let before = castle_entries(pos).take_while(|&s| s != side).count() as u32;
                dests.count() + before
            } else {
                let below = Bitboard(dests.0 & ((1u64 << m.to().index()) - 1)).count();
                let promo = m.promotion_role().map_or(0, |r| {
                    PROMOTION_ORDER.iter().position(|&p| p == r).unwrap_or(3) as u32
                });
                below * mult + promo
            };
            let code = base + index;
            if code < ESCAPE as u32 {
                out.push(code as u8);
            } else {
                out.push(ESCAPE);
                out.extend_from_slice(&m.raw().to_le_bytes());
            }
            return;
        }
        base += dests.count() * mult;
        if role == Role::King {
            base += castle_entries(pos).count() as u32;
        }
    }
    // Not a move of the side to move: store it raw so nothing is lost.
    out.push(ESCAPE);
    out.extend_from_slice(&m.raw().to_le_bytes());
}

/// Decodes one move starting at `bytes[*at]`.
#[inline]
fn decode_one(pos: &Position, bytes: &[u8], at: &mut usize) -> Option<Move> {
    let code = *bytes.get(*at)?;
    *at += 1;
    if code == ESCAPE {
        let raw = u16::from_le_bytes([*bytes.get(*at)?, *bytes.get(*at + 1)?]);
        *at += 2;
        return Some(Move::from_raw(raw));
    }
    let mut remaining = code as u32;
    for from in pos.by_color(pos.turn()) {
        let role = role_of(pos, from);
        let (dests, mult) = destinations(pos, from, role);
        let n = dests.count() * mult;
        if remaining < n {
            let mut set = dests.0;
            for _ in 0..remaining / mult {
                set &= set - 1;
            }
            let to = Square::new(set.trailing_zeros() as u8);
            return Some(if mult == 4 {
                Move::promotion(from, to, PROMOTION_ORDER[(remaining % 4) as usize])
            } else {
                Move::normal(from, to)
            });
        }
        remaining -= n;
        if role == Role::King {
            for side in castle_entries(pos) {
                if remaining == 0 {
                    let rook = pos.castling().rook_square(pos.turn(), side)?;
                    return Some(Move::castle(from, rook));
                }
                remaining -= 1;
            }
        }
    }
    None
}

/// Replays encoded moves from `start`. `visit` sees each position with the
/// move about to be played from it and returns `false` to stop early.
/// Returns the position reached, or `None` if the data does not decode.
///
/// Moves are mostly trusted (this is the fast path for searches): a
/// one-byte code always names a pseudo-legal move of the side to move,
/// which cannot leave the position inconsistent. Castling (which also
/// needs a clear path) and escaped raw moves are rare, so those are checked
/// in full. Damaged data is caught when it would capture a king or name an
/// impossible move.
pub fn decode_moves(
    start: &Position,
    bytes: &[u8],
    mut visit: impl FnMut(&Position, Move) -> bool,
) -> Option<Position> {
    let mut pos = start.clone();
    let mut at = 0;
    while at < bytes.len() {
        let escaped = bytes[at] == ESCAPE;
        let m = decode_one(&pos, bytes, &mut at)?;
        if !pos.by_color(pos.turn()).contains(m.from()) {
            return None;
        }
        if pos.by_role(Role::King).contains(m.to()) && !m.is_castle() {
            return None;
        }
        if (escaped || m.is_castle()) && !pos.is_legal(m) {
            return None;
        }
        if !visit(&pos, m) {
            return Some(pos);
        }
        pos.play(m);
    }
    Some(pos)
}

/// Like [`decode_moves`] but checks every move is legal, for reading games
/// back for display and export.
pub fn decode_moves_checked(
    start: &Position,
    bytes: &[u8],
    mut visit: impl FnMut(&Position, Move) -> bool,
) -> Option<Position> {
    let mut pos = start.clone();
    let mut at = 0;
    while at < bytes.len() {
        let m = decode_one(&pos, bytes, &mut at)?;
        if !pos.is_legal(m) {
            return None;
        }
        if !visit(&pos, m) {
            return Some(pos);
        }
        pos.play(m);
    }
    Some(pos)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sq_rules::perft_divide;

    /// Every legal move in a set of tricky positions encodes to one byte
    /// and decodes back to itself.
    #[test]
    fn every_legal_move_round_trips() {
        let fens = [
            Position::STARTPOS_FEN,
            "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
            "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
            "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
            "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9",
            "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
        ];
        for fen in fens {
            let root = Position::from_fen(fen).unwrap();
            // The root and every position one move later.
            let mut positions = vec![root.clone()];
            positions.extend(
                perft_divide(&root, 1)
                    .into_iter()
                    .map(|(m, _)| root.after(m)),
            );
            for pos in positions {
                for &m in pos.legal_moves().iter() {
                    let mut bytes = Vec::new();
                    encode_move(&pos, m, &mut bytes);
                    assert_eq!(bytes.len(), 1, "{fen}: {m:?}");
                    let mut at = 0;
                    assert_eq!(
                        decode_one(&pos, &bytes, &mut at),
                        Some(m),
                        "{}",
                        pos.to_fen()
                    );
                }
            }
        }
    }

    #[test]
    fn game_round_trip_and_damage() {
        let mut pos = Position::startpos();
        let mut bytes = Vec::new();
        let mut moves = Vec::new();
        for san in [
            "e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6", "Be3", "e5", "Nb3",
            "Be6", "f3", "Be7", "Qd2", "O-O", "O-O-O",
        ] {
            let m = pos.parse_san(san).unwrap();
            encode_move(&pos, m, &mut bytes);
            moves.push(m);
            pos.play(m);
        }
        assert_eq!(bytes.len(), moves.len());
        let mut seen = Vec::new();
        let end = decode_moves_checked(&Position::startpos(), &bytes, |_, m| {
            seen.push(m);
            true
        })
        .unwrap();
        assert_eq!(seen, moves);
        assert_eq!(end, pos);
        assert!(decode_moves(&Position::startpos(), &[200], |_, _| true).is_none());
        assert!(decode_moves(&Position::startpos(), &[255, 1], |_, _| true).is_none());
    }

    #[test]
    fn damaged_castling_and_raw_moves_are_refused() {
        let start = Position::startpos();
        // Castling with the bishop and knight still in the way.
        let mut bytes = Vec::new();
        encode_move(
            &start,
            Move::castle(Square::new(4), Square::new(7)),
            &mut bytes,
        );
        assert_eq!(bytes.len(), 1);
        assert!(decode_moves(&start, &bytes, |_, _| true).is_none());
        // A raw "move" of a knight like a queen.
        let mut raw = vec![ESCAPE];
        raw.extend_from_slice(
            &Move::normal(Square::new(1), Square::new(33))
                .raw()
                .to_le_bytes(),
        );
        assert!(decode_moves(&start, &raw, |_, _| true).is_none());
    }

    #[test]
    fn random_bytes_never_panic() {
        // Damaged data of every shape must decode to something or to None.
        let mut seed = 0x9E37_79B9_7F4A_7C15u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let start = Position::startpos();
        for _ in 0..3000 {
            let len = (next() % 120) as usize;
            let bytes: Vec<u8> = (0..len)
                .map(|_| {
                    let r = next();
                    // Mostly small codes, like real games, some escapes.
                    if r % 16 == 0 { ESCAPE } else { (r % 40) as u8 }
                })
                .collect();
            if let Some(end) = decode_moves(&start, &bytes, |_, _| true) {
                let _ = end.legal_moves();
                let _ = end.to_fen();
            }
            let _ = decode_moves_checked(&start, &bytes, |_, _| true);
        }
    }
}
