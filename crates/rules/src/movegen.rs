//! Legal move generation using check and pin masks (no make/unmake
//! filtering), covering castling in standard chess and Chess960.

use std::ops::{Deref, DerefMut};

use crate::attacks;
use crate::bitboard::Bitboard;
use crate::position::{CastleSide, Position};
use crate::types::{Move, Role, Square};

/// A fixed-capacity list of moves. No position with the material of a
/// real game has more than 218 legal moves, so 256 slots never overflow;
/// FEN parsing rejects anything else (a board of queens can have over 256).
#[derive(Clone)]
pub struct MoveList {
    moves: [Move; 256],
    len: usize,
}

impl MoveList {
    #[inline]
    pub fn new() -> MoveList {
        MoveList {
            moves: [Move::default(); 256],
            len: 0,
        }
    }

    #[inline]
    pub fn push(&mut self, m: Move) {
        self.moves[self.len] = m;
        self.len += 1;
    }

    #[inline]
    pub fn clear(&mut self) {
        self.len = 0;
    }
}

impl Default for MoveList {
    fn default() -> MoveList {
        MoveList::new()
    }
}

impl Deref for MoveList {
    type Target = [Move];

    #[inline]
    fn deref(&self) -> &[Move] {
        &self.moves[..self.len]
    }
}

impl DerefMut for MoveList {
    #[inline]
    fn deref_mut(&mut self) -> &mut [Move] {
        &mut self.moves[..self.len]
    }
}

impl<'a> IntoIterator for &'a MoveList {
    type Item = &'a Move;
    type IntoIter = std::slice::Iter<'a, Move>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl std::fmt::Debug for MoveList {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list().entries(self.iter()).finish()
    }
}

impl Position {
    /// All legal moves in this position.
    pub fn legal_moves(&self) -> MoveList {
        let mut list = MoveList::new();
        self.generate(&mut list, Bitboard::FULL, Bitboard::FULL, true);
        list
    }

    /// Legal moves of the piece on `from`.
    pub fn legal_moves_from(&self, from: Square) -> MoveList {
        let mut list = MoveList::new();
        self.generate(&mut list, from.bb(), Bitboard::FULL, true);
        list
    }

    pub fn has_legal_moves(&self) -> bool {
        // Cheap first: a king move or any move of a few pieces usually exists.
        !self.legal_moves().is_empty()
    }

    pub fn is_legal(&self, m: Move) -> bool {
        let mut list = MoveList::new();
        let to_mask = if m.is_castle() {
            Bitboard::EMPTY
        } else {
            m.to().bb()
        };
        self.generate(&mut list, m.from().bb(), to_mask, m.is_castle());
        list.contains(&m)
    }

    /// Squares of the side to move's pieces pinned to their own king.
    pub fn pinned(&self) -> Bitboard {
        let us = self.turn;
        let king = self.king(us);
        let occupied = self.occupied();
        let rooks = self.by_role(Role::Rook) | self.by_role(Role::Queen);
        let bishops = self.by_role(Role::Bishop) | self.by_role(Role::Queen);
        let snipers = ((attacks::rook(king, Bitboard::EMPTY) & rooks)
            | (attacks::bishop(king, Bitboard::EMPTY) & bishops))
            & self.by_color(!us);
        let mut pinned = Bitboard::EMPTY;
        for sniper in snipers {
            let blockers = attacks::between(king, sniper) & occupied;
            if blockers.any() && !blockers.more_than_one() {
                pinned |= blockers & self.by_color(us);
            }
        }
        pinned
    }

