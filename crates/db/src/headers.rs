//! Light-weight header rows for game lists, and a public replay of every
//! game for features built on top of the database (puzzle mining, stats).

use std::collections::HashMap;

use rusqlite::params_from_iter;
use sq_rules::{Move, Position};

use crate::db::Database;
use crate::encode::decode_moves;
use crate::error::Result;
use crate::import::format_date;
use crate::marks::Marks;
use crate::meta::{GameResult, flags};
use crate::query::Query;

/// Header fields of one game, without its moves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GameHeader {
    pub id: u32,
    pub white: String,
    pub black: String,
    pub white_elo: Option<u16>,
    pub black_elo: Option<u16>,
    pub event: String,
    pub site: String,
    /// yyyymmdd with unknown parts as 0.
    pub date: u32,
    pub round: Option<String>,
    pub result: GameResult,
    pub eco: Option<String>,
    pub plies: u32,
    /// The user's own tags and stars.
    pub marks: Marks,
}

impl GameHeader {
    pub fn date_string(&self) -> String {
        format_date(self.date)
    }
}

impl Database {
    /// Headers for the given ids, in the same order (missing and deleted
    /// games skipped).
    pub fn headers(&self, ids: &[u32]) -> Result<Vec<GameHeader>> {
        let mut found: HashMap<u32, GameHeader> = HashMap::with_capacity(ids.len());
        for chunk in ids.chunks(500) {
            let marks = vec!["?"; chunk.len()].join(",");
            let mut stmt = self.conn.prepare(&format!(
                "SELECT g.id, pw.name, pb.name, g.white_elo, g.black_elo, e.name, s.name,
                        g.date, g.round, g.result, g.eco, g.ply_count
                 FROM games g
                 JOIN players pw ON pw.id = g.white
                 JOIN players pb ON pb.id = g.black
                 JOIN events e ON e.id = g.event
                 JOIN sites s ON s.id = g.site
                 WHERE g.id IN ({marks}) AND g.flags & {} = 0",
                flags::DELETED
            ))?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |r| {
                Ok(GameHeader {
                    id: r.get(0)?,
                    white: r.get(1)?,
                    black: r.get(2)?,
                    white_elo: r.get(3)?,
                    black_elo: r.get(4)?,
                    event: r.get(5)?,
                    site: r.get(6)?,
                    date: r.get(7)?,
                    round: r.get(8)?,
                    result: GameResult::from_code(r.get(9)?),
                    eco: r.get(10)?,
                    plies: r.get(11)?,
                    marks: Marks::default(),
                })
            })?;
            for row in rows {
                let h = row?;
                found.insert(h.id, h);
            }
        }
        for (id, marks) in self.marks(ids)? {
            if let Some(h) = found.get_mut(&id) {
                h.marks = marks;
            }
        }
        Ok(ids.iter().filter_map(|id| found.remove(id)).collect())
    }

    /// Replays the main line of every game matching the query's header
    /// filters, in parallel, and collects what `f` returns. `f` receives the
    /// game id, start position and moves.
    pub fn map_games<T: Send>(
        &self,
        query: &Query,
        f: impl Fn(u32, &Position, &[Move]) -> Option<T> + Sync,
    ) -> Result<Vec<T>> {
        let (where_sql, params) = query.header_sql(self)?;
        self.scan_games(&where_sql, params, |id, start, bytes| {
            let mut moves = Vec::with_capacity(bytes.len());
            decode_moves(start, bytes, |_, m| {
                moves.push(m);
                true
            })?;
            f(id, start, &moves)
        })
    }
}

/// What a list of games can be put in order by.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub enum SortBy {
    /// The order they were added in.
    #[default]
    Id,
    White,
    WhiteElo,
    Black,
    BlackElo,
    /// The two players' ratings together; one rating counts twice when the
    /// other is missing.
    Elo,
    Result,
    Date,
    Event,
    Eco,
    Moves,
    Site,
    /// By the number: "3.12" is board 12 of round 3.
    Round,
    Stars,
}

impl std::str::FromStr for SortBy {
    type Err = String;

