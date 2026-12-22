//! Searching: header filters from the records in memory and the name
//! indexes (in SQL when those cannot answer), exact positions through the
//! index, and a parallel replay of every game for anything else.

use std::collections::HashSet;
use std::str::FromStr;

use rusqlite::params_from_iter;
use rusqlite::types::Value;
use sq_rules::{Color, Position, Role};

use crate::db::Database;
use crate::encode::decode_moves;
use crate::error::{Error, Result};
use crate::index::late_key;
use crate::meta::{ECO_OTHER, GameMeta, GameResult, eco_range, flags};
use crate::pattern::{Pattern, in_comments};

/// A game search. Empty fields match everything; set fields must all match.
#[derive(Clone, Debug, Default)]
pub struct Query {
    /// Substring of the White player's name (case-insensitive); in double
    /// quotes, the whole name. So for the other names.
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
    /// Replay every game for the position instead of using the index
    /// (which finds the same games: a check on it).
    pub deep: bool,
    /// Games reaching this exact material balance.
    pub material: Option<Material>,
    /// Games reaching a kind of position, or in which something happens.
    pub pattern: Option<Pattern>,
    /// Text in a comment (ignoring case).
    pub comment: Option<String>,
    /// Only games with comments, symbols or variations.
    pub annotated: bool,
    /// A tag the user gave the game (ignoring case).
    pub label: Option<String>,
    /// At least this many stars.
    pub min_stars: Option<u8>,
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