    /// Generates legal moves of pieces on `from_mask` to squares in
    /// `to_mask`; castling moves are added when `castles` is set (they are
    /// not filtered by `to_mask`).
    pub(crate) fn generate(
        &self,
        list: &mut MoveList,
        from_mask: Bitboard,
        to_mask: Bitboard,
        castles: bool,
    ) {
        let us = self.turn;
        let them = !us;
        let ours = self.by_color(us);
        let theirs = self.by_color(them);
        let occupied = ours | theirs;
        let king = self.king(us);
        let checkers = self.attackers_to(king, occupied) & theirs;

        if from_mask.contains(king) {
            let without_king = occupied ^ king.bb();
            for to in attacks::king(king) & !ours & to_mask {
                if !self.is_attacked(to, them, without_king) {
                    list.push(Move::normal(king, to));
                }
            }
        }

        if checkers.more_than_one() {
            return;
        }

        let target = match checkers.first() {
            Some(checker) => attacks::between(king, checker) | checker.bb(),
            None => !ours,
        } & to_mask;
        let pinned = self.pinned();

        for from in self.pieces(us, Role::Knight) & !pinned & from_mask {
            for to in attacks::knight(from) & target {
                list.push(Move::normal(from, to));
            }
        }

        let queens = self.by_role(Role::Queen);
        for from in (self.by_role(Role::Bishop) | queens) & ours & from_mask {
            let mut to_set = attacks::bishop(from, occupied) & target;
            if pinned.contains(from) {
                to_set &= attacks::line(king, from);
            }
            for to in to_set {
                list.push(Move::normal(from, to));
            }
        }
        for from in (self.by_role(Role::Rook) | queens) & ours & from_mask {
            let mut to_set = attacks::rook(from, occupied) & target;
            if pinned.contains(from) {
                to_set &= attacks::line(king, from);
            }
            for to in to_set {
                list.push(Move::normal(from, to));
            }
        }

        self.generate_pawns(list, from_mask, to_mask, target, pinned, king);

        if castles && checkers.is_empty() && from_mask.contains(king) {
            self.generate_castles(list, king);
        }
    }

    fn generate_pawns(
        &self,
        list: &mut MoveList,
        from_mask: Bitboard,
        to_mask: Bitboard,
        target: Bitboard,
        pinned: Bitboard,
        king: Square,
    ) {
        let us = self.turn;
        let theirs = self.by_color(!us);
        let occupied = self.occupied();
        let forward = us.forward();
        let start_rank = if us.is_white() { 1 } else { 6 };
        let last_rank = if us.is_white() { 7 } else { 0 };

        let push = |list: &mut MoveList, from: Square, to: Square| {
            if to.rank() == last_rank {
                for role in Role::PROMOTIONS {
                    list.push(Move::promotion(from, to, role));
                }
            } else {
                list.push(Move::normal(from, to));
            }
        };

        for from in self.pieces(us, Role::Pawn) & from_mask {
            let allowed = if pinned.contains(from) {
                target & attacks::line(king, from)
            } else {
                target
            };
            for to in attacks::pawn(us, from) & theirs & allowed {
                push(list, from, to);
            }
            if let Some(one) = from.offset(0, forward)
                && !occupied.contains(one)
            {
                if allowed.contains(one) {
                    push(list, from, one);
                }
                if from.rank() == start_rank
                    && let Some(two) = one.offset(0, forward)
                    && !occupied.contains(two)
                    && allowed.contains(two)
                {
                    list.push(Move::normal(from, two));
                }
            }
            if let Some(ep) = self.ep_square
                && to_mask.contains(ep)
                && attacks::pawn(us, from).contains(ep)
                && self.ep_capture_is_legal(from, ep)
            {
                list.push(Move::normal(from, ep));
            }
        }
    }

    fn generate_castles(&self, list: &mut MoveList, king: Square) {
        let us = self.turn;
        let them = !us;
        let rank = us.back_rank();
        for side in CastleSide::ALL {
            let Some(rook) = self.castling.rook_square(us, side) else {
                continue;
            };
            let king_to = Square::from_coords(side.king_to_file(), rank);
            let rook_to = Square::from_coords(side.rook_to_file(), rank);
            // The king and castling rook leave their squares, so they never
            // block their own castling.
            let occupied = self.occupied() ^ king.bb() ^ rook.bb();
            let must_be_empty = attacks::between(king, king_to)
                | king_to.bb()
                | attacks::between(rook, rook_to)
                | rook_to.bb();
            if (must_be_empty & occupied).any() {
                continue;
            }
            let king_path = attacks::between(king, king_to) | king_to.bb();
            if king_path
                .into_iter()
                .any(|sq| self.is_attacked(sq, them, occupied))
            {
                continue;
            }
            list.push(Move::castle(king, rook));
        }
    }
}
