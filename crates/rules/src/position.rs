//! Positions: board state, making moves, attack queries and hashing.

use std::fmt;
use std::sync::OnceLock;

use crate::attacks;
use crate::bitboard::Bitboard;
use crate::types::{Color, Move, Piece, Role, Square};
use crate::zobrist::KEYS;

/// Which side of the king a castling rook stands on.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum CastleSide {
    King = 0,
    Queen = 1,
}

impl CastleSide {
    pub const ALL: [CastleSide; 2] = [CastleSide::King, CastleSide::Queen];

    #[inline]
    pub const fn index(self) -> usize {
        self as usize
    }

    /// File the king ends on (g or c), in standard chess and Chess960 alike.
    pub const fn king_to_file(self) -> u8 {
        match self {
            CastleSide::King => 6,
            CastleSide::Queen => 2,
        }
    }

    /// File the rook ends on (f or d).
    pub const fn rook_to_file(self) -> u8 {
        match self {
            CastleSide::King => 5,
            CastleSide::Queen => 3,
        }
    }
}

/// Castling rights, stored as the file of each castling rook so that
/// Chess960 needs no special casing.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, Default)]
pub struct Castling {
    rooks: [[Option<u8>; 2]; 2],
}

impl Castling {
    pub const NONE: Castling = Castling {
        rooks: [[None; 2]; 2],
    };

    #[inline]
    pub const fn rook_file(&self, color: Color, side: CastleSide) -> Option<u8> {
        self.rooks[color.index()][side.index()]
    }

    #[inline]
    pub fn rook_square(&self, color: Color, side: CastleSide) -> Option<Square> {
        self.rook_file(color, side)
            .map(|f| Square::from_coords(f, color.back_rank()))
    }

    #[inline]
    pub const fn has(&self, color: Color, side: CastleSide) -> bool {
        self.rook_file(color, side).is_some()
    }

    pub fn any(&self) -> bool {
        self.rooks.iter().flatten().any(Option::is_some)
    }

    pub(crate) fn set(&mut self, color: Color, side: CastleSide, file: Option<u8>) {
        self.rooks[color.index()][side.index()] = file;
    }

    pub(crate) fn clear_color(&mut self, color: Color) {
        self.rooks[color.index()] = [None; 2];
    }

    /// Drops any right that relies on a rook standing on `sq`.
    pub(crate) fn clear_rook(&mut self, sq: Square) {
        for color in Color::ALL {
            if sq.rank() == color.back_rank() {
                for side in &mut self.rooks[color.index()] {
                    if *side == Some(sq.file()) {
                        *side = None;
                    }
                }
            }
        }
    }

    pub(crate) fn zobrist(&self) -> u64 {
        let mut h = 0;
        for color in Color::ALL {
            for file in self.rooks[color.index()].into_iter().flatten() {
                h ^= KEYS.castling[color.index()][file as usize];
            }
        }
        h
    }
}

/// How a finished game ended, as far as the board alone can tell.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum Outcome {
    Decisive { winner: Color },
    Draw,
}

/// A chess position: pieces, side to move, castling rights, en passant
/// square, move counters and a Zobrist hash kept up to date as moves are
/// played.
///
/// The en passant square is only set when a legal en passant capture
/// exists, so equal positions always have equal hashes and FENs.
#[derive(Clone, PartialEq, Eq)]
pub struct Position {
    pub(crate) by_role: [Bitboard; 6],
    pub(crate) by_color: [Bitboard; 2],
    pub(crate) turn: Color,
    pub(crate) castling: Castling,
    pub(crate) ep_square: Option<Square>,
    pub(crate) halfmoves: u32,
    pub(crate) fullmoves: u32,
    pub(crate) hash: u64,
    pub(crate) chess960: bool,
}

impl Default for Position {
    fn default() -> Position {
        Position::startpos()
    }
}

impl Position {
    pub const STARTPOS_FEN: &'static str =
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

    /// The standard starting position.
    pub fn startpos() -> Position {
        static START: OnceLock<Position> = OnceLock::new();
        START
            .get_or_init(|| Position::from_fen(Position::STARTPOS_FEN).expect("valid start FEN"))
            .clone()
    }

