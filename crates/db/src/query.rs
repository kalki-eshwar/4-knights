//! Searching: header filters in SQL, exact positions through the index,
//! and a parallel replay of every game for anything else.

use std::str::FromStr;

use rusqlite::params_from_iter;
use rusqlite::types::Value;
use sq_rules::{Color, Position, Role};

use crate::db::Database;
use crate::encode::decode_moves;
use crate::error::{Error, Result};
use crate::meta::{GameMeta, GameResult};

/// A game search. Empty fields match everything; set fields must all match.
#[derive(Clone, Debug, Default)]
pub struct Query {
    /// Substring of the White player's name (case-insensitive).
    pub white: Option<String>,
    pub black: Option<String>,
    /// Substring of either player's name.
    pub player: Option<String>,
    pub event: Option<String>,
    pub site: Option<String>,
    pub result: Option<GameResult>,
    /// Both players rated at least this.
    pub min_elo: Option<u16>,
    pub year_from: Option<u16>,
    pub year_to: Option<u16>,
    /// ECO code prefix, e.g. "B9" or "C42".
    pub eco: Option<String>,
    /// Games reaching this exact position (pieces, side to move, castling
    /// and en passant rights).
    pub position: Option<Position>,
    /// Replay every game for the position even when the index has hits
    /// (the index covers the first 40 plies).
    pub deep: bool,
    /// Games reaching this exact material balance.
    pub material: Option<Material>,
    pub limit: Option<usize>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum SearchMethod {
    Headers,
    PositionIndex,
    Scan,
}

#[derive(Clone, Debug)]
pub struct SearchResult {
    /// Matching game ids in increasing order, up to the limit.
    pub ids: Vec<u32>,
    /// Number of matches before the limit was applied.
    pub total: usize,
    pub method: SearchMethod,
}

/// Piece counts for both sides, indexed `[colour][role]`.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub struct Material(pub [[u8; 6]; 2]);

impl Material {
    pub fn of(pos: &Position) -> Material {
        Material(pos.material())
    }
}

impl FromStr for Material {
    type Err = Error;

    /// Piece letters, upper case for White: "KRPPkrp" or "RPPvRP" style
    /// ("v" separates White from Black, letters then may be upper case).
    /// Kings are always counted once per side.
    fn from_str(s: &str) -> Result<Material> {
        let mut counts = [[0u8; 6]; 2];
        let (white, black) = match s.split_once(['v', 'V']) {
            Some((w, b)) => (w.to_ascii_uppercase(), b.to_ascii_lowercase()),
            None => (s.to_owned(), String::new()),
        };
        for c in white.chars().chain(black.chars()) {
            if c.is_whitespace() {
                continue;
            }
            let role = Role::from_char(c)
                .ok_or_else(|| Error::Invalid(format!("unknown piece letter '{c}' in material")))?;
            let color = if c.is_ascii_uppercase() {
                Color::White
            } else {
                Color::Black
            };
            let count = &mut counts[color.index()][role.index()];
            *count = count.saturating_add(1);
        }
        counts[0][Role::King.index()] = 1;
        counts[1][Role::King.index()] = 1;
        Ok(Material(counts))
    }
}

impl Query {
    pub fn has_header_filters(&self) -> bool {
        self.white.is_some()
            || self.black.is_some()
            || self.player.is_some()
            || self.event.is_some()
            || self.site.is_some()
            || self.result.is_some()
            || self.min_elo.is_some()
            || self.year_from.is_some()
            || self.year_to.is_some()
            || self.eco.is_some()
    }

    /// Whether a filter needs SQL: names and ECO codes are not in the
    /// per-game records kept in memory.
    fn has_text_filters(&self) -> bool {
        self.white.is_some()
            || self.black.is_some()
            || self.player.is_some()
            || self.event.is_some()
            || self.site.is_some()
            || self.eco.is_some()
    }

