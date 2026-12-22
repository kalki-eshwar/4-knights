//! What the user marks games with: tags of their own ("Model game",
//! "To study") and one to five stars. They are kept beside the games, so
//! marking one changes nothing about it, and they follow it when it gets a
//! new number or goes to another database as PGN.

use std::collections::{BTreeMap, HashMap};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

use crate::db::Database;
use crate::error::{Error, Result};

/// The most stars a game can have.
pub const MAX_STARS: u8 = 5;
/// The longest tag, in characters.
const MAX_LABEL: usize = 40;
/// The most tags read from one game's PGN.
const MAX_READ: usize = 50;

/// The PGN tags marks travel in.
pub(crate) const LABELS_TAG: &str = "GameTags";
pub(crate) const STARS_TAG: &str = "GameStars";

/// What a game is marked with.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Marks {
    /// 0 for none.
    pub stars: u8,
    /// In alphabetical order.
    pub labels: Vec<String>,
}

impl Marks {
    pub fn is_empty(&self) -> bool {
        self.stars == 0 && self.labels.is_empty()
    }
}

/// A tag and the number of games that have it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LabelUse {
    pub label: String,
    pub games: u32,
}

/// A tag as it is stored: one line, without the `;` that separates tags in
/// PGN. `None` when nothing is left.
pub fn clean_label(text: &str) -> Option<String> {
    let plain: String = text
        .chars()
        .map(|c| match c {
            ';' => ',',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let words = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = words.chars().take(MAX_LABEL).collect();
    Some(cut.trim().to_owned()).filter(|l| !l.is_empty())
}

/// Reads the value of a `GameTags` tag.
pub(crate) fn read_labels(value: &str) -> Vec<String> {
    value
        .split(';')
        .filter_map(clean_label)
        .take(MAX_READ)
        .collect()
}

/// Reads the value of a `GameStars` tag; 0 when it is not 1 to 5.
pub(crate) fn read_stars(value: &str) -> u8 {
    value
        .trim()
        .parse()
        .ok()
        .filter(|n| (1..=MAX_STARS).contains(n))
        .unwrap_or(0)
}

/// Gives game `id` a tag, spelled as the database already spells it.
pub(crate) fn add_label(conn: &Connection, id: u32, label: &str) -> Result<()> {
    conn.prepare_cached(
        "INSERT OR IGNORE INTO labels (game_id, label)
         VALUES (?1, COALESCE((SELECT label FROM labels WHERE label = ?2 LIMIT 1), ?2))",
    )?
    .execute(rusqlite::params![id, label])?;
    Ok(())
}

pub(crate) fn put_stars(conn: &Connection, id: u32, stars: u8) -> Result<()> {
    if stars == 0 {
        conn.prepare_cached("DELETE FROM stars WHERE game_id = ?1")?
            .execute([id])?;
    } else {
        conn.prepare_cached("INSERT OR REPLACE INTO stars (game_id, stars) VALUES (?1, ?2)")?
            .execute(rusqlite::params![id, stars.min(MAX_STARS)])?;
    }
    Ok(())
}

fn marks_of(conn: &Connection, id: u32) -> Result<Marks> {
    let stars = conn
        .prepare_cached("SELECT stars FROM stars WHERE game_id = ?1")?
        .query_row([id], |r| r.get(0))
        .optional()?
        .unwrap_or(0);
    let mut stmt =
        conn.prepare_cached("SELECT label FROM labels WHERE game_id = ?1 ORDER BY label")?;
    let labels = stmt
        .query_map([id], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(Marks { stars, labels })
}

/// Takes the marks of a game that gets a new number along.
pub(crate) fn move_marks(conn: &Connection, from: u32, to: u32) -> Result<()> {
    conn.execute(
        "UPDATE OR REPLACE labels SET game_id = ?2 WHERE game_id = ?1",
        [from, to],
    )?;
    conn.execute(
        "UPDATE OR REPLACE stars SET game_id = ?2 WHERE game_id = ?1",
        [from, to],
    )?;
    Ok(())
}

/// `pgn` (one game) with its marks as tags after the others, in place of
/// any it was imported with.
fn with_marks(pgn: &str, marks: &Marks) -> String {
    let mut out = String::with_capacity(pgn.len() + 64);
    let own = |line: &str| {
        [LABELS_TAG, STARS_TAG].iter().any(|t| {
            line.trim_start()
                .strip_prefix('[')
                .and_then(|l| l.trim_start().strip_prefix(t))
                .is_some_and(|l| l.starts_with([' ', '\t', '"']))
        })
    };
    let mut rest = pgn;
    while let Some(line) = rest.split_inclusive('\n').next() {
        if !line.trim_start_matches('\u{feff}').starts_with('[') {
            break;
        }
        rest = &rest[line.len()..];
        if !own(line) {
            out.push_str(line);
            if !line.ends_with('\n') {
                out.push('\n');
            }
        }
    }
    if !marks.labels.is_empty() {
        let value = marks.labels.join("; ");
        let value = value.replace('\\', "\\\\").replace('"', "\\\"");
        out.push_str(&format!("[{LABELS_TAG} \"{value}\"]\n"));
    }
    if marks.stars > 0 {
        out.push_str(&format!("[{STARS_TAG} \"{}\"]\n", marks.stars));
    }
    if !out.is_empty() && !rest.starts_with(['\n', '\r']) {
        out.push('\n');
    }
    out.push_str(rest);
    out
}

impl Database {
    /// The marks of these games; those without any are left out.
    pub fn marks(&self, ids: &[u32]) -> Result<HashMap<u32, Marks>> {
        let mut found: HashMap<u32, Marks> = HashMap::new();
        if !self.has_marks()? {
            return Ok(found);
        }
        for &id in ids {
            let m = marks_of(&self.conn, id)?;
            if !m.is_empty() {
                found.insert(id, m);
            }
        }
        Ok(found)
    }

    fn has_marks(&self) -> Result<bool> {
        Ok(self
            .conn
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM labels) OR EXISTS(SELECT 1 FROM stars)")?
            .query_row([], |r| r.get(0))?)
    }

    /// A number that changes with every change to marks.
    pub fn marks_revision(&self) -> Result<i64> {
        Ok(self
            .conn
            .prepare_cached("SELECT CAST(value AS INTEGER) FROM info WHERE key = 'marks'")?
            .query_row([], |r| r.get(0))
            .optional()?
            .unwrap_or(0))
    }

    /// Changes the marks of games in one step, as `f` says for each, and
    /// returns what the games changed had before.
    fn change_marks(
        &mut self,
        ids: impl IntoIterator<Item = u32>,
        mut f: impl FnMut(&Connection, u32) -> Result<()>,
    ) -> Result<Vec<(u32, Marks)>> {
        let last = self.last_game_id();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut before = Vec::new();
        for id in ids {
            if id == 0 || id > last {
                continue;
            }
            let old = marks_of(&tx, id)?;
            f(&tx, id)?;
            if marks_of(&tx, id)? != old {
                before.push((id, old));
            }
        }
        if !before.is_empty() {
            tx.execute(
                "INSERT INTO info (key, value) VALUES ('marks', '1')
                 ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1",
                [],
            )?;
        }
        tx.commit()?;
        Ok(before)
    }

    /// Adds and removes tags of games, and sets their stars if given.
    /// Returns what [`Database::set_marks`] needs to undo it.
    pub fn mark_games(
        &mut self,
        ids: &[u32],
        add: &[String],
        remove: &[String],
        stars: Option<u8>,
    ) -> Result<Vec<(u32, Marks)>> {
        if stars.is_some_and(|n| n > MAX_STARS) {
            return Err(Error::Invalid("a game has at most five stars".into()));
        }
        let add: Vec<String> = add.iter().filter_map(|l| clean_label(l)).collect();
        self.change_marks(ids.iter().copied(), |conn, id| {
            for l in remove {
                conn.prepare_cached("DELETE FROM labels WHERE game_id = ?1 AND label = ?2")?
                    .execute(rusqlite::params![id, l])?;
            }
            for l in &add {
                add_label(conn, id, l)?;
            }
            stars.map_or(Ok(()), |n| put_stars(conn, id, n))
        })
    }

    /// Gives each game exactly these marks.
    pub fn set_marks(&mut self, marks: &[(u32, Marks)]) -> Result<Vec<(u32, Marks)>> {
        let to: BTreeMap<u32, &Marks> = marks.iter().map(|(id, m)| (*id, m)).collect();
        self.change_marks(to.keys().copied(), |conn, id| {
            conn.prepare_cached("DELETE FROM labels WHERE game_id = ?1")?
                .execute([id])?;
            for l in to[&id].labels.iter().filter_map(|l| clean_label(l)) {
                add_label(conn, id, &l)?;
            }
            put_stars(conn, id, to[&id].stars)
        })
    }

    /// Every tag in use, in alphabetical order.
    pub fn labels(&self) -> Result<Vec<LabelUse>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT label, game_id FROM labels ORDER BY label")?;
        let mut rows = stmt.query([])?;
        let mut found: Vec<LabelUse> = Vec::new();
        while let Some(r) = rows.next()? {
            if self.is_deleted(r.get(1)?) {
                continue;
            }
            let label: String = r.get(0)?;
            match found.last_mut() {
                Some(l) if l.label.eq_ignore_ascii_case(&label) => l.games += 1,
                _ => found.push(LabelUse { label, games: 1 }),
            }
        }
        Ok(found)
    }

    /// Changes a tag on every game that has it, or takes it off them.
    /// Returns what [`Database::set_marks`] needs to undo it.
    pub fn rename_label(&mut self, from: &str, to: Option<&str>) -> Result<Vec<(u32, Marks)>> {
        let to = match to {
            Some(t) => {
                Some(clean_label(t).ok_or_else(|| Error::Invalid("the tag needs a name".into()))?)
            }
            None => None,
        };
        let ids: Vec<u32> = self
            .conn
            .prepare("SELECT game_id FROM labels WHERE label = ?1 ORDER BY game_id")?
            .query_map([from], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        // Stored as typed, not as spelled before: only capitals may change.
        self.change_marks(ids, |conn, id| {
            conn.prepare_cached("DELETE FROM labels WHERE game_id = ?1 AND label = ?2")?
                .execute(rusqlite::params![id, from])?;
            match &to {
                Some(t) => {
                    conn.prepare_cached(
                        "INSERT OR IGNORE INTO labels (game_id, label) VALUES (?1, ?2)",
                    )?
                    .execute(rusqlite::params![id, t])?;
                    Ok(())
                }
                None => Ok(()),
            }
        })
    }

    /// The games with this tag and at least so many stars, in order.
    pub(crate) fn marked_ids(&self, label: Option<&str>, stars: Option<u8>) -> Result<Vec<u32>> {
        let read = |sql: &str, value: &dyn rusqlite::ToSql| -> Result<Vec<u32>> {
            let mut stmt = self.conn.prepare_cached(sql)?;
            let rows = stmt.query_map([value], |r| r.get(0))?;
            Ok(rows.collect::<std::result::Result<_, _>>()?)
        };
        let labelled = label
            .map(|l| {
                read(
                    "SELECT game_id FROM labels WHERE label = ?1 ORDER BY game_id",
                    &l.trim(),
                )
            })
            .transpose()?;
        let starred = stars
            .map(|n| {
                read(
                    "SELECT game_id FROM stars WHERE stars >= ?1 ORDER BY game_id",
                    &n,
                )
            })
            .transpose()?;
        Ok(match (labelled, starred) {
            (Some(a), Some(b)) => crate::query::intersect(&a, &b),
            (Some(a), None) | (None, Some(a)) => a,
            (None, None) => Vec::new(),
        })
    }

    /// Game `id` as PGN with its marks, so they are kept when the text is
    /// imported into another database.
    pub fn marked_pgn(&self, id: u32) -> Result<String> {
        let pgn = self.game(id)?.to_pgn();
        let marks = marks_of(&self.conn, id)?;
        // A game imported with marks that has none now loses them too.
        if marks.is_empty() && !pgn.contains(LABELS_TAG) && !pgn.contains(STARS_TAG) {
            return Ok(pgn);
        }
        Ok(with_marks(&pgn, &marks))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_one_short_line() {
        assert_eq!(
            clean_label("  Model \n game "),
            Some("Model game".to_owned())
        );
        assert_eq!(clean_label("a;b"), Some("a,b".to_owned()));
        assert_eq!(clean_label(" \t"), None);
        assert_eq!(clean_label(&"é".repeat(60)).unwrap().chars().count(), 40);
        assert_eq!(read_labels("One; Two;;"), ["One", "Two"]);
        assert_eq!(
            (read_stars("4"), read_stars("9"), read_stars("x")),
            (4, 0, 0)
        );
    }

    #[test]
    fn marks_take_the_place_of_older_ones_in_the_text() {
        let m = Marks {
            stars: 3,
            labels: vec!["A \"b\"".into(), "C".into()],
        };
        let text = "[White \"X\"]\n[GameStars \"1\"]\n\n1. e4 {[GameTags \"no\"]} *\n";
        assert_eq!(
            with_marks(text, &m),
            "[White \"X\"]\n[GameTags \"A \\\"b\\\"; C\"]\n[GameStars \"3\"]\n\n1. e4 {[GameTags \"no\"]} *\n"
        );
        assert_eq!(with_marks("1. e4 *", &Marks::default()), "1. e4 *");
    }
}
