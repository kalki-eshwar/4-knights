//! Searching for a kind of position rather than an exact one: pieces on
//! some squares, ranges of material, features such as an isolated queen's
//! pawn, and things that happen in a game such as a sacrifice.

use sq_rules::{Bitboard, Color, Move, Piece, Position, Role, Square};

use crate::encode::decode_moves;
use crate::error::{Error, Result};
use crate::meta::GameResult;

/// What to look for. Everything set must hold in the same position (and,
/// for `events`, in the same game).
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Pattern {
    /// What a square must hold: piece letters ("Nn"), `.` for empty, `+`
    /// for any White piece and `-` for any Black one. One of them is enough.
    pub squares: Vec<(Square, String)>,
    /// Fewest and most of each piece, `[colour][role]`.
    pub material: [[Option<(u8, u8)>; 6]; 2],
    /// White's material less Black's, in pawns (minor pieces 3, rook 5, queen 9).
    pub balance: Option<(i32, i32)>,
    pub features: Vec<Feature>,
    pub events: Vec<Event>,
    /// Positions in a row (one after each half-move) that must fit; 0 and
    /// 1: once is enough.
    pub lasting: u16,
    /// Move numbers between which it must be reached.
    pub moves: (Option<u16>, Option<u16>),
    /// Also with the colours exchanged (and the board turned round).
    pub either_color: bool,
    /// Also with king's and queen's side exchanged.
    pub mirrored: bool,
}

/// A feature of one position, for either side.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum Feature {
    /// A bishop each, on squares of different colours.
    OppositeBishops,
    /// Two bishops against at most one.
    BishopPair,
    /// Queens on the board and the kings on opposite wings.
    OppositeCastling,
    IsolatedQueensPawn,
    /// Pawns on the c- and d-files with none beside them.
    HangingPawns,
    DoubledPawns,
    PassedPawn,
    ConnectedPassedPawns,
    /// Two rooks on the seventh rank (Black's: the second).
    RooksOnSeventh,
    /// A pawn one step from promotion.
    PawnOnSeventh,
}

/// Something that happens in a game.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum Event {
    /// The winner gives up a piece or more and is still down four half-moves later.
    Sacrifice,
    /// The winner gives a rook for a minor piece.
    ExchangeSacrifice,
    /// The winner gives up the queen for less than its worth.
    QueenSacrifice,
    Checkmate,
    SmotheredMate,
    Stalemate,
    Underpromotion,
    EnPassant,
}

macro_rules! names {
    ($type:ident, $what:literal, $($name:literal => $value:ident),+ $(,)?) => {
        impl std::str::FromStr for $type {
            type Err = Error;
            fn from_str(s: &str) -> Result<$type> {
                match s {
                    $($name => Ok($type::$value),)+
                    _ => Err(Error::Invalid(format!(concat!("unknown ", $what, " '{}'"), s))),
                }
            }
        }
    };
}
names!(Feature, "feature",
    "opposite_bishops" => OppositeBishops, "bishop_pair" => BishopPair,
    "opposite_castling" => OppositeCastling, "iqp" => IsolatedQueensPawn,
    "hanging_pawns" => HangingPawns, "doubled_pawns" => DoubledPawns,
    "passed_pawn" => PassedPawn, "connected_passed" => ConnectedPassedPawns,
    "rooks_on_seventh" => RooksOnSeventh, "pawn_on_seventh" => PawnOnSeventh,
);
names!(Event, "event",
    "sacrifice" => Sacrifice, "exchange_sacrifice" => ExchangeSacrifice,
    "queen_sacrifice" => QueenSacrifice, "checkmate" => Checkmate,
    "smothered_mate" => SmotheredMate, "stalemate" => Stalemate,
    "underpromotion" => Underpromotion, "en_passant" => EnPassant,
);

