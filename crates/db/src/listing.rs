//! The names in a database as lists to browse: every player, tournament or
//! place, with the number of games, and correcting the names of the last
//! two (players are in `clean`).

use std::collections::HashMap;

use crate::clean::NameUse;
use crate::db::Database;
use crate::edits::GameDetails;
use crate::error::{Error, Result};
use crate::meta::flags;
use crate::names::normalize_name;

/// The names a game carries.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum NameKind {
    Player,
    Event,
    Site,
}

/// Games that carry a name (for an event or a place).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NamedGames {
    pub name: String,
    pub ids: Vec<u32>,
}

#[derive(Default)]
struct Tally {
    games: u32,
    years: Option<(u16, u16)>,
    elo_sum: u64,
    rated: u32,
}

impl Tally {
    fn add(&mut self, year: u16, elos: &[u16]) {
        self.games += 1;
        if year > 0 {
            let (lo, hi) = self.years.unwrap_or((year, year));
            self.years = Some((lo.min(year), hi.max(year)));
        }
        for &e in elos.iter().filter(|&&e| e > 0) {
            self.elo_sum += u64::from(e);
            self.rated += 1;
        }
    }
}

impl Database {
    /// Every name of a kind that is on a game, in no particular order. The
    /// rating is the player's average, or that of the event's players.
    /// "?" stands for no name and is left out.
    pub fn names(&self, kind: NameKind) -> Result<Vec<NameUse>> {
        let mut tally: HashMap<i64, Tally> = HashMap::new();
        let mut each = |column: &str, elos: fn(&crate::meta::GameMeta) -> [u16; 2]| -> Result<()> {
            // Answered by the index on the column alone.
            let mut stmt = self
                .conn
                .prepare(&format!("SELECT id, {column} FROM games"))?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let id: u32 = r.get(0)?;
                if let Some(m) = self.meta.get(id as usize - 1).filter(|m| !m.is_deleted()) {
                    tally.entry(r.get(1)?).or_default().add(m.year, &elos(m));
                }
            }
            Ok(())
        };
        let table = match kind {
            NameKind::Player => {
                each("white", |m| [m.white_elo, 0])?;
                each("black", |m| [m.black_elo, 0])?;
                "players"
            }
            NameKind::Event => {
                each("event", |m| [m.white_elo, m.black_elo])?;
                "events"
            }
            NameKind::Site => {
                each("site", |m| [m.white_elo, m.black_elo])?;
                "sites"
            }
        };
        let mut stmt = self
            .conn
            .prepare(&format!("SELECT id, name FROM {table}"))?;
        let mut rows = stmt.query([])?;
        let mut found = Vec::with_capacity(tally.len());
        while let Some(r) = rows.next()? {
            let Some(t) = tally.get(&r.get(0)?) else {
                continue;
            };
            let name: String = r.get(1)?;
            if name == "?" {
                continue;
            }
            found.push(NameUse {
                name,
                games: t.games,
                years: t.years,
                avg_elo: (t.rated > 0).then(|| (t.elo_sum / u64::from(t.rated)) as u16),
            });
        }
        Ok(found)
    }

    /// Gives the games of the event or place called by the first name of
    /// each pair the second, all at once, and returns what
    /// [`Database::set_named`] needs to put them back.
    pub fn rename_named(
        &mut self,
        kind: NameKind,
        names: &[(String, String)],
    ) -> Result<Vec<NamedGames>> {
        let (column, table) = match kind {
            NameKind::Event => ("event", "events"),
            NameKind::Site => ("site", "sites"),
            NameKind::Player => {
                return Err(Error::Invalid("players are renamed by side".into()));
            }
        };
        let (mut before, mut after) = (Vec::new(), Vec::new());
        for (from, to) in names {
            let to = normalize_name(to);
            if *from == to {
                continue;
            }
            let ids: Vec<u32> = self
                .conn
                .prepare_cached(&format!(
                    "SELECT id FROM games WHERE {column} = (SELECT id FROM {table} WHERE name = ?1)
                     AND flags & {} = 0 ORDER BY id",
                    flags::DELETED
                ))?
                .query_map([from], |r| r.get(0))?
                .collect::<std::result::Result<_, _>>()?;
            after.push(NamedGames {
                name: to,
                ids: ids.clone(),
            });
            before.push(NamedGames {
                name: from.clone(),
                ids,
            });
        }
        let changed = self.set_named(kind, &after)?;
        for b in &mut before {
            b.ids.retain(|id| changed.binary_search(id).is_ok());
        }
        before.retain(|b| !b.ids.is_empty());
        Ok(before)
    }

    /// Changes the event or place of the games given, all at once. Returns
    /// the games changed, in order; one that cannot be read stays as it was.
    pub fn set_named(&mut self, kind: NameKind, named: &[NamedGames]) -> Result<Vec<u32>> {
        if kind == NameKind::Player {
            return Err(Error::Invalid("players are renamed by side".into()));
        }
        let to: std::collections::BTreeMap<u32, &str> = named
            .iter()
            .flat_map(|n| n.ids.iter().map(|&id| (id, n.name.as_str())))
            .collect();
        let mut new = Vec::with_capacity(to.len());
        for (id, name) in to {
            let Ok(old) = self.game(id) else { continue };
            let mut details = GameDetails {
                white: old.white.clone(),
                black: old.black.clone(),
                white_elo: old.white_elo,
                black_elo: old.black_elo,
                event: old.event.clone(),
                site: old.site.clone(),
                date: old.date_string(),
                round: old.round.clone(),
                result: old.result,
                eco: old.eco.clone(),
            };
            match kind {
                NameKind::Event => details.event = name.to_owned(),
                _ => details.site = name.to_owned(),
            }
            if let Ok(p) = Database::with_details(&old, details) {
                new.push((id, p));
            }
        }
        self.replace_details(new)
    }
}
