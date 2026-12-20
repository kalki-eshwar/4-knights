//! One live game: the board, moves, clocks and how it ended. The server
//! checks every move, so clients cannot play illegal moves or move twice.
//!
//! How games end is decided by `sq_rules::ending`, shared with every other
//! interface: the board endings by [`Game`], the rest by [`Ending`]'s
//! constructors.

use std::time::{Duration, Instant};

use sq_rules::{Color, Ending, Game, PlayError, Position};

use crate::clock::Clock;
use crate::glicko::Rating;
use crate::hub::{Account, AccountId};
use crate::protocol::{ChatLine, GameState, LiveGameInfo, PlayerInfo, RatingChange, TimeControl};
use crate::store::unix_now;

#[derive(Debug, Clone)]
pub struct Player {
    pub account: Account,
    /// Rating in this game's category when the game started; guests have
    /// none.
    pub rating: Option<Rating>,
}

impl Player {
    pub fn info(&self) -> PlayerInfo {
        PlayerInfo {
            name: self.account.name.clone(),
            rating: self.rating.map(|r| r.shown()),
            provisional: self.rating.is_some_and(|r| r.provisional()),
            guest: self.account.is_guest(),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum MoveError {
    Over,
    NotYourTurn,
    Stale,
    Illegal,
}

impl MoveError {
    pub fn message(&self) -> &'static str {
        match self {
            MoveError::Over => "That game is over.",
            MoveError::NotYourTurn => "It is not your turn.",
            MoveError::Stale => "That move was for an earlier position.",
            MoveError::Illegal => "That move is not legal.",
        }
    }
}

pub struct LiveGame {
    pub id: String,
    /// White, then Black.
    pub players: [Player; 2],
    pub time: TimeControl,
    pub rated: bool,
    /// Positions, moves and how the game ended.
    board: Game,
    pub moves: Vec<String>,
    pub sans: Vec<String>,
    /// Position after each move, as FEN.
    pub fens: Vec<String>,
    pub clock: Clock,
    /// When the game began.
    pub started: Instant,
    /// When the side to move's turn began.
    pub turn_started: Instant,
    pub draw_offer: Option<Color>,
    pub chat: Vec<ChatLine>,
    pub ended_at: Option<Instant>,
    /// Whether each player has been told the result.
    pub end_seen: [bool; 2],
    pub ratings: Option<RatingChange>,
    date: String,
}

/// Most chat lines kept per game.
const CHAT_LINES: usize = 200;

impl LiveGame {
    pub fn new(
        id: String,
        white: Player,
        black: Player,
        time: TimeControl,
        rated: bool,
        now: Instant,
    ) -> LiveGame {
        LiveGame {
            id,
            players: [white, black],
            time,
            rated,
            board: Game::new(Position::startpos()),
            moves: Vec::new(),
            sans: Vec::new(),
            fens: Vec::new(),
            clock: Clock::new(time),
            started: now,
            turn_started: now,
            draw_offer: None,
            chat: Vec::new(),
            ended_at: None,
            end_seen: [false; 2],
            ratings: None,
            date: pgn_date(unix_now()),
        }
    }

    pub fn ply(&self) -> u32 {
        self.moves.len() as u32
    }

    /// The current position.
    pub fn pos(&self) -> &Position {
        self.board.position()
    }

    pub fn ending(&self) -> Option<Ending> {
        self.board.ending()
    }

    pub fn is_over(&self) -> bool {
        self.board.is_over()
    }

    pub fn player(&self, color: Color) -> &Player {
        &self.players[color.index()]
    }

    pub fn side_of(&self, account: &AccountId) -> Option<Color> {
        Color::ALL
            .into_iter()
            .find(|&c| &self.players[c.index()].account.id == account)
    }

    /// Until both sides have moved, clocks do not run; instead each side
    /// has `limit` to make their first move or the game is aborted.
    pub fn first_move_deadline(&self, limit: Duration) -> Option<Instant> {
        (!self.is_over() && self.ply() < 2).then(|| self.turn_started + limit)
    }

    /// Ends the game if the side to move has run out of time.
    pub fn check_flag(&mut self, now: Instant) -> bool {
        let side = self.pos().turn();
        if self.is_over() || !self.clock.is_flagged(side, now) {
            return false;
        }
        let ending = Ending::timeout(self.pos(), side);
        self.finish(ending, now)
    }

    /// Applies the clock rules as of `now`: aborts the game if a first move
    /// is overdue, and ends it if the side to move has run out of time.
    /// Returns whether the game ended. Call it before acting on anything a
    /// player sends, so a flag that has fallen is never overtaken by a
    /// later message.
    pub fn check_time(&mut self, now: Instant, first_move_limit: Duration) -> bool {
        match self.first_move_deadline(first_move_limit) {
            Some(deadline) if now >= deadline => self.finish(Ending::aborted(), now),
            Some(_) => false,
            None => self.check_flag(now),
        }
    }

    /// When [`check_time`](LiveGame::check_time) could next end the game.
    pub fn next_deadline(&self, first_move_limit: Duration) -> Option<Instant> {
        if self.is_over() {
            return None;
        }
        self.first_move_deadline(first_move_limit)
            .or_else(|| self.clock.deadline())
    }

    /// Plays `side`'s move. Apply the clocks first with
    /// [`check_time`](LiveGame::check_time).
    pub fn play(
        &mut self,
        side: Color,
        uci: &str,
        ply: u32,
        now: Instant,
    ) -> Result<(), MoveError> {
        if self.is_over() {
            return Err(MoveError::Over);
        }
        if self.pos().turn() != side {
            return Err(MoveError::NotYourTurn);
        }
        if ply != self.ply() {
            return Err(MoveError::Stale);
        }
        let before = self.pos();
        let m = before.parse_uci(uci).map_err(|_| MoveError::Illegal)?;
        let san = before.san(m);
        let uci = before.uci(m);
        // The only endings a move can bring are the board's.
        let ending = self.board.play(m).map_err(|e| match e {
            PlayError::GameOver => MoveError::Over,
            PlayError::Illegal => MoveError::Illegal,
        })?;
        self.moves.push(uci);
        self.sans.push(san);
        self.fens.push(self.pos().to_fen());
        self.clock.switch(side, now, self.ply() >= 2);
        self.turn_started = now;
        // Moving declines the opponent's draw offer.
        if self.draw_offer == Some(side.other()) {
            self.draw_offer = None;
        }
        if ending.is_some() {
            self.stop(now);
        }
        Ok(())
    }

    /// Ends the game (by resignation, agreement, abort or the clock).
    /// Returns `false`, changing nothing, if it had already ended.
    pub fn finish(&mut self, ending: Ending, now: Instant) -> bool {
        if !self.board.finish(ending) {
            return false;
        }
        self.stop(now);
        true
    }

    /// Stops the clocks and clears what only a game in progress has.
    fn stop(&mut self, now: Instant) {
        self.clock.stop(now);
        self.ended_at = Some(now);
        self.draw_offer = None;
    }

    pub fn add_chat(&mut self, line: ChatLine) {
        if self.chat.len() == CHAT_LINES {
            self.chat.remove(0);
        }
        self.chat.push(line);
    }

    pub fn info(&self) -> LiveGameInfo {
        LiveGameInfo {
            id: self.id.clone(),
            white: self.players[0].info(),
            black: self.players[1].info(),
            time: self.time,
            rated: self.rated,
            ply: self.ply(),
        }
    }

    pub fn state(&self, now: Instant, you: Option<Color>, first_move_limit: Duration) -> GameState {
        GameState {
            id: self.id.clone(),
            white: self.players[0].info(),
            black: self.players[1].info(),
            time: self.time,
            category: self.time.category(),
            rated: self.rated,
            initial_fen: self.board.start().to_fen(),
            moves: self.moves.clone(),
            sans: self.sans.clone(),
            fens: self.fens.clone(),
            fen: self.pos().to_fen(),
            clock: self.clock.state(now),
            first_move_ms: self
                .first_move_deadline(first_move_limit)
                .map(|d| d.saturating_duration_since(now).as_millis() as u64),
            status: if self.is_over() { "ended" } else { "started" }.into(),
            result: self.ending().map(|e| e.result_str().into()),
            reason: self.ending().map(|e| e.termination().code().into()),
            draw_offer: self.draw_offer.map(Into::into),
            you: you.map(Into::into),
            // Chat is private to the players.
            chat: if you.is_some() {
                self.chat.clone()
            } else {
                Vec::new()
            },
            ratings: self.ratings,
        }
    }

    /// The game in PGN export format.
    pub fn pgn(&self, site: &str) -> String {
        let result = self.ending().map_or("*", Ending::result_str);
        let category = self.time.category().as_str();
        let mut out = String::new();
        let mut header = |name: &str, value: &str| {
            // One line per tag, whatever the server's name holds.
            let value = value
                .replace(char::is_control, " ")
                .replace('\\', "\\\\")
                .replace('"', "\\\"");
            out.push_str(&format!("[{name} \"{value}\"]\n"));
        };
        let kind = if self.rated { "Rated" } else { "Casual" };
        header("Event", &format!("{kind} {category} game"));
        header("Site", site);
        header("Date", &self.date);
        header("Round", "-");
        header("White", &self.players[0].account.name);
        header("Black", &self.players[1].account.name);
        header("Result", result);
        for (tag, player) in [
            ("WhiteElo", &self.players[0]),
            ("BlackElo", &self.players[1]),
        ] {
            if let Some(r) = player.rating {
                header(tag, &r.shown().to_string());
            }
        }
        header(
            "TimeControl",
            &format!("{}+{}", self.time.initial, self.time.increment),
        );
        if let Some(ending) = self.ending() {
            header("Termination", ending.termination().pgn_termination());
        }
        out.push('\n');

        let mut tokens: Vec<String> = Vec::with_capacity(self.sans.len() * 3 / 2 + 1);
        for (i, san) in self.sans.iter().enumerate() {
            if i % 2 == 0 {
                tokens.push(format!("{}.", i / 2 + 1));
            }
            tokens.push(san.clone());
        }
        tokens.push(result.to_owned());
        let mut line_len = 0;
        for token in tokens {
            if line_len > 0 && line_len + 1 + token.len() > 79 {
                out.push('\n');
                line_len = 0;
            } else if line_len > 0 {
                out.push(' ');
                line_len += 1;
            }
            line_len += token.len();
            out.push_str(&token);
        }
        out.push('\n');
        out
    }
}

/// `YYYY.MM.DD` for a Unix time, in UTC.
fn pgn_date(unix: i64) -> String {
    // Howard Hinnant's days-to-civil algorithm.
    let z = unix.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}.{month:02}.{day:02}")
}

#[cfg(test)]
mod tests {
    use sq_rules::{GameResult, Termination};

