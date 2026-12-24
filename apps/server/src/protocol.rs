//! The messages clients and the server exchange over the WebSocket.
//!
//! Every message is a JSON object with a `t` field naming its type, for
//! example `{"t":"seek","time":{"initial":180,"increment":2},"rated":true}`.
//! Times are in seconds in time controls and in milliseconds on clocks.

use serde::{Deserialize, Serialize};
use sq_rules::Color;

/// Protocol version, sent in `welcome`. Bump it on incompatible changes.
pub const PROTOCOL_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimeControl {
    /// Starting time for each side, in seconds.
    pub initial: u32,
    /// Seconds added after each move.
    pub increment: u32,
}

impl TimeControl {
    pub const MAX_INITIAL: u32 = 3 * 60 * 60;
    pub const MAX_INCREMENT: u32 = 180;

    pub fn validate(self) -> Result<(), String> {
        if self.initial > Self::MAX_INITIAL || self.increment > Self::MAX_INCREMENT {
            return Err("That time control is too long.".into());
        }
        if self.initial == 0 && self.increment == 0 {
            return Err("A game needs some time on the clock.".into());
        }
        Ok(())
    }

    /// Expected length of a 40-move game for one side, in seconds.
    pub fn estimate(self) -> u32 {
        self.initial + 40 * self.increment
    }

    pub fn category(self) -> Category {
        match self.estimate() {
            0..180 => Category::Bullet,
            180..480 => Category::Blitz,
            480..1500 => Category::Rapid,
            _ => Category::Classical,
        }
    }
}

/// Speed category; each has its own rating.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Bullet,
    Blitz,
    Rapid,
    Classical,
}

impl Category {
    pub const ALL: [Category; 4] = [
        Category::Bullet,
        Category::Blitz,
        Category::Rapid,
        Category::Classical,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Category::Bullet => "bullet",
            Category::Blitz => "blitz",
            Category::Rapid => "rapid",
            Category::Classical => "classical",
        }
    }

    pub fn parse(s: &str) -> Option<Category> {
        Category::ALL.into_iter().find(|c| c.as_str() == s)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    White,
    Black,
}

impl From<Color> for Side {
    fn from(c: Color) -> Side {
        match c {
            Color::White => Side::White,
            Color::Black => Side::Black,
        }
    }
}

impl From<Side> for Color {
    fn from(s: Side) -> Color {
        match s {
            Side::White => Color::White,
            Side::Black => Color::Black,
        }
    }
}