    /// The filters on result, rating, years and ECO code as a test on the
    /// records in memory, which with the name indexes answer every header
    /// filter. `None` for an ECO prefix other than a letter from A to E and
    /// at most two digits (left to SQL's `LIKE`).
    pub(crate) fn meta_filter(&self) -> Option<MetaFilter> {
        let eco = match &self.eco {
            Some(prefix) => Some(eco_range(prefix)?),
            None => None,
        };
        Some(MetaFilter {
            result: self.result,
            min_elo: self.min_elo,
            from: self.year_from,
            to: self.year_to,
            eco,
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
        // `columns` are indexed ones.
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
            names(&["@site"], "sites", s)?;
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
                let n = db.meta.iter().filter(|m| keep.keeps(m)).count();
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

/// The header filters the records in memory answer.
#[derive(Copy, Clone, Debug)]
pub(crate) struct MetaFilter {
    result: Option<GameResult>,
    /// Both players rated at least this. Ratings are stored only when above
    /// zero (an unrated side is 0 here, NULL in SQL), so a minimum of 0
    /// still asks for both sides to be rated, as `white_elo >= 0` does.
    min_elo: Option<u16>,
    from: Option<u16>,
    to: Option<u16>,
    /// Inclusive range of `eco_code` values.
    eco: Option<(u16, u16)>,
}

impl MetaFilter {
    /// Whether the game can match (a deleted one never does). With an ECO filter, a game whose tag has
    /// an unusual form (`ECO_OTHER`) passes, to be checked against the tag
    /// itself.
    pub(crate) fn keeps(&self, m: &GameMeta) -> bool {
        !m.is_deleted()
            && self.result.is_none_or(|r| m.result == r)
            && self.min_elo.is_none_or(|e| {
                let e = e.max(1);
                m.white_elo >= e && m.black_elo >= e
            })
            && self.from.is_none_or(|y| m.year >= y)
            && self.to.is_none_or(|y| m.year >= 1 && m.year <= y)
            && self
                .eco
                .is_none_or(|(lo, hi)| m.eco == ECO_OTHER || (lo..=hi).contains(&m.eco))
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
    // In quotes: the whole name, not a part of it.
    let quoted = needle.strip_prefix('"').and_then(|n| n.strip_suffix('"'));
    let (needle, whole) = match quoted.map(str::trim).filter(|n| !n.is_empty()) {
        Some(name) => (name, true),
        None => (needle, false),
    };
    let all = || -> Result<f64> {
        let n: i64 = db
            .conn
            .prepare_cached(&format!("SELECT COUNT(*) FROM {table}"))?
            .query_row([], |r| r.get(0))?;
        Ok(n.max(1) as f64)
    };
    if needle.is_ascii() {
        let any = if whole { "" } else { "%" };
        let pattern = format!("{any}{}{any}", escape_like(needle));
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
        let name = name.to_lowercase();
        if name == folded || (!whole && name.contains(&folded)) {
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

pub(crate) fn intersect(a: &[u32], b: &[u32]) -> Vec<u32> {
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

fn json_list(ids: &[u32]) -> String {
    let ids: Vec<String> = ids.iter().map(u32::to_string).collect();
    format!("[{}]", ids.join(","))
}

fn finish(mut ids: Vec<u32>, limit: usize, method: SearchMethod) -> SearchResult {
    let total = ids.len();
    ids.truncate(limit);
    SearchResult { ids, total, method }
}

impl Database {
    /// Ids, in increasing order, of the games whose `column` (`white`,
    /// `black`, `event` or `site`) holds a name from `table` containing `needle`.
    /// Read from the column's index alone: no game's row is fetched.
    fn ids_by_name(&self, column: &str, table: &str, needle: &str) -> Result<Vec<u32>> {
        let (set, value, _) = name_ids(self, table, needle, false)?;
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT id FROM games INDEXED BY games_{column} WHERE {column} IN ({set})"
        ))?;
        let mut ids = stmt
            .query_map([value], |r| r.get::<_, u32>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        ids.sort_unstable();
        Ok(ids)
    }

    /// The games with comments, symbols or variations, or only those with
    /// `text` in a comment; in increasing order.
    fn annotated_ids(&self, text: Option<&str>) -> Result<Vec<u32>> {
        let Some(text) = text else {
            return Ok((1..)
                .zip(&self.meta)
                .filter(|(_, m)| !m.is_deleted() && m.flags & flags::ANNOTATED != 0)
                .map(|(id, _)| id)
                .collect());
        };
        let needle = text
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let mut stmt = self
            .conn
            .prepare("SELECT game_id, pgn FROM annotations ORDER BY game_id")?;
        let mut rows = stmt.query([])?;
        let mut ids = Vec::new();
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            if !self.is_deleted(id) && in_comments(&row.get::<_, String>(1)?, &needle) {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    /// The half-move of game `id` after which what `pattern` describes is
    /// on the board, if it ever is.
    pub fn pattern_ply(&self, id: u32, pattern: &Pattern) -> Result<Option<u32>> {
        let matcher = pattern.matcher()?;
        let Some(result) = (id as usize)
            .checked_sub(1)
            .and_then(|i| self.meta.get(i))
            .map(|m| m.result)
        else {
            return Ok(None);
        };
        let found = self.scan_games("id = ?", vec![Value::Integer(id.into())], |_, s, m| {
            matcher.find(s, m, result)
        })?;
        Ok(found.first().copied())
    }

    /// The games, in increasing order, that match the query's header
    /// filters, from among `within` (sorted) if given: names through their
    /// indexes, everything else from the records in memory, so no game's
    /// row is read (but for the rare ECO tag of unusual form). `None` when
    /// that cannot answer: a filter `Query::meta_filter` leaves to SQL, or
    /// records that do not cover every game (another program has added some
    /// since they were loaded).
    fn header_ids(&self, q: &Query, within: Option<&[u32]>) -> Result<Option<Vec<u32>>> {
        let Some(filter) = q.meta_filter() else {
            return Ok(None);
        };
        if self.max_game_id()? as usize != self.meta.len() {
            return Ok(None);
        }
        let names: [(&Option<String>, &[&str], &str); 5] = [
            (&q.white, &["white"], "players"),
            (&q.black, &["black"], "players"),
            (&q.event, &["event"], "events"),
            (&q.site, &["site"], "sites"),
            (&q.player, &["white", "black"], "players"),
        ];
        let mut named: Option<Vec<u32>> = None;
        for (needle, columns, table) in names {
            let Some(needle) = needle else { continue };
            let mut ids = Vec::new();
            for column in columns {
                ids.extend(self.ids_by_name(column, table, needle)?);
            }
            if columns.len() > 1 {
                ids.sort_unstable();
                ids.dedup();
            }
            named = Some(match (named, within) {
                (Some(prev), _) => intersect(&prev, &ids),
                (None, Some(within)) => intersect(within, &ids),
                (None, None) => ids,
            });
        }
        let record = |id: u32| (id as usize).checked_sub(1).and_then(|i| self.meta.get(i));
        let mut ids = Vec::new();
        match named.as_deref().or(within) {
            Some(candidates) => {
                for &id in candidates {
                    // Stored after the count above: answered by SQL instead.
                    let Some(m) = record(id) else { return Ok(None) };
                    if filter.keeps(m) {
                        ids.push(id);
                    }
                }
            }
            None => {
                for (i, m) in self.meta.iter().enumerate() {
                    if filter.keeps(m) {
                        ids.push(i as u32 + 1);
                    }
                }
            }
        }
        // ECO tags of unusual form are compared as stored, as SQL does.
        if let Some(prefix) = &q.eco {
            let odd: Vec<String> = ids
                .iter()
                .filter(|&&id| record(id).is_some_and(|m| m.eco == ECO_OTHER))
                .map(u32::to_string)
                .collect();
            if !odd.is_empty() {
                let mut stmt = self.conn.prepare_cached(
                    "SELECT id FROM games WHERE id IN (SELECT value FROM json_each(?1)) AND eco LIKE ?2 ESCAPE '\\'",
                )?;
                let matching = stmt
                    .query_map(
                        [
                            format!("[{}]", odd.join(",")),
                            format!("{}%", escape_like(prefix.trim())),
                        ],
                        |r| r.get::<_, u32>(0),
                    )?
                    .collect::<std::result::Result<HashSet<_>, _>>()?;
                ids.retain(|&id| {
                    record(id).is_some_and(|m| m.eco != ECO_OTHER) || matching.contains(&id)
                });
            }
        }
        Ok(Some(ids))
    }

    /// Games that reach `pos` only after the plies indexed by hash, other
    /// than those in `skip`, and among `within` if given (both sorted): the
    /// games under the position's late key, replayed to find the position
    /// itself. Each with the move played from its first occurrence, or 0
    /// if the game ended there; in increasing id order.
    pub(crate) fn late_hits(
        &self,
        pos: &Position,
        skip: &[u32],
        within: Option<&[u32]>,
    ) -> Result<Vec<(u32, u16)>> {
        let mut candidates = self.games_with_position(late_key(pos));
        candidates.retain(|id| skip.binary_search(id).is_err());
        if let Some(within) = within {
            candidates = intersect(&candidates, within);
        }
        if candidates.is_empty() {
            return Ok(Vec::new());
        }
        let list = format!(
            "[{}]",
            candidates
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(",")
        );
        let hash = pos.hash();
        self.scan_games(
            "id IN (SELECT value FROM json_each(?))",
            vec![Value::Text(list)],
            |id, start, moves| {
                let mut next = None;
                let end = decode_moves(start, moves, |p, m| {
                    if p.hash() == hash {
                        next = Some(m.raw());
                    }
                    next.is_none()
                });
                match next {
                    Some(n) => Some((id, n)),
                    None => end.filter(|e| e.hash() == hash).map(|_| (id, 0)),
                }
            },
        )
    }

    /// Ids of games whose first plies reach the position with this hash
    /// (or, given a `late_key`, whose later plies have that key).
    pub fn games_with_position(&self, hash: u64) -> Vec<u32> {
        let mut ids: Vec<u32> = self
            .segments
            .iter()
            .filter_map(|seg| seg.lookup(hash))
            .flatten()
            .map(|(gid, _)| gid)
            .filter(|&gid| !self.is_deleted(gid))
            .collect();
        ids.sort_unstable();
        ids.dedup();
        ids
    }

    pub fn search(&self, q: &Query) -> Result<SearchResult> {
        let limit = q.limit.unwrap_or(usize::MAX);

        if q.label.is_some() || q.min_stars.is_some() {
            let marked = self.marked_ids(q.label.as_deref(), q.min_stars)?;
            let rest = Query {
                label: None,
                min_stars: None,
                limit: None,
                ..q.clone()
            };
            let found = self.search(&rest)?;
            let method = found.method;
            return Ok(finish(intersect(&found.ids, &marked), limit, method));
        }

        if q.annotated || q.comment.is_some() {
            // The few games with comments first, then the rest of the search.
            let notes = self.annotated_ids(q.comment.as_deref())?;
            let rest = Query {
                comment: None,
                annotated: false,
                limit: None,
                ..q.clone()
            };
            let found = self.search(&rest)?;
            let method = found.method;
            return Ok(finish(intersect(&found.ids, &notes), limit, method));
        }

        if let Some(pattern) = q.pattern.as_ref().filter(|p| !p.is_empty()) {
            let matcher = pattern.matcher()?;
            let rest = Query {
                pattern: None,
                limit: None,
                ..q.clone()
            };
            // An exact position or material as well: those games, replayed.
            let (where_sql, params) = if q.position.is_some() || q.material.is_some() {
                (
                    "id IN (SELECT value FROM json_each(?))".to_owned(),
                    vec![Value::Text(json_list(&self.search(&rest)?.ids))],
                )
            } else {
                q.header_sql(self)?
            };
            let meta = &self.meta;
            let ids = self.scan_games(&where_sql, params, |id, start, moves| {
                let result = meta.get((id as usize).checked_sub(1)?)?.result;
                matcher.find(start, moves, result).map(|_| id)
            })?;
            return Ok(finish(ids, limit, SearchMethod::Scan));
        }

        if let (Some(pos), false) = (&q.position, q.deep) {
            if q.material.is_some_and(|m| m != Material::of(pos)) {
                return Ok(finish(Vec::new(), limit, SearchMethod::PositionIndex));
            }
            // Games reaching it in their first plies, straight from the
            // index; those reaching it later, by replaying the games under
            // its late key (after the header filters, which leave fewer).
            let hits = self.games_with_position(pos.hash());
            let headers = if !q.has_header_filters() {
                None
            } else if let Some(ids) = self.header_ids(q, None)? {
                Some(ids)
            } else {
                let (where_sql, params) = q.header_sql(self)?;
                Some(self.sql_ids(&where_sql, &params)?)
            };
            let late = self.late_hits(pos, &hits, headers.as_deref())?;
            let mut ids = match &headers {
                Some(headers) => intersect(&hits, headers),
                None => hits,
            };
            if !late.is_empty() {
                ids.extend(late.into_iter().map(|(id, _)| id));
                ids.sort_unstable();
            }
            return Ok(finish(ids, limit, SearchMethod::PositionIndex));
        }

        if q.position.is_none()
            && q.material.is_none()
            // With deleted games, the records say which are left.
            && (q.has_header_filters() || self.deleted > 0)
            && let Some(ids) = self.header_ids(q, None)?
        {
            return Ok(finish(ids, limit, SearchMethod::Headers));
        }

        let (mut where_sql, params) = q.header_sql(self)?;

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

        where_sql = self.live(&where_sql);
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