    use super::*;

    fn player(name: &str, guest: u64) -> Player {
        Player {
            account: Account {
                id: AccountId::Guest(guest),
                name: name.into(),
            },
            rating: None,
        }
    }

    fn game() -> LiveGame {
        LiveGame::new(
            "g1".into(),
            player("A", 1),
            player("B", 2),
            TimeControl {
                initial: 60,
                increment: 0,
            },
            false,
            Instant::now(),
        )
    }

    /// Plays UCI moves for whoever is to move.
    fn play_all(g: &mut LiveGame, moves: &[&str], now: Instant) {
        for uci in moves {
            let side = g.pos().turn();
            g.play(side, uci, g.ply(), now).unwrap();
        }
    }

    #[test]
    fn dates() {
        assert_eq!(pgn_date(0), "1970.01.01");
        assert_eq!(pgn_date(1_795_219_200), "2026.11.21");
        assert_eq!(pgn_date(951_782_400), "2000.02.29");
    }

    #[test]
    fn checkmate_and_pgn() {
        let mut g = game();
        let now = Instant::now();
        play_all(&mut g, &["f2f3", "e7e5", "g2g4", "d8h4"], now);
        let ending = g.ending().unwrap();
        assert_eq!(ending.result(), Some(GameResult::BlackWins));
        assert_eq!(ending.termination(), Termination::Checkmate);
        let pgn = g.pgn(crate::PRODUCT_NAME);
        assert!(pgn.contains("[Site \"4Knights\"]"), "{pgn}");
        assert!(pgn.contains("[Result \"0-1\"]"), "{pgn}");
        assert!(pgn.contains("[Termination \"normal\"]"), "{pgn}");
        assert!(pgn.ends_with("1. f3 e5 2. g4 Qh4# 0-1\n"), "{pgn}");
        assert_eq!(g.play(Color::White, "a2a3", 4, now), Err(MoveError::Over));
        let state = g.state(now, Some(Color::White), Duration::from_secs(30));
        assert_eq!(state.status, "ended");
        assert_eq!(state.result.as_deref(), Some("0-1"));
        assert_eq!(state.reason.as_deref(), Some("checkmate"));
    }