    /// The header filters as a test on the per-game records kept in memory,
    /// when those answer them all: result, rating and years only. Matches
    /// exactly what `header_sql` does (ratings are stored only when above
    /// zero, so a minimum of 0 is left to SQL).
    pub(crate) fn meta_filter(&self) -> Option<impl Fn(&GameMeta) -> bool + use<>> {
        if self.has_text_filters() || !self.has_header_filters() || self.min_elo == Some(0) {
            return None;
        }
        let (result, min_elo) = (self.result, self.min_elo);
        let (from, to) = (self.year_from, self.year_to);
        Some(move |m: &GameMeta| {
            result.is_none_or(|r| m.result == r)
                && min_elo.is_none_or(|e| m.white_elo >= e && m.black_elo >= e)
                && from.is_none_or(|y| m.year >= y)
                && to.is_none_or(|y| m.year >= 1 && m.year <= y)
        })
    }

    /// SQL condition on `games` and its parameters.
    ///
    /// SQLite has no statistics to choose between indexes, and on its own
    /// takes the date index for any year range even when that means
    /// fetching most rows one by one, and both name indexes for a name
    /// that matches nearly every player: seconds on a million games where
    /// reading every row in order takes a tenth of one. So the share of
    /// games each indexed filter leaves is estimated here (years exactly,
    /// from the records in memory; names from the share of names they
    /// match), the index of the most selective is kept if it leaves few
    /// enough, and the others are written as `+column` so they are checked
    /// on rows read instead.
    pub(crate) fn header_sql(&self, db: &Database) -> Result<(String, Vec<Value>)> {
        // Indexed columns are written `@column` until the choice is made.
        let mut conds: Vec<Cond> = Vec::new();
        let filters = [
            self.white.is_some(),
            self.black.is_some(),
            self.player.is_some(),
            self.event.is_some(),
            self.site.is_some(),
            self.result.is_some(),
            self.min_elo.is_some(),
            self.year_from.is_some() || self.year_to.is_some(),
            self.eco.is_some(),
        ];
        // With one condition on one indexed column SQLite counts the
        // matches from the index alone, which is fast however many there
        // are; the estimates are needed only to choose between conditions.
        let choosing = filters.iter().filter(|&&f| f).count() > 1 || self.player.is_some();
        // `columns` are indexed ones (none is for the site).
        let mut names = |columns: &[&str], table: &str, needle: &str| -> Result<()> {
            let indexed = columns.iter().all(|c| c.starts_with('@'));
            let (set, value, share) = name_ids(db, table, needle, choosing && indexed)?;
            let tests: Vec<String> = columns.iter().map(|c| format!("{c} IN ({set})")).collect();
            conds.push(Cond {
                sql: if tests.len() > 1 {
                    format!("({})", tests.join(" OR "))
                } else {
                    tests.concat()
                },
                params: vec![value; columns.len()],
                share: share.map(|s| s * columns.len() as f64),
            });
            Ok(())
        };
        if let Some(w) = &self.white {
            names(&["@white"], "players", w)?;
        }
        if let Some(b) = &self.black {
            names(&["@black"], "players", b)?;
        }
        if let Some(e) = &self.event {
            names(&["@event"], "events", e)?;
        }
        if let Some(s) = &self.site {
            names(&["site"], "sites", s)?;
        }
        if let Some(p) = &self.player {
            names(&["@white", "@black"], "players", p)?;
        }
        if let Some(r) = self.result {
            conds.push(Cond::plain(
                "result = ?",
                vec![Value::Integer(r.code() as i64)],
            ));
        }
        if let Some(elo) = self.min_elo {
            conds.push(Cond::plain(
                "white_elo >= ? AND black_elo >= ?",
                vec![Value::Integer(elo as i64), Value::Integer(elo as i64)],
            ));
        }
        if self.year_from.is_some() || self.year_to.is_some() {
            let mut tests = Vec::new();
            let mut params = Vec::new();
            if let Some(y) = self.year_from {
                tests.push("@date >= ?");
                params.push(Value::Integer(y as i64 * 10_000));
            }
            if let Some(y) = self.year_to {
                // Dates with an unknown year ("????.05.17" is 517) are left
                // out, as they are by `year_from`.
                tests.push("@date >= 10000 AND @date < ?");
                params.push(Value::Integer((y as i64 + 1) * 10_000));
            }
            let share = choosing.then(|| {
                let years = Query {
                    year_from: self.year_from,
                    year_to: self.year_to,
                    ..Query::default()
                };
                let keep = years.meta_filter().expect("a year filter");
                let n = db.meta.iter().filter(|m| keep(m)).count();
                n as f64 / db.meta.len().max(1) as f64
            });
            conds.push(Cond {
                sql: tests.join(" AND "),
                params,
                share,
            });
        }
        if let Some(eco) = &self.eco {
            conds.push(Cond::plain(
                "eco LIKE ? ESCAPE '\\'",
                vec![Value::Text(format!("{}%", escape_like(eco.trim())))],
            ));
        }
        let most = if conds.len() == 1 {
            SOLE_INDEX_SHARE
        } else {
            INDEX_SHARE
        };
        let indexed = if choosing {
            conds
                .iter()
                .enumerate()
                .filter_map(|(i, c)| Some((i, c.share?)))
                .filter(|&(_, share)| share <= most)
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(i, _)| i)
        } else {
            Some(0)
        };
        if conds.is_empty() {
            return Ok(("1".to_owned(), Vec::new()));
        }
        let mut clauses = Vec::new();
        let mut params = Vec::new();
        for (i, c) in conds.into_iter().enumerate() {
            let column = if indexed == Some(i) { "" } else { "+" };
            clauses.push(c.sql.replace('@', column));
            params.extend(c.params);
        }
        Ok((clauses.join(" AND "), params))
    }
}