    /// Chess960 starting position number `index` (0..960) in the standard
    /// numbering, where 518 is the classical setup.
    pub fn chess960_start(index: u16) -> Option<Position> {
        if index >= 960 {
            return None;
        }
        let mut n = index as usize;
        let mut rank: [Option<char>; 8] = [None; 8];
        rank[(n % 4) * 2 + 1] = Some('B');
        n /= 4;
        rank[(n % 4) * 2] = Some('B');
        n /= 4;
        let place_nth_empty = |rank: &mut [Option<char>; 8], k: usize, c: char| {
            let file = (0..8)
                .filter(|&f| rank[f].is_none())
                .nth(k)
                .expect("enough empty files");
            rank[file] = Some(c);
        };
        place_nth_empty(&mut rank, n % 6, 'Q');
        n /= 6;
        const KNIGHTS: [(usize, usize); 10] = [
            (0, 1),
            (0, 2),
            (0, 3),
            (0, 4),
            (1, 2),
            (1, 3),
            (1, 4),
            (2, 3),
            (2, 4),
            (3, 4),
        ];
        let (k1, k2) = KNIGHTS[n];
        // Place the second knight first so the first index stays valid.
        place_nth_empty(&mut rank, k2, 'N');
        place_nth_empty(&mut rank, k1, 'N');
        place_nth_empty(&mut rank, 0, 'R');
        place_nth_empty(&mut rank, 0, 'K');
        place_nth_empty(&mut rank, 0, 'R');
        let white: String = rank.iter().map(|c| c.expect("all files filled")).collect();
        let black = white.to_ascii_lowercase();
        let fen = format!("{black}/pppppppp/8/8/8/8/PPPPPPPP/{white} w KQkq - 0 1");
        let mut pos = Position::from_fen(&fen).ok()?;
        pos.chess960 = true;
        Some(pos)
    }

    pub(crate) fn empty() -> Position {
        Position {
            by_role: [Bitboard::EMPTY; 6],
            by_color: [Bitboard::EMPTY; 2],
            turn: Color::White,
            castling: Castling::NONE,
            ep_square: None,
            halfmoves: 0,
            fullmoves: 1,
            hash: 0,
            chess960: false,
        }
    }

    #[inline]
    pub fn turn(&self) -> Color {
        self.turn
    }

    #[inline]
    pub fn by_role(&self, role: Role) -> Bitboard {
        self.by_role[role.index()]
    }

    #[inline]
    pub fn by_color(&self, color: Color) -> Bitboard {
        self.by_color[color.index()]
    }

    #[inline]
    pub fn pieces(&self, color: Color, role: Role) -> Bitboard {
        self.by_role[role.index()] & self.by_color[color.index()]
    }

    #[inline]
    pub fn occupied(&self) -> Bitboard {
        self.by_color[0] | self.by_color[1]
    }

    #[inline]
    pub fn role_at(&self, sq: Square) -> Option<Role> {
        if !self.occupied().contains(sq) {
            return None;
        }
        Role::ALL
            .into_iter()
            .find(|r| self.by_role[r.index()].contains(sq))
    }

    #[inline]
    pub fn piece_at(&self, sq: Square) -> Option<Piece> {
        let color = if self.by_color[0].contains(sq) {
            Color::White
        } else if self.by_color[1].contains(sq) {
            Color::Black
        } else {
            return None;
        };
        self.role_at(sq).map(|role| Piece::new(color, role))
    }

    /// Square of `color`'s king. Every valid position has exactly one.
    #[inline]
    pub fn king(&self, color: Color) -> Square {
        self.pieces(color, Role::King)
            .first()
            .expect("position has a king")
    }

    #[inline]
    pub fn castling(&self) -> Castling {
        self.castling
    }

    #[inline]
    pub fn ep_square(&self) -> Option<Square> {
        self.ep_square
    }

    /// Plies since the last capture or pawn move (for the 50-move rule).
    #[inline]
    pub fn halfmoves(&self) -> u32 {
        self.halfmoves
    }

    #[inline]
    pub fn fullmoves(&self) -> u32 {
        self.fullmoves
    }

    /// Zobrist hash of piece placement, side to move, castling rights and
    /// en passant file. Stable across builds.
    #[inline]
    pub fn hash(&self) -> u64 {
        self.hash
    }

    /// Whether `other` is the same position for the repetition rule: the
    /// same pieces on the same squares, the same side to move, the same
    /// castling rights and the same en passant square (which is only set
    /// when a legal en passant capture exists). Move counters do not count.
    ///
    /// Compares the boards themselves, not only the hashes, so a hash
    /// collision can never end a game.
    pub fn same_position(&self, other: &Position) -> bool {
        self.hash == other.hash
            && self.turn == other.turn
            && self.by_color == other.by_color
            && self.by_role == other.by_role
            && self.castling == other.castling
            && self.ep_square == other.ep_square
    }