    #[test]
    fn pgn_tags_stay_on_one_line() {
        let g = game();
        let pgn = g.pgn("A \"site\"\nwith a break");
        assert!(
            pgn.contains("[Site \"A \\\"site\\\" with a break\"]\n"),
            "{pgn}"
        );
        // Every line before the blank one is a whole tag.
        let head = pgn.split("\n\n").next().unwrap();
        assert!(
            head.lines().all(|l| l.starts_with('[') && l.ends_with(']')),
            "{pgn}"
        );
    }

    #[test]
    fn rejects_bad_moves() {
        let mut g = game();
        let now = Instant::now();
        assert_eq!(
            g.play(Color::Black, "e7e5", 0, now),
            Err(MoveError::NotYourTurn)
        );
        assert_eq!(
            g.play(Color::White, "e2e5", 0, now),
            Err(MoveError::Illegal)
        );
        assert_eq!(g.play(Color::White, "zz", 0, now), Err(MoveError::Illegal));
        assert_eq!(g.play(Color::White, "e2e4", 3, now), Err(MoveError::Stale));
        assert!(g.play(Color::White, "e2e4", 0, now).is_ok());
    }

    #[test]
    fn threefold_repetition() {
        let mut g = game();
        let now = Instant::now();
        let dance = ["g1f3", "g8f6", "f3g1", "f6g8"];
        play_all(&mut g, &dance, now);
        play_all(&mut g, &dance[..3], now);
        assert!(!g.is_over());
        play_all(&mut g, &dance[3..], now);
        let ending = g.ending().unwrap();
        assert_eq!(ending.result(), Some(GameResult::Draw));
        assert_eq!(ending.termination(), Termination::ThreefoldRepetition);
        let state = g.state(now, None, Duration::from_secs(30));
        assert_eq!(state.reason.as_deref(), Some("threefold_repetition"));
    }

