//! Standard Algebraic Notation and UCI move notation.

use std::fmt;

use crate::bitboard::Bitboard;
use crate::movegen::MoveList;
use crate::position::{CastleSide, Position};
use crate::types::{Move, Role, Square};

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum SanError {
    /// Not a well-formed move.
    Syntax,
    /// Well-formed, but no legal move matches.
    Illegal,
    /// More than one legal move matches.
    Ambiguous,
}

impl fmt::Display for SanError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            SanError::Syntax => "malformed move",
            SanError::Illegal => "illegal move",
            SanError::Ambiguous => "ambiguous move",
        })
    }
}

impl std::error::Error for SanError {}

fn promotion_role(c: u8) -> Option<Role> {
    match c {
        b'N' | b'n' => Some(Role::Knight),
        b'B' | b'b' => Some(Role::Bishop),
        b'R' | b'r' => Some(Role::Rook),
        b'Q' | b'q' => Some(Role::Queen),
        _ => None,
    }
}

impl Position {
    fn castle_side_of(m: Move) -> CastleSide {
        if m.to().file() > m.from().file() {
            CastleSide::King
        } else {
            CastleSide::Queen
        }
    }

    /// SAN of a legal move, with `+` or `#` when it gives check or mate.
    pub fn san(&self, m: Move) -> String {
        let mut s = self.san_without_suffix(m);
        let after = self.after(m);
        if after.is_check() {
            s.push(if after.has_legal_moves() { '+' } else { '#' });
        }
        s
    }

    /// SAN of a legal move without the check suffix (cheaper).
    pub fn san_without_suffix(&self, m: Move) -> String {
        if m.is_castle() {
            return match Position::castle_side_of(m) {
                CastleSide::King => "O-O".to_owned(),
                CastleSide::Queen => "O-O-O".to_owned(),
            };
        }
        let from = m.from();
        let to = m.to();
        let role = self.role_at(from).expect("move from an empty square");
        let capture =
            self.occupied().contains(to) || (role == Role::Pawn && from.file() != to.file());
        let mut s = String::with_capacity(8);
        if role == Role::Pawn {
            if capture {
                s.push(from.file_char());
                s.push('x');
            }
            s.push(to.file_char());
            s.push(to.rank_char());
            if let Some(promo) = m.promotion_role() {
                s.push('=');
                s.push(promo.char());
            }
            return s;
        }
        s.push(role.char());
        if role != Role::King {
            let mut others = MoveList::new();
            let candidates = self.pieces(self.turn, role) & !from.bb();
            self.generate(&mut others, candidates, to.bb(), false);
            let others = others
                .iter()
                .fold(Bitboard::EMPTY, |acc, o| acc.with(o.from()));
            if others.any() {
                let same_file = (others & Bitboard::file(from.file())).any();
                let same_rank = (others & Bitboard::rank(from.rank())).any();
                if !same_file {
                    s.push(from.file_char());
                } else if !same_rank {
                    s.push(from.rank_char());
                } else {
                    s.push(from.file_char());
                    s.push(from.rank_char());
                }
            }
        }
        if capture {
            s.push('x');
        }
        s.push(to.file_char());
        s.push(to.rank_char());
        s
    }

    /// Parses SAN leniently: accepts `0-0`, missing or extra capture marks,
    /// annotations such as `!?`, and a missing promotion piece (queen).
    pub fn parse_san(&self, san: &str) -> Result<Move, SanError> {
        self.parse_san_bytes(san.as_bytes())
    }