    /// Whether castling moves use Chess960 notation (king takes rook in UCI).
    #[inline]
    pub fn is_chess960(&self) -> bool {
        self.chess960
    }

    pub fn set_chess960(&mut self, chess960: bool) {
        self.chess960 = chess960;
    }

    /// All pieces of either colour attacking `sq`, given an occupancy.
    #[inline]
    pub fn attackers_to(&self, sq: Square, occupied: Bitboard) -> Bitboard {
        let rooks = self.by_role(Role::Rook) | self.by_role(Role::Queen);
        let bishops = self.by_role(Role::Bishop) | self.by_role(Role::Queen);
        (attacks::pawn(Color::Black, sq) & self.pieces(Color::White, Role::Pawn))
            | (attacks::pawn(Color::White, sq) & self.pieces(Color::Black, Role::Pawn))
            | (attacks::knight(sq) & self.by_role(Role::Knight))
            | (attacks::king(sq) & self.by_role(Role::King))
            | (attacks::rook(sq, occupied) & rooks)
            | (attacks::bishop(sq, occupied) & bishops)
    }

    #[inline]
    pub fn is_attacked(&self, sq: Square, by: Color, occupied: Bitboard) -> bool {
        (self.attackers_to(sq, occupied) & self.by_color(by)).any()
    }

    /// Enemy pieces giving check to the side to move.
    #[inline]
    pub fn checkers(&self) -> Bitboard {
        let king = self.king(self.turn);
        self.attackers_to(king, self.occupied()) & self.by_color(!self.turn)
    }

    #[inline]
    pub fn is_check(&self) -> bool {
        self.checkers().any()
    }

    #[inline]
    pub(crate) fn put(&mut self, sq: Square, piece: Piece) {
        let bb = sq.bb();
        self.by_role[piece.role.index()] |= bb;
        self.by_color[piece.color.index()] |= bb;
        self.hash ^= KEYS.pieces[piece.index()][sq.index()];
    }

    #[inline]
    pub(crate) fn remove(&mut self, sq: Square, piece: Piece) {
        let bb = !sq.bb();
        self.by_role[piece.role.index()] &= bb;
        self.by_color[piece.color.index()] &= bb;
        self.hash ^= KEYS.pieces[piece.index()][sq.index()];
    }

    /// Recomputes the Zobrist hash from scratch.
    pub fn compute_hash(&self) -> u64 {
        let mut h = 0;
        for sq in self.occupied() {
            let piece = self.piece_at(sq).expect("occupied square has a piece");
            h ^= KEYS.pieces[piece.index()][sq.index()];
        }
        h ^= self.castling.zobrist();
        if let Some(ep) = self.ep_square {
            h ^= KEYS.ep[ep.file() as usize];
        }
        if self.turn == Color::Black {
            h ^= KEYS.turn;
        }
        h
    }

    /// Whether the pawn on `from` may legally capture en passant onto `ep`.
    pub(crate) fn ep_capture_is_legal(&self, from: Square, ep: Square) -> bool {
        let us = self.turn;
        let captured = Square::from_coords(ep.file(), from.rank());
        let occupied = (self.occupied() ^ from.bb() ^ captured.bb()) | ep.bb();
        let king = self.king(us);
        let attackers = self.attackers_to(king, occupied) & self.by_color(!us) & !captured.bb();
        attackers.is_empty()
    }

    pub(crate) fn any_legal_ep(&self, ep: Square) -> bool {
        let candidates = attacks::pawn(!self.turn, ep) & self.pieces(self.turn, Role::Pawn);
        candidates
            .into_iter()
            .any(|from| self.ep_capture_is_legal(from, ep))
    }

