//! Light-weight header rows for game lists, and a public replay of every
//! game for features built on top of the database (puzzle mining, stats).

use std::collections::HashMap;

use rusqlite::params_from_iter;
use sq_rules::{Move, Position};

use crate::db::Database;
use crate::encode::decode_moves;
use crate::error::Result;
use crate::import::format_date;
use crate::meta::GameResult;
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
}

impl GameHeader {
    pub fn date_string(&self) -> String {
        format_date(self.date)
    }
}

impl Database {
    /// Headers for the given ids, in the same order (missing ids skipped).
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
                 WHERE g.id IN ({marks})"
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
                })
            })?;
            for row in rows {
                let h = row?;
                found.insert(h.id, h);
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
