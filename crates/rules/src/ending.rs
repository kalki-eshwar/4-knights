//! How games end: results, the ways a game can finish, and the rules that
//! decide them. Every interface (desktop, phone, browser, the online
//! server) asks this module rather than deciding for itself.
//!
//! Endings come from two places, and only from these:
//!
//! - **The board.** [`Game`] tracks the positions of a game and ends it on
//!   checkmate, stalemate, insufficient material, threefold repetition or
//!   the fifty-move rule, as soon as one happens (no claim is needed, as on
//!   Lichess). [`Ending::of_position`] gives the endings a single position
//!   decides without history.
//! - **The players or the clock.** [`Ending::resignation`],
//!   [`Ending::agreement`], [`Ending::aborted`] and [`Ending::timeout`] are
//!   the only ways to make the other endings.
//!
//! Every ending has a stable code ([`Termination::code`]) for JSON and
//! storage.

use std::fmt;

use crate::bitboard::Bitboard;
use crate::position::Position;
use crate::types::{Color, Move, Role};

/// The result of a finished game. An aborted game has none.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum GameResult {
    WhiteWins,
    BlackWins,
    Draw,
}

impl GameResult {
    pub const ALL: [GameResult; 3] = [
        GameResult::WhiteWins,
        GameResult::BlackWins,
        GameResult::Draw,
    ];

    /// A win for `color`.
    pub const fn win_for(color: Color) -> GameResult {
        match color {
            Color::White => GameResult::WhiteWins,
            Color::Black => GameResult::BlackWins,
        }
    }

    pub const fn winner(self) -> Option<Color> {
        match self {
            GameResult::WhiteWins => Some(Color::White),
            GameResult::BlackWins => Some(Color::Black),
            GameResult::Draw => None,
        }
    }

    /// PGN notation: `1-0`, `0-1` or `1/2-1/2`.
    pub const fn as_str(self) -> &'static str {
        match self {
            GameResult::WhiteWins => "1-0",
            GameResult::BlackWins => "0-1",
            GameResult::Draw => "1/2-1/2",
        }
    }

    /// Parses PGN notation (`½-½` is accepted for a draw).
    pub fn parse(s: &str) -> Option<GameResult> {
        match s.trim() {
            "1-0" => Some(GameResult::WhiteWins),
            "0-1" => Some(GameResult::BlackWins),
            "1/2-1/2" | "½-½" => Some(GameResult::Draw),
            _ => None,
        }
    }

    /// White's score: 1, ½ or 0. For ratings.
    pub const fn white_score(self) -> f64 {
        match self {
            GameResult::WhiteWins => 1.0,
            GameResult::BlackWins => 0.0,
            GameResult::Draw => 0.5,
        }
    }
}

impl fmt::Display for GameResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// How a game finished.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum Termination {
    Checkmate,
    Stalemate,
    /// Neither side can possibly checkmate (a dead position).
    InsufficientMaterial,
    ThreefoldRepetition,
    /// A hundred half-moves without a capture or a pawn move.
    FiftyMoves,
    Resignation,
    /// A flag fell and the opponent could still checkmate.
    Timeout,
    /// A flag fell, but the opponent had no way to checkmate: a draw.
    TimeoutVsInsufficientMaterial,
    /// Draw agreed by both players.
    Agreement,
    /// Ended before it really began; nobody wins and it is not rated.
    Aborted,
}

impl Termination {
    pub const ALL: [Termination; 10] = [
        Termination::Checkmate,
        Termination::Stalemate,
        Termination::InsufficientMaterial,
        Termination::ThreefoldRepetition,
        Termination::FiftyMoves,
        Termination::Resignation,
        Termination::Timeout,
        Termination::TimeoutVsInsufficientMaterial,
        Termination::Agreement,
        Termination::Aborted,
    ];