    #[test]
    fn ordinary_moves_bring_no_ending() {
        let mut g = game();
        let now = Instant::now();
        // A quiet game with captures, checks and castling.
        play_all(
            &mut g,
            &[
                "e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5c6", "d7c6", "e1g1", "f7f6",
                "d2d4", "e5d4", "f3d4", "c6c5", "d4e2", "d8d1", "f1d1",
            ],
            now,
        );
        assert_eq!(g.ending(), None);
        assert!(g.draw_offer.is_none() && g.ended_at.is_none());
    }

    #[test]
    fn an_ending_is_never_replaced() {
        let mut g = game();
        let now = Instant::now();
        play_all(&mut g, &["e2e4", "e7e5"], now);
        assert!(g.finish(Ending::resignation(Color::Black), now));
        assert!(!g.finish(Ending::resignation(Color::White), now));
        assert!(!g.finish(Ending::agreement(), now));
        assert!(!g.check_time(now + Duration::from_secs(3600), Duration::from_secs(30)));
        let ending = g.ending().unwrap();
        assert_eq!(ending.result(), Some(GameResult::WhiteWins));
        assert_eq!(ending.termination(), Termination::Resignation);
        assert_eq!(g.play(Color::White, "g1f3", 2, now), Err(MoveError::Over));
    }

    #[test]
    fn the_clock_ends_games() {
        let limit = Duration::from_secs(30);
        // Nobody moves: aborted once the first-move time is up.
        let mut g = game();
        let t0 = g.turn_started;
        assert!(!g.check_time(t0 + Duration::from_secs(29), limit));
        assert!(g.check_time(t0 + limit, limit));
        assert!(g.ending().unwrap().is_aborted());
        assert_eq!(
            g.pgn("x").lines().find(|l| l.starts_with("[Result")),
            Some("[Result \"*\"]")
        );

        // White's minute runs out after both sides have moved.
        let mut g = game();
        let t0 = g.turn_started;
        play_all(&mut g, &["e2e4", "e7e5"], t0);
        assert_eq!(g.next_deadline(limit), Some(t0 + Duration::from_secs(60)));
        assert!(!g.check_time(t0 + Duration::from_secs(59), limit));
        assert!(g.check_time(t0 + Duration::from_secs(60), limit));
        let ending = g.ending().unwrap();
        assert_eq!(ending.result(), Some(GameResult::BlackWins));
        assert_eq!(ending.termination(), Termination::Timeout);
        assert_eq!(g.next_deadline(limit), None);
        assert!(g.pgn("x").contains("[Termination \"time forfeit\"]"));
    }
}