    fn from_str(s: &str) -> std::result::Result<Self, String> {
        Ok(match s.trim().to_ascii_lowercase().as_str() {
            "" | "id" => SortBy::Id,
            "white" => SortBy::White,
            "white_elo" => SortBy::WhiteElo,
            "black" => SortBy::Black,
            "black_elo" => SortBy::BlackElo,
            "elo" | "rating" => SortBy::Elo,
            "result" => SortBy::Result,
            "date" => SortBy::Date,
            "event" => SortBy::Event,
            "eco" => SortBy::Eco,
            "moves" | "plies" => SortBy::Moves,
            "site" => SortBy::Site,
            "round" => SortBy::Round,
            "stars" => SortBy::Stars,
            other => return Err(format!("Cannot sort by \"{other}\".")),
        })
    }
}

/// What one game is ordered by; a game without one goes last either way.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum SortKey {
    Number(i64),
    Text(String),
}

impl Database {
    /// Puts `ids` in order by `by`, largest first when `descending` (the
    /// newest added first, for `Id`). Games
    /// that tie (or have nothing to order by, such as an unknown rating) stay
    /// in the order they were added, and games with nothing to order by come
    /// last whichever way the list runs.
    pub fn sort_ids(&self, ids: &mut [u32], by: SortBy, descending: bool) -> Result<()> {
        // The SQL that gives the sort key of a game, and the tables it needs.
        let (expr, joins) = match by {
            SortBy::Id => {
                if descending {
                    ids.sort_unstable_by(|a, b| b.cmp(a));
                } else {
                    ids.sort_unstable();
                }
                return Ok(());
            }
            SortBy::White => ("pw.name", "JOIN players pw ON pw.id = g.white"),
            SortBy::Black => ("pb.name", "JOIN players pb ON pb.id = g.black"),
            SortBy::Event => ("e.name", "JOIN events e ON e.id = g.event"),
            SortBy::WhiteElo => ("g.white_elo", ""),
            SortBy::BlackElo => ("g.black_elo", ""),
            SortBy::Elo => (
                "COALESCE(g.white_elo, g.black_elo) + COALESCE(g.black_elo, g.white_elo)",
                "",
            ),
            SortBy::Result => ("NULLIF(g.result, 0)", ""),
            SortBy::Date => ("NULLIF(g.date, 0)", ""),
            SortBy::Eco => ("g.eco", ""),
            SortBy::Moves => ("g.ply_count", ""),
            SortBy::Site => ("s.name", "JOIN sites s ON s.id = g.site"),
            SortBy::Round => (
                "NULLIF(CAST(g.round AS INTEGER) * 10000 + CASE WHEN instr(g.round, '.') > 0
                 THEN CAST(substr(g.round, instr(g.round, '.') + 1) AS INTEGER) ELSE 0 END, 0)",
                "",
            ),
            SortBy::Stars => ("st.stars", "LEFT JOIN stars st ON st.game_id = g.id"),
        };
        let mut keys: HashMap<u32, SortKey> = HashMap::with_capacity(ids.len());
        for chunk in ids.chunks(500) {
            let marks = vec!["?"; chunk.len()].join(",");
            let mut stmt = self.conn.prepare(&format!(
                "SELECT g.id, {expr} FROM games g {joins} WHERE g.id IN ({marks})"
            ))?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |r| {
                Ok((r.get::<_, u32>(0)?, r.get::<_, rusqlite::types::Value>(1)?))
            })?;
            for row in rows {
                let (id, value) = row?;
                match value {
                    rusqlite::types::Value::Integer(n) => {
                        keys.insert(id, SortKey::Number(n));
                    }
                    rusqlite::types::Value::Text(t) if !t.trim().is_empty() => {
                        keys.insert(id, SortKey::Text(t.trim().to_lowercase()));
                    }
                    _ => {}
                }
            }
        }
        ids.sort_by(|a, b| match (keys.get(a), keys.get(b)) {
            (Some(x), Some(y)) => {
                let order = x.cmp(y);
                (if descending { order.reverse() } else { order }).then(a.cmp(b))
            }
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a.cmp(b),
        });
        Ok(())
    }
}