    /// Stable code for JSON, the online protocol and storage.
    pub const fn code(self) -> &'static str {
        match self {
            Termination::Checkmate => "checkmate",
            Termination::Stalemate => "stalemate",
            Termination::InsufficientMaterial => "insufficient_material",
            Termination::ThreefoldRepetition => "threefold_repetition",
            Termination::FiftyMoves => "fifty_moves",
            Termination::Resignation => "resignation",
            Termination::Timeout => "timeout",
            Termination::TimeoutVsInsufficientMaterial => "timeout_vs_insufficient_material",
            Termination::Agreement => "agreement",
            Termination::Aborted => "aborted",
        }
    }

    /// Plain English, for messages: "threefold repetition".
    pub const fn name(self) -> &'static str {
        match self {
            Termination::Checkmate => "checkmate",
            Termination::Stalemate => "stalemate",
            Termination::InsufficientMaterial => "insufficient material",
            Termination::ThreefoldRepetition => "threefold repetition",
            Termination::FiftyMoves => "fifty-move rule",
            Termination::Resignation => "resignation",
            Termination::Timeout => "timeout",
            Termination::TimeoutVsInsufficientMaterial => "timeout vs insufficient material",
            Termination::Agreement => "agreement",
            Termination::Aborted => "aborted",
        }
    }

    /// Reads a code. Also accepts [`name`](Termination::name), which is
    /// what the online server stored before these codes existed, and the
    /// app's board status words (`insufficient`, `repetition`, `fifty`).
    pub fn from_code(code: &str) -> Option<Termination> {
        let code = code.trim();
        if let Some(t) = Termination::ALL
            .into_iter()
            .find(|t| t.code() == code || t.name() == code)
        {
            return Some(t);
        }
        match code {
            "insufficient" => Some(Termination::InsufficientMaterial),
            "repetition" => Some(Termination::ThreefoldRepetition),
            "fifty" => Some(Termination::FiftyMoves),
            _ => None,
        }
    }

    /// The PGN `Termination` tag: `normal`, `time forfeit` or `abandoned`.
    pub const fn pgn_termination(self) -> &'static str {
        match self {
            Termination::Timeout | Termination::TimeoutVsInsufficientMaterial => "time forfeit",
            Termination::Aborted => "abandoned",
            _ => "normal",
        }
    }

    /// Whether the board alone decided it (no player or clock involved).
    pub const fn is_board(self) -> bool {
        matches!(
            self,
            Termination::Checkmate
                | Termination::Stalemate
                | Termination::InsufficientMaterial
                | Termination::ThreefoldRepetition
                | Termination::FiftyMoves
        )
    }
}

impl fmt::Display for Termination {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

/// How a game ended: the result and the reason.
///
/// The fields are private so that endings only come from the board
/// ([`Game`], [`Ending::of_position`]) or from the constructors for
/// resigning, agreeing a draw, aborting and running out of time.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub struct Ending {
    result: Option<GameResult>,
    termination: Termination,
}

impl Ending {
    /// `loser` resigned.
    pub const fn resignation(loser: Color) -> Ending {
        Ending {
            result: Some(GameResult::win_for(loser.other())),
            termination: Termination::Resignation,
        }
    }

    /// A draw agreed by both players.
    pub const fn agreement() -> Ending {
        Ending {
            result: Some(GameResult::Draw),
            termination: Termination::Agreement,
        }
    }

    /// The game was called off: no result, nothing to rate.
    pub const fn aborted() -> Ending {
        Ending {
            result: None,
            termination: Termination::Aborted,
        }
    }

    /// `flagged` ran out of time in `pos`. The opponent wins if they could
    /// still checkmate by any series of legal moves; otherwise it is a draw
    /// (FIDE Article 6.9).
    pub fn timeout(pos: &Position, flagged: Color) -> Ending {
        if can_checkmate(pos, flagged.other()) {
            Ending {
                result: Some(GameResult::win_for(flagged.other())),
                termination: Termination::Timeout,
            }
        } else {
            Ending {
                result: Some(GameResult::Draw),
                termination: Termination::TimeoutVsInsufficientMaterial,
            }
        }
    }

    /// The ending `pos` decides on its own, without the game's history:
    /// checkmate, stalemate, insufficient material or the fifty-move rule
    /// (from the position's half-move counter). Repetition needs the
    /// history; use [`Game`] for that.
    pub fn of_position(pos: &Position) -> Option<Ending> {
        board_ending(pos, false)
    }

    /// The result; `None` for an aborted game.
    pub const fn result(self) -> Option<GameResult> {
        self.result
    }

    pub const fn termination(self) -> Termination {
        self.termination
    }

    /// PGN result: `1-0`, `0-1`, `1/2-1/2`, or `*` for an aborted game.
    pub const fn result_str(self) -> &'static str {
        match self.result {
            Some(r) => r.as_str(),
            None => "*",
        }
    }

    pub const fn winner(self) -> Option<Color> {
        match self.result {
            Some(r) => r.winner(),
            None => None,
        }
    }

    /// White's score, for ratings; `None` for an aborted game.
    pub const fn white_score(self) -> Option<f64> {
        match self.result {
            Some(r) => Some(r.white_score()),
            None => None,
        }
    }

    pub const fn is_aborted(self) -> bool {
        matches!(self.termination, Termination::Aborted)
    }
}

impl fmt::Display for Ending {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.result_str(), self.termination.name())
    }
}