    pub fn parse_san_bytes(&self, san: &[u8]) -> Result<Move, SanError> {
        let mut b = san;
        while let [rest @ .., last] = b {
            if matches!(last, b'+' | b'#' | b'!' | b'?' | b' ') {
                b = rest;
            } else {
                break;
            }
        }
        match b {
            b"O-O" | b"0-0" | b"o-o" => return self.find_castle(CastleSide::King),
            b"O-O-O" | b"0-0-0" | b"o-o-o" => return self.find_castle(CastleSide::Queen),
            [] => return Err(SanError::Syntax),
            _ => {}
        }

        let (role, mut rest) = match b[0] {
            b'N' => (Role::Knight, &b[1..]),
            b'B' => (Role::Bishop, &b[1..]),
            b'R' => (Role::Rook, &b[1..]),
            b'Q' => (Role::Queen, &b[1..]),
            b'K' => (Role::King, &b[1..]),
            b'P' => (Role::Pawn, &b[1..]),
            _ => (Role::Pawn, b),
        };

        // Promotion suffix: "e8=Q" or "e8Q".
        let mut promo = None;
        if role == Role::Pawn
            && let [head @ .., last] = rest
            && let Some(r) = promotion_role(*last)
        {
            match head {
                [h @ .., b'='] => {
                    promo = Some(r);
                    rest = h;
                }
                [.., d] if d.is_ascii_digit() => {
                    promo = Some(r);
                    rest = head;
                }
                _ => {}
            }
        }

        if rest.len() < 2 {
            return Err(SanError::Syntax);
        }
        let (disambig, dest) = rest.split_at(rest.len() - 2);
        let to = Square::from_bytes(dest).ok_or(SanError::Syntax)?;
        let mut from_mask = self.pieces(self.turn, role);
        for &c in disambig {
            match c {
                b'a'..=b'h' => from_mask &= Bitboard::file(c - b'a'),
                b'1'..=b'8' => from_mask &= Bitboard::rank(c - b'1'),
                b'x' | b':' | b'-' => {}
                _ => return Err(SanError::Syntax),
            }
        }

        let mut list = MoveList::new();
        self.generate(&mut list, from_mask, to.bb(), false);
        let pick = |want: Option<Role>| -> Result<Option<Move>, SanError> {
            let mut found = None;
            for &m in list.iter() {
                if m.promotion_role() == want {
                    if found.is_some() {
                        return Err(SanError::Ambiguous);
                    }
                    found = Some(m);
                }
            }
            Ok(found)
        };
        if let Some(m) = pick(promo)? {
            return Ok(m);
        }
        if promo.is_none()
            && let Some(m) = pick(Some(Role::Queen))?
        {
            return Ok(m);
        }
        // "Kg1" written for castling in some old files.
        if role == Role::King && disambig.is_empty() {
            for side in CastleSide::ALL {
                if to.file() == side.king_to_file()
                    && to.rank() == self.turn.back_rank()
                    && let Ok(m) = self.find_castle(side)
                    && self.king(self.turn).file().abs_diff(to.file()) >= 2
                {
                    return Ok(m);
                }
            }
        }
        Err(SanError::Illegal)
    }

    fn find_castle(&self, side: CastleSide) -> Result<Move, SanError> {
        let us = self.turn;
        let rook = self
            .castling
            .rook_square(us, side)
            .ok_or(SanError::Illegal)?;
        let king = self.king(us);
        let m = Move::castle(king, rook);
        let mut list = MoveList::new();
        self.generate(&mut list, king.bb(), Bitboard::EMPTY, true);
        if list.contains(&m) {
            Ok(m)
        } else {
            Err(SanError::Illegal)
        }
    }

    /// UCI notation. Castling is written as the king's two-square move in
    /// standard chess and as king-takes-rook in Chess960.
    pub fn uci(&self, m: Move) -> String {
        let to = if m.is_castle() && !self.chess960 {
            Square::from_coords(Position::castle_side_of(m).king_to_file(), m.from().rank())
        } else {
            m.to()
        };
        let mut s = format!("{}{}", m.from(), to);
        if let Some(r) = m.promotion_role() {
            s.push(r.char().to_ascii_lowercase());
        }
        s
    }

    /// Parses UCI notation, accepting either castling convention.
    pub fn parse_uci(&self, uci: &str) -> Result<Move, SanError> {
        let b = uci.as_bytes();
        if b.len() != 4 && b.len() != 5 {
            return Err(SanError::Syntax);
        }
        let from = Square::from_bytes(&b[0..2]).ok_or(SanError::Syntax)?;
        let to = Square::from_bytes(&b[2..4]).ok_or(SanError::Syntax)?;
        let promo = match b.get(4) {
            Some(&c) => Some(promotion_role(c).ok_or(SanError::Syntax)?),
            None => None,
        };
        let us = self.turn;
        let mut m = match promo {
            Some(role) => Move::promotion(from, to, role),
            None => Move::normal(from, to),
        };
        if promo.is_none() && self.pieces(us, Role::King).contains(from) {
            if self.pieces(us, Role::Rook).contains(to) {
                m = Move::castle(from, to);
            } else if from.rank() == to.rank() && from.file().abs_diff(to.file()) == 2 {
                for side in CastleSide::ALL {
                    if side.king_to_file() == to.file()
                        && let Some(rook) = self.castling.rook_square(us, side)
                    {
                        m = Move::castle(from, rook);
                    }
                }
            }
        }
        if self.is_legal(m) {
            Ok(m)
        } else {
            Err(SanError::Illegal)
        }
    }
}