/// One way round of a pattern (as given, colours exchanged, mirrored).
#[derive(Clone, Default)]
struct Variant {
    /// Squares that must hold exactly this piece: the usual case, tested
    /// eight squares at a time.
    must: [[Bitboard; 6]; 2],
    empty: Bitboard,
    /// Squares that may hold one of several things, as bits: a piece's is
    /// `colour * 6 + role`, an empty square's is 12.
    any: Vec<(Square, u16)>,
    material: [[Option<(u8, u8)>; 6]; 2],
    balance: Option<(i32, i32)>,
}

/// A pattern made ready for testing many positions.
pub(crate) struct Matcher {
    variants: Vec<Variant>,
    features: Vec<Feature>,
    events: Vec<Event>,
    lasting: u16,
    moves: (u32, u32),
    /// Whether positions are to be tested at all (or only events).
    positions: bool,
}

fn value(role: Role) -> i32 {
    match role {
        Role::Pawn => 1,
        Role::Knight | Role::Bishop => 3,
        Role::Rook => 5,
        Role::Queen => 9,
        Role::King => 0,
    }
}
const ROLES: [Role; 6] = [
    Role::Pawn,
    Role::Knight,
    Role::Bishop,
    Role::Rook,
    Role::Queen,
    Role::King,
];

fn bits_of(spec: &str) -> Result<u16> {
    let mut bits = 0u16;
    for c in spec.chars() {
        bits |= match c {
            '.' => 1 << 12,
            '+' => 0b11_1111,
            '-' => 0b11_1111 << 6,
            _ => {
                let p = Piece::from_char(c).ok_or_else(|| {
                    Error::Invalid(format!("unknown piece '{c}' in the position to find"))
                })?;
                1 << (p.color.index() * 6 + p.role.index())
            }
        };
    }
    if bits == 0 {
        return Err(Error::Invalid(
            "a square of the position to find has no piece".into(),
        ));
    }
    Ok(bits)
}

impl Pattern {
    /// Whether it asks for nothing.
    pub fn is_empty(&self) -> bool {
        !self.has_position() && self.events.is_empty()
    }

    fn has_position(&self) -> bool {
        !self.squares.is_empty()
            || !self.features.is_empty()
            || self.balance.is_some()
            || self.material.iter().flatten().any(Option::is_some)
    }

    pub(crate) fn matcher(&self) -> Result<Matcher> {
        let mut variants = Vec::new();
        for swap in [false, true] {
            for mirror in [false, true] {
                if (swap && !self.either_color) || (mirror && !self.mirrored) {
                    continue;
                }
                variants.push(self.variant(swap, mirror)?);
            }
        }
        Ok(Matcher {
            variants,
            features: self.features.clone(),
            events: self.events.clone(),
            lasting: self.lasting.max(1),
            moves: (
                self.moves.0.unwrap_or(0).into(),
                self.moves.1.map_or(u32::MAX, u32::from),
            ),
            positions: self.has_position(),
        })
    }

    fn variant(&self, swap: bool, mirror: bool) -> Result<Variant> {
        let mut v = Variant::default();
        for (sq, spec) in &self.squares {
            let file = if mirror { 7 - sq.file() } else { sq.file() };
            let rank = if swap { 7 - sq.rank() } else { sq.rank() };
            let at = Square::from_coords(file, rank);
            let mut bits = bits_of(spec)?;
            if swap {
                bits = (bits & 1 << 12) | ((bits >> 6) & 0b11_1111) | ((bits & 0b11_1111) << 6);
            }
            if bits == 1 << 12 {
                v.empty = v.empty.with(at);
            } else if bits.count_ones() == 1 {
                let i = bits.trailing_zeros() as usize;
                v.must[i / 6][i % 6] = v.must[i / 6][i % 6].with(at);
            } else {
                v.any.push((at, bits));
            }
        }
        v.material = self.material;
        v.balance = self.balance;
        if swap {
            v.material.swap(0, 1);
            v.balance = v.balance.map(|(lo, hi)| (-hi, -lo));
        }
        Ok(v)
    }
}