/// Endings the board decides, in order of precedence: checkmate, then
/// stalemate, insufficient material, threefold repetition and the
/// fifty-move rule. A checkmate on the move that reaches a hundred
/// half-moves still wins (FIDE Article 9.3).
fn board_ending(pos: &Position, threefold: bool) -> Option<Ending> {
    let termination = if !pos.has_legal_moves() {
        if pos.is_check() {
            return Some(Ending {
                result: Some(GameResult::win_for(pos.turn().other())),
                termination: Termination::Checkmate,
            });
        }
        Termination::Stalemate
    } else if pos.is_insufficient_material() {
        Termination::InsufficientMaterial
    } else if threefold {
        Termination::ThreefoldRepetition
    } else if pos.halfmoves() >= 100 {
        Termination::FiftyMoves
    } else {
        return None;
    };
    Some(Ending {
        result: Some(GameResult::Draw),
        termination,
    })
}

/// Whether `color` has enough material to ever checkmate, with the
/// opponent's help if need be (FIDE Article 6.9: "by any possible series of
/// legal moves").
///
/// A pawn, rook or queen always can, and so can a knight together with any
/// other minor piece. Otherwise the opponent's own pieces must box their
/// king in without being able to capture the checking piece or block the
/// check, which a brute-force search over every placement of up to five
/// pieces settles:
///
/// - a lone knight mates only if the opponent has a pawn, knight, bishop
///   or rook (against queens alone, either a queen can take the knight or
///   the king has a free square);
/// - bishops all on squares of one colour mate only if the opponent has a
///   pawn, a knight, or a bishop on the other colour. Against rooks,
///   queens and same-coloured bishops there is no mate at all, which is
///   also why same-coloured bishops on both sides are a dead position.
///
/// The "no mate" cases hold for any number of pieces, not just five. With
/// bishops of one colour, the two squares next to the king that touch the
/// checking diagonal are of the other colour: only the mating king could
/// cover them, it cannot cover both, and a rook or queen standing on one
/// can block or take. Against queens only, the two squares next to both
/// the king and the knight must be empty and covered by the mating king,
/// which leaves the square beyond one of them free for the king or for a
/// queen to take the knight from.
pub fn can_checkmate(pos: &Position, color: Color) -> bool {
    let theirs = pos.by_color(color.other());
    let heavy = pos.by_role(Role::Pawn) | pos.by_role(Role::Rook) | pos.by_role(Role::Queen);
    if (pos.by_color(color) & heavy).any() {
        return true;
    }
    let knights = pos.pieces(color, Role::Knight);
    let bishops = pos.pieces(color, Role::Bishop);
    if knights.any() {
        let blockers = pos.by_role(Role::Pawn)
            | pos.by_role(Role::Knight)
            | pos.by_role(Role::Bishop)
            | pos.by_role(Role::Rook);
        return bishops.any() || knights.more_than_one() || (theirs & blockers).any();
    }
    if bishops.is_empty() {
        return false;
    }
    let all_bishops = pos.by_role(Role::Bishop);
    let both_colours = (all_bishops & Bitboard::LIGHT_SQUARES).any()
        && (all_bishops & !Bitboard::LIGHT_SQUARES).any();
    both_colours || (theirs & (pos.by_role(Role::Pawn) | pos.by_role(Role::Knight))).any()
}

/// Why [`Game::play`] refused a move.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum PlayError {
    /// The game has already ended.
    GameOver,
    /// The move is not legal in the current position.
    Illegal,
}

impl fmt::Display for PlayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            PlayError::GameOver => "the game is over",
            PlayError::Illegal => "illegal move",
        })
    }
}

impl std::error::Error for PlayError {}

/// A game in progress: where it started, the moves played, every position
/// on the way and, once it is over, how it ended.
///
/// Board endings are applied as moves are played. Endings by resignation,
/// agreement, abort or the clock are recorded with [`Game::finish`]. Once
/// the game has ended no more moves are accepted and the ending never
/// changes.
#[derive(Clone, Debug)]
pub struct Game {
    /// The start position, then the position after each move.
    positions: Vec<Position>,
    moves: Vec<Move>,
    ending: Option<Ending>,
}

impl Default for Game {
    fn default() -> Game {
        Game::new(Position::startpos())
    }
}

impl Game {
    /// A game from `start`. A start position that is already finished
    /// (checkmate, stalemate, dead, or a half-move counter of 100 or more)
    /// is a game that is already over.
    pub fn new(start: Position) -> Game {
        let ending = board_ending(&start, false);
        Game {
            positions: vec![start],
            moves: Vec::new(),
            ending,
        }
    }

    pub fn start(&self) -> &Position {
        &self.positions[0]
    }

    /// The current position.
    pub fn position(&self) -> &Position {
        self.positions.last().expect("a game has a start position")
    }

    /// The start position and the position after each move.
    pub fn positions(&self) -> &[Position] {
        &self.positions
    }

    pub fn moves(&self) -> &[Move] {
        &self.moves
    }

    /// Moves played so far.
    pub fn ply(&self) -> usize {
        self.moves.len()
    }

