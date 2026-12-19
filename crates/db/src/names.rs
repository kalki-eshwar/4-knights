//! Name clean-up and interning of player, event and site names.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension};

use crate::error::Result;

/// Collapses whitespace and writes "Last,First" as "Last, First". Empty or
/// missing names become "?".
pub fn normalize_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 1);
    for word in raw.split_whitespace() {
        if !out.is_empty() && !out.ends_with(',') && !word.starts_with(',') {
            out.push(' ');
        }
        out.push_str(word);
    }
    // "A,B" or "A ,B" -> "A, B"
    let mut fixed = String::with_capacity(out.len() + 2);
    let mut chars = out.chars().peekable();
    while let Some(c) = chars.next() {
        if c == ' ' && chars.peek() == Some(&',') {
            continue;
        }
        fixed.push(c);
        if c == ',' && chars.peek().is_some_and(|n| *n != ' ') {
            fixed.push(' ');
        }
    }
    if fixed.is_empty() || fixed == "-" {
        "?".to_owned()
    } else {
        fixed
    }
}

/// Names remembered per table; past this the memory is cleared and names
/// are looked up again (through the table's index on `name`). Real
/// collections have millions of names, and loading them all for every
/// import would take memory and time that grow with the database.
const CACHED_NAMES: usize = 100_000;

/// Maps names to row ids of one name table, inserting new names.
pub(crate) struct Interner {
    table: &'static str,
    /// Names seen recently. Ids never change, so an entry stays right even
    /// when another program adds names.
    ids: HashMap<String, i64>,
    /// Names inserted in the transaction still open: forgotten if it
    /// rolls back, since their ids then do not exist.
    pending: Vec<String>,
}

impl Interner {
    pub fn new(table: &'static str) -> Interner {
        Interner {
            table,
            ids: HashMap::new(),
            pending: Vec::new(),
        }
    }

    pub fn id(&mut self, conn: &Connection, name: &str) -> Result<i64> {
        if let Some(&id) = self.ids.get(name) {
            return Ok(id);
        }
        let stored = conn
            .prepare_cached(&format!("SELECT id FROM {} WHERE name = ?1", self.table))?
            .query_row([name], |r| r.get::<_, i64>(0))
            .optional()?;
        let id = match stored {
            Some(id) => id,
            None => {
                conn.prepare_cached(&format!("INSERT INTO {} (name) VALUES (?1)", self.table))?
                    .execute([name])?;
                self.pending.push(name.to_owned());
                conn.last_insert_rowid()
            }
        };
        if self.ids.len() >= CACHED_NAMES {
            self.ids.clear();
        }
        self.ids.insert(name.to_owned(), id);
        Ok(id)
    }

    /// The transaction committed: new names are real now.
    pub fn committed(&mut self) {
        self.pending.clear();
    }

    /// The transaction rolled back: forget the names it inserted.
    pub fn rolled_back(&mut self) {
        for name in self.pending.drain(..) {
            self.ids.remove(&name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Interner, normalize_name};
    use rusqlite::Connection;

    #[test]
    fn rolled_back_names_are_forgotten() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE players (id INTEGER PRIMARY KEY, name TEXT UNIQUE)")
            .unwrap();
        let mut names = Interner::new("players");
        {
            let tx = conn.transaction().unwrap();
            names.id(&tx, "Carlsen, Magnus").unwrap();
            // Dropped without commit: rolled back.
        }
        names.rolled_back();
        let tx = conn.transaction().unwrap();
        let id = names.id(&tx, "Carlsen, Magnus").unwrap();
        tx.commit().unwrap();
        names.committed();
        let stored: i64 = conn
            .query_row(
                "SELECT id FROM players WHERE name = 'Carlsen, Magnus'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(id, stored);
    }

    #[test]
    fn normalizes() {
        assert_eq!(normalize_name("  Carlsen,Magnus "), "Carlsen, Magnus");
        assert_eq!(normalize_name("Carlsen ,  Magnus"), "Carlsen, Magnus");
        assert_eq!(normalize_name("Kasparov,  G."), "Kasparov, G.");
        assert_eq!(normalize_name(""), "?");
        assert_eq!(normalize_name("Anand  Viswanathan"), "Anand Viswanathan");
    }
}