impl Variant {
    fn matches(&self, p: &Position) -> bool {
        if (self.empty & p.occupied()).any() {
            return false;
        }
        for (c, color) in [Color::White, Color::Black].into_iter().enumerate() {
            for role in ROLES {
                let must = self.must[c][role.index()];
                if must.any() && (must & p.pieces(color, role)) != must {
                    return false;
                }
                if let Some((lo, hi)) = self.material[c][role.index()] {
                    let n = p.pieces(color, role).count() as u8;
                    if n < lo || n > hi {
                        return false;
                    }
                }
            }
        }
        if let Some((lo, hi)) = self.balance {
            let b = balance(p);
            if b < lo || b > hi {
                return false;
            }
        }
        self.any.iter().all(|&(sq, bits)| {
            let is = p
                .piece_at(sq)
                .map_or(12, |x| x.color.index() * 6 + x.role.index());
            bits & (1 << is) != 0
        })
    }
}

/// White's material less Black's, in pawns.
fn balance(p: &Position) -> i32 {
    ROLES
        .into_iter()
        .map(|r| {
            value(r)
                * (p.pieces(Color::White, r).count() as i32
                    - p.pieces(Color::Black, r).count() as i32)
        })
        .sum()
}

/// The files with a pawn of `color`, as bits.
fn pawn_files(pawns: Bitboard) -> u8 {
    let mut files = 0u8;
    for sq in pawns {
        files |= 1 << sq.file();
    }
    files
}

/// Pawns no enemy pawn can stop or capture on their way.
fn passed(p: &Position, color: Color) -> Vec<Square> {
    let theirs = p.pieces(color.other(), Role::Pawn);
    p.pieces(color, Role::Pawn)
        .into_iter()
        .filter(|sq| {
            !theirs.into_iter().any(|t| {
                t.file().abs_diff(sq.file()) <= 1
                    && if color.is_white() {
                        t.rank() > sq.rank()
                    } else {
                        t.rank() < sq.rank()
                    }
            })
        })
        .collect()
}

impl Feature {
    fn holds(self, p: &Position) -> bool {
        let either = |f: &dyn Fn(Color) -> bool| f(Color::White) || f(Color::Black);
        let pawns = |c: Color| p.pieces(c, Role::Pawn);
        match self {
            Feature::OppositeBishops => {
                let (w, b) = (
                    p.pieces(Color::White, Role::Bishop),
                    p.pieces(Color::Black, Role::Bishop),
                );
                w.count() == 1
                    && b.count() == 1
                    && w.first().map(Square::is_light) != b.first().map(Square::is_light)
            }
            Feature::BishopPair => either(&|c| {
                p.pieces(c, Role::Bishop).count() >= 2
                    && p.pieces(c.other(), Role::Bishop).count() < 2
            }),
            Feature::OppositeCastling => {
                let (w, b) = (p.king(Color::White), p.king(Color::Black));
                p.by_role(Role::Queen).count() >= 2
                    && w.rank() <= 1
                    && b.rank() >= 6
                    && ((w.file() <= 2 && b.file() >= 6) || (w.file() >= 6 && b.file() <= 2))
            }
            Feature::IsolatedQueensPawn => either(&|c| {
                let f = pawn_files(pawns(c));
                f & 0b1_1100 == 0b1000 && pawn_files(pawns(c.other())) & 0b1000 == 0
            }),
            Feature::HangingPawns => either(&|c| {
                pawn_files(pawns(c)) & 0b1_1110 == 0b1100
                    && pawn_files(pawns(c.other())) & 0b1100 == 0
            }),
            Feature::DoubledPawns => {
                either(&|c| pawns(c).count() > pawn_files(pawns(c)).count_ones())
            }
            Feature::PassedPawn => either(&|c| !passed(p, c).is_empty()),
            Feature::ConnectedPassedPawns => either(&|c| {
                let all = passed(p, c);
                all.iter()
                    .any(|a| all.iter().any(|b| a.file().abs_diff(b.file()) == 1))
            }),
            Feature::RooksOnSeventh => either(&|c| {
                let rank = if c.is_white() { 6 } else { 1 };
                (p.pieces(c, Role::Rook) & Bitboard::rank(rank)).count() >= 2
            }),
            Feature::PawnOnSeventh => either(&|c| {
                let rank = if c.is_white() { 6 } else { 1 };
                (pawns(c) & Bitboard::rank(rank)).any()
            }),
        }
    }
}