    pub fn ending(&self) -> Option<Ending> {
        self.ending
    }

    pub fn is_over(&self) -> bool {
        self.ending.is_some()
    }

    /// How many times the current position has occurred in this game, this
    /// time included.
    pub fn repetitions(&self) -> usize {
        let now = self.position();
        // Only positions since the last capture or pawn move can be the
        // same; the half-move counter says how far back that was.
        let window = (now.halfmoves() as usize).saturating_add(1);
        self.positions
            .iter()
            .rev()
            .take(window)
            .filter(|p| p.same_position(now))
            .count()
    }

    /// Plays a legal move and returns the ending it brings, if any.
    pub fn play(&mut self, m: Move) -> Result<Option<Ending>, PlayError> {
        if self.is_over() {
            return Err(PlayError::GameOver);
        }
        if !self.position().is_legal(m) {
            return Err(PlayError::Illegal);
        }
        let next = self.position().after(m);
        self.positions.push(next);
        self.moves.push(m);
        let threefold = self.repetitions() >= 3;
        self.ending = board_ending(self.position(), threefold);
        Ok(self.ending)
    }

    /// Ends the game by resignation, agreement, abort or the clock (or any
    /// other [`Ending`]). An ending already reached stays: returns `false`
    /// and changes nothing if the game was over.
    pub fn finish(&mut self, ending: Ending) -> bool {
        if self.is_over() {
            return false;
        }
        self.ending = Some(ending);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pos(fen: &str) -> Position {
        Position::from_fen(fen).unwrap()
    }

    fn game(fen: &str) -> Game {
        Game::new(pos(fen))
    }

    /// Plays UCI moves, which must all be legal and must not end the game.
    fn play_on(g: &mut Game, moves: &[&str]) {
        for uci in moves {
            let m = g.position().parse_uci(uci).unwrap();
            assert_eq!(g.play(m), Ok(None), "{uci} ended the game");
        }
    }

    /// Plays one UCI move and returns the ending it brought.
    fn play_last(g: &mut Game, uci: &str) -> Option<Ending> {
        let m = g.position().parse_uci(uci).unwrap();
        g.play(m).unwrap()
    }

    fn draw(termination: Termination) -> Ending {
        Ending {
            result: Some(GameResult::Draw),
            termination,
        }
    }

    #[test]
    fn checkmate_wins() {
        let mut g = Game::default();
        play_on(&mut g, &["f2f3", "e7e5", "g2g4"]);
        let e = play_last(&mut g, "d8h4").unwrap();
        assert_eq!(e.termination(), Termination::Checkmate);
        assert_eq!(e.result(), Some(GameResult::BlackWins));
        assert_eq!(e.winner(), Some(Color::Black));
        assert_eq!(e.result_str(), "0-1");
        assert_eq!(e.white_score(), Some(0.0));
        assert_eq!(g.ending(), Some(e));
        assert!(g.is_over());
        assert_eq!(g.ply(), 4);
    }

    #[test]
    fn stalemate_draws() {
        let mut g = game("k7/8/1K6/8/8/8/7Q/8 w - - 0 1");
        assert_eq!(
            play_last(&mut g, "h2c7"),
            Some(draw(Termination::Stalemate))
        );
    }

    #[test]
    fn stalemate_comes_before_insufficient_material() {
        // King and bishop against king, and the king cannot move.
        let p = pos("k7/2K5/1B6/8/8/8/8/8 b - - 0 1");
        assert!(p.is_insufficient_material());
        assert_eq!(Ending::of_position(&p), Some(draw(Termination::Stalemate)));
    }

    #[test]
    fn capturing_the_last_piece_draws() {
        let mut g = game("4k3/8/8/8/8/8/4r3/4K3 w - - 0 1");
        assert_eq!(
            play_last(&mut g, "e1e2"),
            Some(draw(Termination::InsufficientMaterial))
        );
    }

    #[test]
    fn insufficient_material() {
        let dead = [
            ("K v K", "8/8/4k3/8/8/4K3/8/8 w - - 0 1"),
            ("KB v K", "8/8/4k3/8/8/4KB2/8/8 w - - 0 1"),
            ("KN v K", "8/8/4k3/8/8/4KN2/8/8 w - - 0 1"),
            ("K v KN", "8/8/4kn2/8/8/4K3/8/8 w - - 0 1"),
            (
                "KB v KB, same-coloured bishops",
                "8/2b5/4k3/8/8/4K3/3B4/8 w - - 0 1",
            ),
        ];
        for (name, fen) in dead {
            assert_eq!(
                Ending::of_position(&pos(fen)),
                Some(draw(Termination::InsufficientMaterial)),
                "{name}"
            );
        }
        let alive = [
            (
                "KB v KB, opposite-coloured bishops",
                "8/3b4/4k3/8/8/4K3/3B4/8 w - - 0 1",
            ),
            ("KNN v K", "8/8/4k3/8/8/4KNN1/8/8 w - - 0 1"),
            ("KB v KN", "8/8/4kn2/8/8/4KB2/8/8 w - - 0 1"),
            ("KP v K", "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1"),
        ];
        for (name, fen) in alive {
            assert_eq!(Ending::of_position(&pos(fen)), None, "{name}");
        }
    }

    #[test]
    fn threefold_repetition_need_not_be_consecutive() {
        let mut g = Game::default();
        // The start position again, after a different detour each time.
        play_on(&mut g, &["g1f3", "g8f6", "f3g1", "f6g8"]);
        assert_eq!(g.repetitions(), 2);
        play_on(&mut g, &["b1c3", "b8c6", "c3b1"]);
        assert_eq!(
            play_last(&mut g, "c6b8"),
            Some(draw(Termination::ThreefoldRepetition))
        );
        assert_eq!(g.repetitions(), 3);
    }

    #[test]
    fn twofold_repetition_is_not_a_draw() {
        let mut g = Game::default();
        play_on(&mut g, &["g1f3", "g8f6", "f3g1", "f6g8"]);
        assert_eq!(g.repetitions(), 2);
        assert!(!g.is_over());
        // A different position the third time round does not count.
        play_on(&mut g, &["g1f3", "g8f6", "f3g1", "b8c6"]);
        assert!(!g.is_over());
    }

    #[test]
    fn different_castling_rights_are_a_different_position() {
        let mut g = game("rn2k2r/8/8/8/8/8/8/RN2K2R w KQkq - 0 1");
        play_on(&mut g, &["h1h2", "h8h7", "h2h1", "h7h8"]);
        // The pieces stand as at the start, but neither side can castle
        // short any more.
        assert_eq!(g.position().board_fen(), g.start().board_fen());
        assert_eq!(g.position().castling_fen(), "Qq");
        assert_eq!(g.repetitions(), 1);
        let knights = ["b1c3", "b8c6", "c3b1", "c6b8"];
        play_on(&mut g, &knights);
        // Third time these pieces stand so, second time with these rights.
        assert_eq!(g.position().board_fen(), g.start().board_fen());
        assert_eq!(g.repetitions(), 2);
        play_on(&mut g, &knights[..3]);
        assert_eq!(
            play_last(&mut g, knights[3]),
            Some(draw(Termination::ThreefoldRepetition))
        );
        assert_eq!(g.ply(), 12);
    }

    #[test]
    fn a_capturable_en_passant_square_makes_a_different_position() {
        let mut g = game("4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1");
        play_on(&mut g, &["e2e4"]);
        // Black may take en passant here, and only here.
        assert!(g.position().ep_square().is_some());
        // Two different king walks back to the same squares.
        let queenside = ["e8d8", "e1d1", "d8e8", "d1e1"];
        let kingside = ["e8f8", "e1f1", "f8e8", "f1e1"];
        play_on(&mut g, &queenside);
        play_on(&mut g, &kingside);
        // The same pieces have stood the same way three times, but the
        // first time Black had an en passant capture.
        assert_eq!(g.positions()[1].board_fen(), g.position().board_fen());
        assert_eq!(g.position().ep_square(), None);
        assert_eq!(g.repetitions(), 2);
        play_on(&mut g, &queenside[..3]);
        assert_eq!(
            play_last(&mut g, queenside[3]),
            Some(draw(Termination::ThreefoldRepetition))
        );
        assert_eq!(g.ply(), 13);
    }

    #[test]
    fn an_en_passant_square_nobody_can_use_does_not_count() {
        let mut g = game("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
        play_on(&mut g, &["e2e4"]);
        assert_eq!(g.position().ep_square(), None);
        let cycle = ["e8d8", "e1d1", "d8e8", "d1e1"];
        play_on(&mut g, &cycle);
        play_on(&mut g, &cycle[..3]);
        assert_eq!(
            play_last(&mut g, cycle[3]),
            Some(draw(Termination::ThreefoldRepetition))
        );
    }

    #[test]
    fn move_counters_do_not_matter_for_repetition() {
        let a = pos("4k3/8/8/8/8/8/8/R3K3 w - - 0 1");
        let b = pos("4k3/8/8/8/8/8/8/R3K3 w - - 37 90");
        assert!(a.same_position(&b));
        let c = pos("4k3/8/8/8/8/8/8/R3K3 b - - 0 1");
        assert!(!a.same_position(&c));
    }

    #[test]
    fn fifty_move_rule() {
        let mut g = game("4k3/8/8/8/8/8/8/R3K3 w - - 96 60");
        play_on(&mut g, &["a1a2", "e8d8", "a2a3"]);
        assert_eq!(
            play_last(&mut g, "d8e8"),
            Some(draw(Termination::FiftyMoves))
        );
        // A start position past the limit is already over.
        assert_eq!(
            game("4k3/8/8/8/8/8/8/R3K3 w - - 100 60").ending(),
            Some(draw(Termination::FiftyMoves))
        );
    }

    #[test]
    fn checkmate_on_the_hundredth_half_move_wins() {
        let fen = "6k1/5ppp/8/8/8/8/8/R5K1 w - - 99 80";
        let e = play_last(&mut game(fen), "a1a8").unwrap();
        assert_eq!(e.termination(), Termination::Checkmate);
        assert_eq!(e.result(), Some(GameResult::WhiteWins));
        // Any other move there draws.
        assert_eq!(
            play_last(&mut game(fen), "a1a2"),
            Some(draw(Termination::FiftyMoves))
        );
    }

    #[test]
    fn pawn_moves_and_captures_reset_the_fifty_move_count() {
        let mut g = game("4k3/8/8/8/8/8/4P3/R3K3 w - - 99 80");
        play_on(&mut g, &["e2e3", "e8d8"]);
        assert_eq!(g.position().halfmoves(), 1);
        let mut g = game("4k3/8/8/8/8/8/r7/R3K3 w - - 99 80");
        play_on(&mut g, &["a1a2", "e8d8"]);
        assert_eq!(g.position().halfmoves(), 1);
    }

    #[test]
    fn repetition_comes_before_the_fifty_move_rule() {
        // The third occurrence is also the hundredth half-move.
        let mut g = game("4k3/8/8/8/8/8/8/R3K3 w - - 92 60");
        let cycle = ["e1d1", "e8d8", "d1e1", "d8e8"];
        play_on(&mut g, &cycle);
        play_on(&mut g, &cycle[..3]);
        assert_eq!(
            play_last(&mut g, cycle[3]),
            Some(draw(Termination::ThreefoldRepetition))
        );
        assert_eq!(g.position().halfmoves(), 100);
    }

    #[test]
    fn a_finished_game_takes_no_more_moves() {
        let mut g = Game::default();
        play_on(&mut g, &["f2f3", "e7e5", "g2g4"]);
        play_last(&mut g, "d8h4").unwrap();
        let any = Move::normal(crate::Square::A1, crate::Square::A1);
        assert_eq!(g.play(any), Err(PlayError::GameOver));
        // Nor does resigning afterwards change the result.
        assert!(!g.finish(Ending::resignation(Color::Black)));
        assert_eq!(g.ending().unwrap().termination(), Termination::Checkmate);
    }

    #[test]
    fn illegal_moves_are_refused() {
        let mut g = Game::default();
        let m = Move::normal(crate::Square::E1, crate::Square::E8);
        assert_eq!(g.play(m), Err(PlayError::Illegal));
        assert_eq!(g.ply(), 0);
    }

    #[test]
    fn resignation() {
        let white = Ending::resignation(Color::White);
        assert_eq!(white.result(), Some(GameResult::BlackWins));
        assert_eq!(white.winner(), Some(Color::Black));
        assert_eq!(white.result_str(), "0-1");
        assert_eq!(white.termination(), Termination::Resignation);
        let black = Ending::resignation(Color::Black);
        assert_eq!(black.result(), Some(GameResult::WhiteWins));
        assert_eq!(black.winner(), Some(Color::White));
        assert_eq!(black.white_score(), Some(1.0));

        let mut g = Game::default();
        play_on(&mut g, &["e2e4", "e7e5"]);
        assert!(g.finish(black));
        assert_eq!(g.ending(), Some(black));
        let any = g.start().legal_moves()[0];
        assert_eq!(g.play(any), Err(PlayError::GameOver));
    }

    #[test]
    fn agreement_and_abort() {
        let agreed = Ending::agreement();
        assert_eq!(agreed.result(), Some(GameResult::Draw));
        assert_eq!(agreed.winner(), None);
        assert_eq!(agreed.white_score(), Some(0.5));
        let aborted = Ending::aborted();
        assert_eq!(aborted.result(), None);
        assert_eq!(aborted.result_str(), "*");
        assert_eq!(aborted.white_score(), None);
        assert!(aborted.is_aborted() && !agreed.is_aborted());
        assert_eq!(aborted.termination().pgn_termination(), "abandoned");
    }

    #[test]
    fn timeout_against_insufficient_material_draws() {
        // White flags; Black has only a king, so cannot win.
        let p = pos("4k3/8/8/8/8/8/8/3QK3 w - - 0 1");
        let e = Ending::timeout(&p, Color::White);
        assert_eq!(e, draw(Termination::TimeoutVsInsufficientMaterial));
        assert_eq!(e.termination().pgn_termination(), "time forfeit");
        // Black flags; White has a queen.
        let e = Ending::timeout(&p, Color::Black);
        assert_eq!(e.result(), Some(GameResult::WhiteWins));
        assert_eq!(e.termination(), Termination::Timeout);
    }

    #[test]
    fn a_knight_can_win_on_time_against_a_pawn() {
        let p = pos("4k3/4p3/8/8/8/8/8/3NK3 b - - 0 1");
        let e = Ending::timeout(&p, Color::Black);
        assert_eq!(e.result(), Some(GameResult::WhiteWins));
        assert_eq!(e.termination(), Termination::Timeout);
        let e = Ending::timeout(&p, Color::White);
        assert_eq!(e.result(), Some(GameResult::BlackWins));
        // A lone knight against a lone king cannot.
        let p = pos("4k3/8/8/8/8/8/8/3NK3 b - - 0 1");
        assert_eq!(
            Ending::timeout(&p, Color::Black),
            draw(Termination::TimeoutVsInsufficientMaterial)
        );
    }

    #[test]
    fn mating_material() {
        assert!(!can_checkmate(
            &pos("8/8/8/4k3/8/8/8/4K2N w - - 0 1"),
            Color::White
        ));
        assert!(can_checkmate(
            &pos("8/8/8/4k3/8/8/8/4K2R w - - 0 1"),
            Color::White
        ));
        assert!(can_checkmate(
            &pos("7r/8/8/4k3/8/8/8/4K2N w - - 0 1"),
            Color::White
        ));
        assert!(can_checkmate(
            &pos("7r/8/8/4k3/8/8/8/4K2N w - - 0 1"),
            Color::Black
        ));
        assert!(!can_checkmate(
            &pos("8/8/8/4k3/8/8/8/4K3 w - - 0 1"),
            Color::Black
        ));
        assert!(can_checkmate(
            &pos("8/8/8/4k3/8/8/8/3NK1N1 w - - 0 1"),
            Color::White
        ));
    }

    #[test]
    fn mating_material_follows_fide() {
        // White: king e1 and pieces on the first rank (d1 and f1 are light
        // squares, c1 dark). Black: king e8 and pieces beside it (c8 light,
        // d8 dark).
        // (material, FEN, can White mate, can Black mate)
        let cases = [
            ("K v K", "4k3/8/8/8/8/8/8/4K3 w - - 0 1", false, false),
            ("KN v K", "4k3/8/8/8/8/8/8/3NK3 w - - 0 1", false, false),
            ("KN v KP", "4k3/4p3/8/8/8/8/8/3NK3 w - - 0 1", true, true),
            ("KN v KN", "3nk3/8/8/8/8/8/8/3NK3 w - - 0 1", true, true),
            ("KN v KB", "3bk3/8/8/8/8/8/8/3NK3 w - - 0 1", true, true),
            ("KN v KR", "3rk3/8/8/8/8/8/8/3NK3 w - - 0 1", true, true),
            ("KN v KQ", "3qk3/8/8/8/8/8/8/3NK3 w - - 0 1", false, true),
            ("KN v KQQ", "2qqk3/8/8/8/8/8/8/3NK3 w - - 0 1", false, true),
            ("KNN v K", "4k3/8/8/8/8/8/8/2NNK3 w - - 0 1", true, false),
            ("KBN v K", "4k3/8/8/8/8/8/8/2NBK3 w - - 0 1", true, false),
            ("KB v K", "4k3/8/8/8/8/8/8/3BK3 w - - 0 1", false, false),
            ("KB v KP", "4k3/4p3/8/8/8/8/8/3BK3 w - - 0 1", true, true),
            ("KB v KN", "3nk3/8/8/8/8/8/8/3BK3 w - - 0 1", true, true),
            (
                "KB v KB, other colour",
                "3bk3/8/8/8/8/8/8/3BK3 w - - 0 1",
                true,
                true,
            ),
            (
                "KB v KB, same colour",
                "2b1k3/8/8/8/8/8/8/3BK3 w - - 0 1",
                false,
                false,
            ),
            ("KB v KR", "3rk3/8/8/8/8/8/8/3BK3 w - - 0 1", false, true),
            ("KB v KQ", "3qk3/8/8/8/8/8/8/3BK3 w - - 0 1", false, true),
            (
                "KBB, one colour, v K",
                "4k3/8/8/8/8/8/8/3BKB2 w - - 0 1",
                false,
                false,
            ),
            (
                "KBB, both colours, v K",
                "4k3/8/8/8/8/8/8/2BBK3 w - - 0 1",
                true,
                false,
            ),
            (
                "KBB v KB, one colour",
                "2b1k3/8/8/8/8/8/8/3BKB2 w - - 0 1",
                false,
                false,
            ),
            (
                "KBB, one colour, v KR",
                "3rk3/8/8/8/8/8/8/3BKB2 w - - 0 1",
                false,
                true,
            ),
        ];
        for (name, fen, white, black) in cases {
            let p = pos(fen);
            assert_eq!(can_checkmate(&p, Color::White), white, "{name}: White");
            assert_eq!(can_checkmate(&p, Color::Black), black, "{name}: Black");
            // A position is dead exactly when neither side can mate.
            assert_eq!(p.is_insufficient_material(), !white && !black, "{name}");
        }
    }

    #[test]
    fn timeout_when_only_bishops_of_one_colour_are_left() {
        // Two light-squared bishops cannot mate a lone king: Black's flag
        // falling is a draw, not a White win.
        let p = pos("4k3/8/8/8/8/8/8/3BKB2 b - - 0 1");
        assert_eq!(
            Ending::timeout(&p, Color::Black),
            draw(Termination::TimeoutVsInsufficientMaterial)
        );
        // Nor can a bishop mate against a rook or a same-coloured bishop.
        for fen in [
            "3rk3/8/8/8/8/8/8/3BK3 b - - 0 1",
            "2b1k3/8/8/8/8/8/8/3BK3 b - - 0 1",
        ] {
            assert_eq!(
                Ending::timeout(&pos(fen), Color::Black),
                draw(Termination::TimeoutVsInsufficientMaterial),
                "{fen}"
            );
        }
        // Against a queen a knight cannot mate; the queen can.
        let p = pos("3qk3/8/8/8/8/8/8/3NK3 w - - 0 1");
        assert_eq!(
            Ending::timeout(&p, Color::Black),
            draw(Termination::TimeoutVsInsufficientMaterial)
        );
        assert_eq!(
            Ending::timeout(&p, Color::White).result(),
            Some(GameResult::BlackWins)
        );
        // Bishops on both colours can.
        let p = pos("4k3/8/8/8/8/8/8/2BBK3 b - - 0 1");
        assert_eq!(
            Ending::timeout(&p, Color::Black).result(),
            Some(GameResult::WhiteWins)
        );
        // A bishop against a pawn can (the pawn can block its own king).
        let p = pos("4k3/4p3/8/8/8/8/8/3BK3 b - - 0 1");
        assert_eq!(
            Ending::timeout(&p, Color::Black).termination(),
            Termination::Timeout
        );
    }

    #[test]
    fn an_en_passant_capture_that_is_not_legal_does_not_count() {
        // After d7-d5 the pawn on e5 could take en passant, but that would
        // open the fifth rank to the rook on h5: the positions with and
        // without the en passant square are the same.
        let mut g = game("3k4/3p4/8/K3P2r/8/8/8/8 b - - 0 1");
        play_on(&mut g, &["d7d5"]);
        assert_eq!(g.position().ep_square(), None);
        let cycle = ["a5a6", "d8e8", "a6a5", "e8d8"];
        play_on(&mut g, &cycle);
        play_on(&mut g, &cycle[..3]);
        assert_eq!(
            play_last(&mut g, cycle[3]),
            Some(draw(Termination::ThreefoldRepetition))
        );
    }

    #[test]
    fn codes_round_trip() {
        for t in Termination::ALL {
            assert_eq!(Termination::from_code(t.code()), Some(t), "{t:?}");
            assert_eq!(Termination::from_code(t.name()), Some(t), "{t:?}");
            assert_eq!(t.to_string(), t.code());
        }
        let codes: std::collections::HashSet<_> =
            Termination::ALL.iter().map(|t| t.code()).collect();
        assert_eq!(codes.len(), Termination::ALL.len());
        // What the online server stored before.
        for (old, t) in [
            ("insufficient material", Termination::InsufficientMaterial),
            ("threefold repetition", Termination::ThreefoldRepetition),
            ("fifty-move rule", Termination::FiftyMoves),
            (
                "timeout vs insufficient material",
                Termination::TimeoutVsInsufficientMaterial,
            ),
            ("repetition", Termination::ThreefoldRepetition),
        ] {
            assert_eq!(Termination::from_code(old), Some(t), "{old}");
        }
        assert_eq!(Termination::from_code("resigned"), None);
        assert_eq!(Termination::from_code(""), None);
        for r in GameResult::ALL {
            assert_eq!(GameResult::parse(r.as_str()), Some(r));
        }
        assert_eq!(GameResult::parse("*"), None);
    }

    #[test]
    fn board_endings_and_the_rest() {
        let board = [
            Termination::Checkmate,
            Termination::Stalemate,
            Termination::InsufficientMaterial,
            Termination::ThreefoldRepetition,
            Termination::FiftyMoves,
        ];
        for t in Termination::ALL {
            assert_eq!(t.is_board(), board.contains(&t), "{t:?}");
        }
    }
}