    /// Plays a move. The move must be legal in this position (as produced
    /// by the move generator or the SAN/UCI parsers).
    pub fn play(&mut self, m: Move) {
        let us = self.turn;
        let them = !us;
        let from = m.from();
        let to = m.to();
        let old_castling = self.castling;
        if let Some(ep) = self.ep_square.take() {
            self.hash ^= KEYS.ep[ep.file() as usize];
        }
        self.halfmoves = self.halfmoves.saturating_add(1);
        let mut ep_candidate = None;

        if m.is_castle() {
            let side = if to.file() > from.file() {
                CastleSide::King
            } else {
                CastleSide::Queen
            };
            let rank = us.back_rank();
            self.remove(from, Piece::new(us, Role::King));
            self.remove(to, Piece::new(us, Role::Rook));
            self.put(
                Square::from_coords(side.king_to_file(), rank),
                Piece::new(us, Role::King),
            );
            self.put(
                Square::from_coords(side.rook_to_file(), rank),
                Piece::new(us, Role::Rook),
            );
            self.castling.clear_color(us);
        } else {
            let role = self.role_at(from).expect("move from an empty square");
            if let Some(captured) = self.role_at(to) {
                self.remove(to, Piece::new(them, captured));
                self.halfmoves = 0;
                self.castling.clear_rook(to);
            } else if role == Role::Pawn && from.file() != to.file() {
                let captured = Square::from_coords(to.file(), from.rank());
                self.remove(captured, Piece::new(them, Role::Pawn));
            }
            self.remove(from, Piece::new(us, role));
            self.put(to, Piece::new(us, m.promotion_role().unwrap_or(role)));
            match role {
                Role::Pawn => {
                    self.halfmoves = 0;
                    if from.rank().abs_diff(to.rank()) == 2 {
                        ep_candidate = Some(Square::from_coords(
                            from.file(),
                            (from.rank() + to.rank()) / 2,
                        ));
                    }
                }
                Role::King => self.castling.clear_color(us),
                Role::Rook => self.castling.clear_rook(from),
                _ => {}
            }
        }

        if self.castling != old_castling {
            self.hash ^= old_castling.zobrist() ^ self.castling.zobrist();
        }
        self.turn = them;
        self.hash ^= KEYS.turn;
        if us == Color::Black {
            self.fullmoves = self.fullmoves.saturating_add(1);
        }
        if let Some(ep) = ep_candidate
            && self.any_legal_ep(ep)
        {
            self.ep_square = Some(ep);
            self.hash ^= KEYS.ep[ep.file() as usize];
        }
    }

    /// The position after a legal move.
    #[inline]
    pub fn after(&self, m: Move) -> Position {
        let mut p = self.clone();
        p.play(m);
        p
    }

    /// Passes the turn (a "null move", used in analysis and some PGN files).
    /// Must not be called while in check.
    pub fn play_null(&mut self) {
        if let Some(ep) = self.ep_square.take() {
            self.hash ^= KEYS.ep[ep.file() as usize];
        }
        self.halfmoves = self.halfmoves.saturating_add(1);
        if self.turn == Color::Black {
            self.fullmoves = self.fullmoves.saturating_add(1);
        }
        self.turn = !self.turn;
        self.hash ^= KEYS.turn;
    }

    pub fn is_checkmate(&self) -> bool {
        self.is_check() && !self.has_legal_moves()
    }

    pub fn is_stalemate(&self) -> bool {
        !self.is_check() && !self.has_legal_moves()
    }

    /// Neither side can possibly deliver mate: bare kings, a single minor
    /// piece, or only bishops all on one colour of square.
    pub fn is_insufficient_material(&self) -> bool {
        let heavy = self.by_role(Role::Pawn) | self.by_role(Role::Rook) | self.by_role(Role::Queen);
        if heavy.any() {
            return false;
        }
        let knights = self.by_role(Role::Knight);
        let bishops = self.by_role(Role::Bishop);
        if (knights | bishops).count() <= 1 {
            return true;
        }
        knights.is_empty()
            && ((bishops & Bitboard::LIGHT_SQUARES).is_empty()
                || (bishops & !Bitboard::LIGHT_SQUARES).is_empty())
    }

    /// Outcome decided by the board alone: checkmate, stalemate or dead
    /// position. Repetition and the 50-move rule need game history.
    pub fn outcome(&self) -> Option<Outcome> {
        if !self.has_legal_moves() {
            return Some(if self.is_check() {
                Outcome::Decisive { winner: !self.turn }
            } else {
                Outcome::Draw
            });
        }
        if self.is_insufficient_material() {
            return Some(Outcome::Draw);
        }
        None
    }

    /// Material counts as `[white, black]` × `[P, N, B, R, Q, K]`.
    pub fn material(&self) -> [[u8; 6]; 2] {
        let mut m = [[0u8; 6]; 2];
        for color in Color::ALL {
            for role in Role::ALL {
                m[color.index()][role.index()] = self.pieces(color, role).count() as u8;
            }
        }
        m
    }
}

impl fmt::Display for Position {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for rank in (0..8).rev() {
            write!(f, "{} ", rank + 1)?;
            for file in 0..8 {
                let c = self
                    .piece_at(Square::from_coords(file, rank))
                    .map_or('.', Piece::char);
                write!(f, " {c}")?;
            }
            writeln!(f)?;
        }
        writeln!(f, "   a b c d e f g h")
    }
}

impl fmt::Debug for Position {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Position({})", self.to_fen())
    }
}