/// Half-moves a sacrifice must stay unrewarded.
const DOWN_FOR: usize = 4;

/// The half-move after which `side` is down by at least `by` and stays so
/// (or mates), having been no worse than a pawn down before. `more` is
/// tested on every position while it is down, `given` on the last position
/// before and the first after.
fn sacrificed(
    side: Color,
    by: i32,
    kept: &[Kept],
    mated: bool,
    more: impl Fn(&Kept) -> bool,
    given: impl Fn(&Kept, &Kept) -> bool,
) -> Option<usize> {
    let of = |k: &Kept| {
        if side.is_white() {
            k.balance
        } else {
            -k.balance
        }
    };
    let down = |k: &Kept| of(k) <= -by && more(k);
    for i in 1..kept.len() {
        if !down(&kept[i]) || of(&kept[i - 1]) < -1 || !given(&kept[i - 1], &kept[i]) {
            continue;
        }
        let rest = &kept[i..kept.len().min(i + 1 + DOWN_FOR)];
        let whole = rest.len() > DOWN_FOR;
        if rest.iter().all(down) && (whole || (mated && rest.len() > 1)) {
            return Some(i);
        }
    }
    None
}

/// What of a position the sacrifices need.
#[derive(Copy, Clone)]
struct Kept {
    balance: i32,
    /// White's and Black's queens, rooks and minor pieces.
    pieces: [(u8, u8, u8); 2],
}

impl Matcher {
    fn position(&self, v: &Variant, p: &Position) -> bool {
        (self.moves.0..=self.moves.1).contains(&p.fullmoves())
            && v.matches(p)
            && self.features.iter().all(|f| f.holds(p))
    }

