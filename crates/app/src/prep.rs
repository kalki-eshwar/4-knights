//! Preparing for an opponent: finding the player, their repertoire as a
//! tree, their weak spots, and how one's own lines meet their games.

use serde::{Deserialize, Serialize};
use sq_db::{Database, PlayerGamesOf, PlayerLine, Record};
use sq_rules::{Color, Position};

use crate::library::NameJson;
use crate::types::HeaderJson;
use crate::{App, fen_position, uci_move};

/// How many players a search gives.
const PLAYERS: usize = 12;
/// How many games of a position come with their players and dates.
const SHOWN_GAMES: usize = 25;
/// The most lines of a repertoire looked at in one go.
const MAX_LINES: usize = 500;

#[derive(Deserialize)]
pub struct FindPlayersArgs {
    pub path: String,
    pub text: String,
}

#[derive(Deserialize)]
pub struct PlayerArgs {
    pub path: String,
    /// Every spelling of the player's name.
    pub names: Vec<String>,
    /// The side the player has: "w" or "b".
    pub side: String,
    pub year_from: Option<u16>,
    /// For `player_tree`: the position.
    pub fen: Option<String>,
    /// For `player_report`: lines from the start, in UCI.
    #[serde(default)]
    pub lines: Vec<Vec<String>>,
}

#[derive(Serialize)]
pub struct RecordJson {
    pub games: u32,
    pub wins: u32,
    pub draws: u32,
    pub losses: u32,
    /// The player's points in a hundred, or null without results.
    pub score: Option<f64>,
    pub last_year: u16,
    /// Points in a hundred above what is usual for the player.
    pub versus_usual: f64,
}

impl From<Record> for RecordJson {
    fn from(r: Record) -> RecordJson {
        let decided = f64::from(r.wins + r.draws + r.losses);
        RecordJson {
            games: r.games,
            wins: r.wins,
            draws: r.draws,
            losses: r.losses,
            score: (decided > 0.0)
                .then(|| 100.0 * (f64::from(r.wins) + f64::from(r.draws) / 2.0) / decided),
            last_year: r.last_year,
            versus_usual: 100.0 * r.versus_usual,
        }
    }
}

#[derive(Serialize)]
pub struct PlayerMoveJson {
    pub uci: String,
    pub san: String,
    pub record: RecordJson,
}

#[derive(Serialize)]
pub struct PlayerTreeJson {
    pub record: RecordJson,
    pub moves: Vec<PlayerMoveJson>,
    /// The latest games that reached the position.
    pub games: Vec<HeaderJson>,
}

#[derive(Serialize)]
pub struct PlayerLineJson {
    pub moves: Vec<String>,
    pub sans: Vec<String>,
    pub record: RecordJson,
}

#[derive(Serialize)]
pub struct LeavesJson {
    /// Half-moves of the line before the player leaves it.
    pub after: usize,
    pub san: String,
    pub games: u32,
    pub of: u32,
}

#[derive(Serialize)]
pub struct MeetingJson {
    pub known: usize,
    pub games: u32,
    pub likely: f64,
    pub record: RecordJson,
    pub leaves: Option<LeavesJson>,
}

#[derive(Serialize)]
pub struct PlayerReportJson {
    pub record: RecordJson,
    pub weak: Vec<PlayerLineJson>,
    pub strong: Vec<PlayerLineJson>,
    /// One for each line sent.
    pub meetings: Vec<MeetingJson>,
}

fn games_of(a: &PlayerArgs) -> Result<PlayerGamesOf, String> {
    Ok(PlayerGamesOf {
        names: a.names.clone(),
        side: match a.side.as_str() {
            "w" => Color::White,
            "b" => Color::Black,
            _ => return Err("The side must be \"w\" or \"b\".".into()),
        },
        year_from: a.year_from,
    })
}

fn line_json(l: PlayerLine) -> PlayerLineJson {
    let mut pos = Position::startpos();
    PlayerLineJson {
        moves: l
            .moves
            .iter()
            .map(|&m| {
                let uci = pos.uci(m);
                pos.play(m);
                uci
            })
            .collect(),
        sans: l.sans,
        record: l.record.into(),
    }
}

impl App {
    /// The players a search text can mean, each with every spelling.
    pub(crate) fn find_players(&self, a: &FindPlayersArgs) -> Result<Vec<Vec<NameJson>>, String> {
        self.with_database_at(&a.path, |db| {
            let found = db
                .find_players(&a.text, PLAYERS)
                .map_err(|e| e.to_string())?;
            Ok(found
                .into_iter()
                .map(|p| p.into_iter().map(NameJson::from).collect())
                .collect())
        })
    }

    /// What the player has done from a position.
    pub(crate) fn player_tree(&self, a: &PlayerArgs) -> Result<PlayerTreeJson, String> {
        let of = games_of(a)?;
        let pos = fen_position(a.fen.as_deref().unwrap_or(Position::STARTPOS_FEN))?;
        self.with_database_at(&a.path, |db: &mut Database| {
            let t = db.player_tree(&of, &pos).map_err(|e| e.to_string())?;
            let shown = &t.games[..t.games.len().min(SHOWN_GAMES)];
            let games = db.headers(shown).map_err(|e| e.to_string())?;
            Ok(PlayerTreeJson {
                record: t.record.into(),
                moves: t
                    .moves
                    .into_iter()
                    .map(|m| PlayerMoveJson {
                        uci: pos.uci(m.mv),
                        san: m.san,
                        record: m.record.into(),
                    })
                    .collect(),
                games: games.into_iter().map(HeaderJson::from).collect(),
            })
        })
    }

    /// The player's results, weak spots, and how the lines meet them.
    pub(crate) fn player_report(&self, a: &PlayerArgs) -> Result<PlayerReportJson, String> {
        let of = games_of(a)?;
        if a.lines.len() > MAX_LINES {
            return Err(format!("At most {MAX_LINES} lines can be compared."));
        }
        let lines = a
            .lines
            .iter()
            .map(|l| {
                let mut pos = Position::startpos();
                l.iter()
                    .map(|uci| {
                        let m = uci_move(&pos, uci)?;
                        pos.play(m);
                        Ok(m)
                    })
                    .collect()
            })
            .collect::<Result<Vec<_>, String>>()?;
        self.with_database_at(&a.path, |db| {
            let r = db.player_report(&of, &lines).map_err(|e| e.to_string())?;
            Ok(PlayerReportJson {
                record: r.record.into(),
                weak: r.weak.into_iter().map(line_json).collect(),
                strong: r.strong.into_iter().map(line_json).collect(),
                meetings: r
                    .meetings
                    .into_iter()
                    .map(|m| MeetingJson {
                        known: m.known,
                        games: m.games,
                        likely: m.likely,
                        record: m.record.into(),
                        leaves: m.leaves.map(|(after, san, games, of)| LeavesJson {
                            after,
                            san,
                            games,
                            of,
                        }),
                    })
                    .collect(),
            })
        })
    }
}