/// Share of the games above which reading every row in order is cheaper
/// than fetching the rows an index finds (measured on a million games:
/// about 5% for a range of years, 10% for one event).
const INDEX_SHARE: f64 = 0.08;

/// The same when the index's condition is the only one, so that matches
/// are counted without fetching rows (a name matching 22% of the games:
/// 57 ms through the index, 120 ms reading every row; 64%: 280 against
/// 170 ms).
const SOLE_INDEX_SHARE: f64 = 0.35;

/// One condition of a header search.
struct Cond {
    /// SQL with indexed columns written `@column`.
    sql: String,
    params: Vec<Value>,
    /// Estimated share of the games an index on it would visit, for a
    /// condition that can use one (when estimated).
    share: Option<f64>,
}

impl Cond {
    fn plain(sql: &str, params: Vec<Value>) -> Cond {
        Cond {
            sql: sql.to_owned(),
            params,
            share: None,
        }
    }
}

/// Escapes LIKE's wildcards, so "%" or "_" typed in a search matches
/// itself rather than everything.
fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// An SQL set of the ids in a name table whose names contain `needle`,
/// ignoring case, and its one parameter; with `share`, also the share of
/// the table's names it holds. SQLite's LIKE folds the case of ASCII
/// letters only, so for other text ("müller" for "Müller", "иванов") the
/// names are compared here with full Unicode case folding.
fn name_ids(
    db: &Database,
    table: &str,
    needle: &str,
    share: bool,
) -> Result<(String, Value, Option<f64>)> {
    let needle = needle.trim();
    let all = || -> Result<f64> {
        let n: i64 = db
            .conn
            .prepare_cached(&format!("SELECT COUNT(*) FROM {table}"))?
            .query_row([], |r| r.get(0))?;
        Ok(n.max(1) as f64)
    };
    if needle.is_ascii() {
        let pattern = format!("%{}%", escape_like(needle));
        let share = if share {
            let n: i64 = db
                .conn
                .prepare_cached(&format!(
                    "SELECT COUNT(*) FROM {table} WHERE name LIKE ?1 ESCAPE '\\'"
                ))?
                .query_row([&pattern], |r| r.get(0))?;
            Some(n as f64 / all()?)
        } else {
            None
        };
        return Ok((
            format!("SELECT id FROM {table} WHERE name LIKE ? ESCAPE '\\'"),
            Value::Text(pattern),
            share,
        ));
    }
    let folded = needle.to_lowercase();
    let mut stmt = db.conn.prepare(&format!("SELECT id, name FROM {table}"))?;
    let mut ids = Vec::new();
    let mut names = 0usize;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        names += 1;
        let name: String = row.get(1)?;
        if name.to_lowercase().contains(&folded) {
            ids.push(row.get::<_, i64>(0)?.to_string());
        }
    }
    let share = share.then(|| ids.len() as f64 / names.max(1) as f64);
    Ok((
        "SELECT value FROM json_each(?)".to_owned(),
        Value::Text(format!("[{}]", ids.join(","))),
        share,
    ))
}