    /// The half-move of the game after which what was asked for is on the
    /// board; `None` if it never is.
    pub(crate) fn find(&self, start: &Position, moves: &[u8], result: GameResult) -> Option<u32> {
        let mut runs = [0u16; 4];
        let mut at: Option<u32> = None;
        let mut ply = 0u32;
        let mut see = |p: &Position, ply: u32| {
            if at.is_some() || !self.positions {
                return;
            }
            for (v, run) in self.variants.iter().zip(&mut runs) {
                *run = if self.position(v, p) { *run + 1 } else { 0 };
                if *run >= self.lasting {
                    // Where it began.
                    at = Some(ply + 1 - u32::from(self.lasting));
                    return;
                }
            }
        };
        if self.events.is_empty() {
            let end = decode_moves(start, moves, |p, _| {
                see(p, ply);
                ply += 1;
                true
            });
            if let Some(end) = end {
                see(&end, ply);
            }
            return at;
        }
        let mut kept: Vec<Kept> = Vec::with_capacity(moves.len() + 1);
        let (mut promoted, mut passant) = (None, None);
        let keep = |p: &Position| {
            let n = |c, r| p.pieces(c, r).count() as u8;
            let side = |c| {
                (
                    n(c, Role::Queen),
                    n(c, Role::Rook),
                    n(c, Role::Knight) + n(c, Role::Bishop),
                )
            };
            Kept {
                balance: balance(p),
                pieces: [side(Color::White), side(Color::Black)],
            }
        };
        let end = decode_moves(start, moves, |p, m| {
            see(p, ply);
            kept.push(keep(p));
            ply += 1;
            if m.promotion_role().is_some_and(|r| r != Role::Queen) {
                promoted.get_or_insert(ply);
            }
            if is_en_passant(p, m) {
                passant.get_or_insert(ply);
            }
            true
        })?;
        see(&end, ply);
        kept.push(keep(&end));
        if self.positions && at.is_none() {
            return None;
        }
        let mated = end.is_checkmate();
        let winner = match result {
            GameResult::WhiteWins => Some(Color::White),
            GameResult::BlackWins => Some(Color::Black),
            _ if mated => Some(end.turn().other()),
            _ => None,
        };
        let mut first = None;
        for e in &self.events {
            let sides = |k: &Kept, s: Color| (k.pieces[s.index()], k.pieces[s.other().index()]);
            let here = match e {
                Event::Checkmate => mated.then_some(ply),
                Event::Stalemate => end.is_stalemate().then_some(ply),
                Event::SmotheredMate => (mated && smothered(&end)).then_some(ply),
                Event::Underpromotion => promoted,
                Event::EnPassant => passant,
                Event::Sacrifice => winner
                    .and_then(|s| {
                        // Pawns can be some of what it gets for a piece.
                        sacrificed(
                            s,
                            1,
                            &kept,
                            mated,
                            |k| {
                                let worth = |(q, r, m): (u8, u8, u8)| 9 * q + 5 * r + 3 * m;
                                let (us, them) = sides(k, s);
                                worth(us) + 3 <= worth(them)
                            },
                            |_, _| true,
                        )
                    })
                    .map(|i| i as u32),
                Event::QueenSacrifice => winner
                    .and_then(|s| {
                        let queens = |k: &Kept| k.pieces[s.index()].0;
                        sacrificed(s, 1, &kept, mated, |_| true, |a, b| queens(b) < queens(a))
                    })
                    .map(|i| i as u32),
                Event::ExchangeSacrifice => winner
                    .and_then(|s| {
                        sacrificed(
                            s,
                            1,
                            &kept,
                            mated,
                            |k| {
                                let (us, them) = sides(k, s);
                                us.0 == them.0 && us.1 + 1 == them.1 && us.2 == them.2 + 1
                            },
                            |_, _| true,
                        )
                    })
                    .map(|i| i as u32),
            }?;
            first.get_or_insert(here);
        }
        at.or(first)
    }
}

fn is_en_passant(p: &Position, m: Move) -> bool {
    p.ep_square() == Some(m.to())
        && p.role_at(m.from()) == Some(Role::Pawn)
        && m.from().file() != m.to().file()
}

/// Mate by a knight to a king with no empty square beside it.
fn smothered(p: &Position) -> bool {
    let king = p.king(p.turn());
    let checkers = p.checkers();
    checkers.count() == 1
        && checkers.first().and_then(|s| p.role_at(s)) == Some(Role::Knight)
        && (sq_rules::attacks::king(king) & !p.by_color(p.turn())).is_empty()
}

/// Whether `needle` (lower case, single spaces) is in a comment of `pgn`.
pub(crate) fn in_comments(pgn: &str, needle: &str) -> bool {
    let mut rest = pgn;
    // Tags may hold braces.
    if let Some(at) = rest.rfind("]\n\n") {
        rest = &rest[at + 3..];
    }
    while let Some(open) = rest.find('{') {
        let after = &rest[open + 1..];
        let close = after.find('}').unwrap_or(after.len());
        // Text wrapped over lines is one text; "[%clk ...]" is not text.
        let mut comment = &after[..close];
        let mut text = String::with_capacity(close);
        while let Some(command) = comment.find("[%") {
            text.push_str(&comment[..command]);
            text.push(' ');
            comment = comment[command..].split_once(']').map_or("", |x| x.1);
        }
        text.push_str(comment);
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.to_lowercase().contains(needle) {
            return true;
        }
        rest = &after[(close + 1).min(after.len())..];
    }
    false
}