/// The colour a player asks for in a seek or challenge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColorChoice {
    White,
    Black,
    #[default]
    Random,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ClientMsg {
    Register {
        name: String,
        password: String,
    },
    Login {
        name: String,
        password: String,
    },
    Guest,
    /// Signs back in with the token from an earlier `session`.
    Resume {
        token: String,
    },
    Logout,
    Seek {
        time: TimeControl,
        #[serde(default)]
        rated: bool,
        #[serde(default)]
        color: ColorChoice,
    },
    CancelSeek {
        id: u64,
    },
    AcceptSeek {
        id: u64,
    },
    Challenge {
        to: String,
        time: TimeControl,
        #[serde(default)]
        rated: bool,
        #[serde(default)]
        color: ColorChoice,
    },
    AcceptChallenge {
        id: u64,
    },
    DeclineChallenge {
        id: u64,
    },
    CancelChallenge {
        id: u64,
    },
    Watch {
        game: String,
    },
    Unwatch {
        game: String,
    },
    /// `ply` is the number of moves already played, so a move sent twice or
    /// against an old position is rejected instead of being played twice.
    Move {
        game: String,
        uci: String,
        ply: u32,
    },
    /// Resigns for the sender. Before both sides have moved this aborts
    /// the game instead.
    Resign {
        game: String,
    },
    Abort {
        game: String,
    },
    /// Offers a draw, or accepts the opponent's offer. Only once both
    /// sides have moved; before that, abort.
    OfferDraw {
        game: String,
    },
    DeclineDraw {
        game: String,
    },
    /// Offers a rematch with colours swapped, or accepts the opponent's.
    Rematch {
        game: String,
    },
    Chat {
        game: String,
        text: String,
    },
    Pgn {
        game: String,
    },
    Profile {
        name: String,
    },
    Ping,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ServerMsg {
    Welcome {
        server: String,
        protocol: u32,
    },
    Session {
        user: UserInfo,
        token: String,
    },
    LoggedOut,
    Lobby {
        seeks: Vec<SeekInfo>,
        games: Vec<LiveGameInfo>,
        online: usize,
    },
    /// What changed in the lobby, for a connection made to
    /// `/ws?lobby=changes`. It is sent the lobby whole first, and again
    /// whenever it has missed changes.
    LobbyChanges(LobbyChanges),
    Challenge {
        challenge: ChallengeInfo,
    },
    ChallengeGone {
        id: u64,
        reason: String,
    },
    /// The whole game: sent when it starts, when watching starts and on
    /// reconnecting.
    Game {
        game: Box<GameState>,
    },
    Moved {
        game: String,
        uci: String,
        san: String,
        /// Moves played so far, this one included.
        ply: u32,
        fen: String,
        clock: ClockState,
        /// A move declines the opponent's draw offer, so this may clear one.
        draw_offer: Option<Side>,
    },
    DrawOffer {
        game: String,
        by: Side,
    },
    DrawDeclined {
        game: String,
    },
    Ended {
        game: String,
        /// "1-0", "0-1", "1/2-1/2", or "*" when aborted.
        result: String,
        /// How it ended: a code from `sq_rules::Termination::code`, such
        /// as "checkmate", "resignation" or "threefold_repetition".
        reason: String,
        clock: ClockState,
        ratings: Option<RatingChange>,
    },
    Chat {
        game: String,
        line: ChatLine,
    },
    Pgn {
        game: String,
        pgn: String,
    },
    Profile {
        profile: Profile,
    },
    /// The server will restart in so many seconds (0: any moment now), or,
    /// without a number, not after all.
    Restart {
        in_seconds: Option<i64>,
    },
    Pong,
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct UserInfo {
    pub name: String,
    pub guest: bool,
    pub ratings: Vec<RatingInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RatingInfo {
    pub category: Category,
    pub rating: i32,
    /// Few games yet, so the rating may still move a lot.
    pub provisional: bool,
    pub games: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct SeekInfo {
    pub id: u64,
    pub by: String,
    pub rating: Option<i32>,
    pub time: TimeControl,
    pub category: Category,
    pub rated: bool,
    pub color: ColorChoice,
}

/// To bring a lobby up to date: take out what is gone, then put in what is
/// new, by number. A seek may be named as gone that was never listed.
#[derive(Debug, Clone, Serialize)]
pub struct LobbyChanges {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub seeks: Vec<SeekInfo>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub seeks_gone: Vec<u64>,
    /// Still open, but not among the newest any more: only for whoever
    /// made them to keep.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub seeks_unlisted: Vec<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub games: Vec<LiveGameInfo>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub games_gone: Vec<String>,
    pub online: usize,
}

impl LobbyChanges {
    pub fn only_online(&self) -> bool {
        self.seeks.is_empty()
            && self.seeks_gone.is_empty()
            && self.seeks_unlisted.is_empty()
            && self.games.is_empty()
            && self.games_gone.is_empty()
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveGameInfo {
    pub id: String,
    pub white: PlayerInfo,
    pub black: PlayerInfo,
    pub time: TimeControl,
    pub rated: bool,
    pub ply: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChallengeInfo {
    pub id: u64,
    pub from: String,
    pub to: String,
    pub time: TimeControl,
    pub category: Category,
    pub rated: bool,
    /// The colour the challenger asked for.
    pub color: ColorChoice,
    pub rematch_of: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlayerInfo {
    pub name: String,
    pub rating: Option<i32>,
    pub provisional: bool,
    pub guest: bool,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct ClockState {
    pub white: u64,
    pub black: u64,
    /// Whose clock is running, if any. Clocks start once both sides have
    /// made their first move.
    pub running: Option<Side>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatLine {
    pub from: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GameState {
    pub id: String,
    pub white: PlayerInfo,
    pub black: PlayerInfo,
    pub time: TimeControl,
    pub category: Category,
    pub rated: bool,
    pub initial_fen: String,
    /// Moves in UCI notation.
    pub moves: Vec<String>,
    pub sans: Vec<String>,
    /// Position after each move.
    pub fens: Vec<String>,
    pub fen: String,
    pub clock: ClockState,
    /// Milliseconds left to make the first move before the game is aborted,
    /// while that rule applies.
    pub first_move_ms: Option<u64>,
    /// `"started"` or `"ended"`.
    pub status: String,
    /// As in `ended`.
    pub result: Option<String>,
    /// As in `ended`.
    pub reason: Option<String>,
    pub draw_offer: Option<Side>,
    /// The side of the player receiving this, if they are playing.
    pub you: Option<Side>,
    /// Chat is sent to the players only.
    pub chat: Vec<ChatLine>,
    pub ratings: Option<RatingChange>,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct RatingChange {
    pub white: i32,
    pub black: i32,
    pub white_diff: i32,
    pub black_diff: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct Profile {
    pub name: String,
    pub online: bool,
    pub ratings: Vec<RatingInfo>,
    pub games: Vec<GameSummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GameSummary {
    pub id: String,
    pub white: String,
    pub black: String,
    pub result: String,
    /// As in `ended` (older games are read as today's codes).
    pub reason: String,
    pub time: TimeControl,
    pub rated: bool,
    /// Seconds since the Unix epoch.
    pub ended: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn categories_follow_expected_length() {
        let tc = |initial, increment| TimeControl { initial, increment };
        assert_eq!(tc(60, 0).category(), Category::Bullet);
        assert_eq!(tc(120, 1).category(), Category::Bullet);
        assert_eq!(tc(180, 0).category(), Category::Blitz);
        assert_eq!(tc(180, 2).category(), Category::Blitz);
        assert_eq!(tc(600, 0).category(), Category::Rapid);
        assert_eq!(tc(900, 10).category(), Category::Rapid);
        assert_eq!(tc(1800, 0).category(), Category::Classical);
        assert!(tc(0, 0).validate().is_err());
        assert!(tc(0, 1).validate().is_ok());
    }

    #[test]
    fn messages_use_tagged_json() {
        let msg: ClientMsg = serde_json::from_str(
            r#"{"t":"seek","time":{"initial":180,"increment":2},"rated":true}"#,
        )
        .unwrap();
        assert!(matches!(
            msg,
            ClientMsg::Seek {
                rated: true,
                color: ColorChoice::Random,
                ..
            }
        ));
        let out = serde_json::to_string(&ServerMsg::Pong).unwrap();
        assert_eq!(out, r#"{"t":"pong"}"#);
    }
}