fn intersect(a: &[u32], b: &[u32]) -> Vec<u32> {
    let (mut i, mut j) = (0, 0);
    let mut out = Vec::new();
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                out.push(a[i]);
                i += 1;
                j += 1;
            }
        }
    }
    out
}

fn finish(mut ids: Vec<u32>, limit: usize, method: SearchMethod) -> SearchResult {
    let total = ids.len();
    ids.truncate(limit);
    SearchResult { ids, total, method }
}

impl Database {
    /// Ids of games whose first plies reach the position with this hash.
    pub fn games_with_position(&self, hash: u64) -> Vec<u32> {
        let mut ids: Vec<u32> = self
            .segments
            .iter()
            .filter_map(|seg| seg.lookup(hash))
            .flatten()
            .map(|(gid, _)| gid)
            .collect();
        ids.sort_unstable();
        ids.dedup();
        ids
    }

    pub fn search(&self, q: &Query) -> Result<SearchResult> {
        let limit = q.limit.unwrap_or(usize::MAX);
        // The records in memory answer result, rating and year filters
        // without SQL, as long as they cover every game (another process
        // may have added some since they were loaded).
        let in_memory = match q.meta_filter() {
            Some(keep) if self.max_game_id()? as usize == self.meta.len() => Some(keep),
            _ => None,
        };

        if let (Some(pos), false) = (&q.position, q.deep) {
            if q.material.is_some_and(|m| m != Material::of(pos)) {
                return Ok(finish(Vec::new(), limit, SearchMethod::PositionIndex));
            }
            let hits = self.games_with_position(pos.hash());
            if !hits.is_empty() {
                let ids = if let Some(keep) = &in_memory {
                    hits.into_iter()
                        .filter(|&id| self.meta.get(id as usize - 1).is_some_and(keep))
                        .collect()
                } else if q.has_header_filters() {
                    let (where_sql, params) = q.header_sql(self)?;
                    intersect(&hits, &self.sql_ids(&where_sql, &params)?)
                } else {
                    hits
                };
                return Ok(finish(ids, limit, SearchMethod::PositionIndex));
            }
        }

        if q.position.is_none()
            && q.material.is_none()
            && let Some(keep) = &in_memory
        {
            let mut ids = Vec::new();
            let mut total = 0;
            for (i, m) in self.meta.iter().enumerate() {
                if keep(m) {
                    total += 1;
                    if ids.len() < limit {
                        ids.push(i as u32 + 1);
                    }
                }
            }
            return Ok(SearchResult {
                ids,
                total,
                method: SearchMethod::Headers,
            });
        }

        let (where_sql, params) = q.header_sql(self)?;

        if q.position.is_some() || q.material.is_some() {
            let hash = q.position.as_ref().map(Position::hash);
            let material = q.material;
            let matches = |p: &Position| {
                hash.is_none_or(|h| p.hash() == h) && material.is_none_or(|m| Material::of(p) == m)
            };
            let ids = self.scan_games(&where_sql, params, |id, start, moves| {
                let mut found = false;
                let end = decode_moves(start, moves, |p, _| {
                    found = matches(p);
                    !found
                });
                if !found {
                    found = end.is_some_and(|end| matches(&end));
                }
                found.then_some(id)
            })?;
            return Ok(finish(ids, limit, SearchMethod::Scan));
        }

        let total: i64 = self.conn.query_row(
            &format!("SELECT COUNT(*) FROM games WHERE {where_sql}"),
            params_from_iter(params.iter()),
            |r| r.get(0),
        )?;
        let mut stmt = self.conn.prepare(&format!(
            "SELECT id FROM games WHERE {where_sql} ORDER BY id LIMIT {}",
            limit.min(i64::MAX as usize)
        ))?;
        let ids = stmt
            .query_map(params_from_iter(params.iter()), |r| r.get::<_, u32>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(SearchResult {
            ids,
            total: total as usize,
            method: SearchMethod::Headers,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn material_parsing() {
        let m: Material = "KRPPkrp".parse().unwrap();
        assert_eq!(m.0[0], [2, 0, 0, 1, 0, 1]);
        assert_eq!(m.0[1], [1, 0, 0, 1, 0, 1]);
        let v: Material = "RPPvRP".parse().unwrap();
        assert_eq!(v, m);
        assert!("KXk".parse::<Material>().is_err());
    }
}
