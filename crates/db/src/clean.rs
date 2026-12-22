//! Tidying a database: games stored twice, and players stored under more
//! than one spelling of their name.

use std::collections::HashMap;

use rusqlite::OptionalExtension;

use crate::db::Database;
use crate::edits::GameDetails;
use crate::error::Result;
use crate::import::fnv1a;
use crate::meta::flags;
use crate::names::normalize_name;

/// Games that are one game, stored more than once.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Duplicates {
    /// The fullest version: with notes, all the moves and the most details.
    pub keep: u32,
    /// The others, which can go. A version with notes of its own is never
    /// among them when the one to keep has notes too, nor one the user gave
    /// tags or stars.
    pub others: Vec<u32>,
}

/// A name in the database, and the games it is on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NameUse {
    pub name: String,
    pub games: u32,
    /// The first and last years of its games, if known.
    pub years: Option<(u16, u16)>,
    pub avg_elo: Option<u16>,
}

/// Names that look like one player's.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SameName {
    /// The spelling to use.
    pub keep: NameUse,
    pub others: Vec<NameUse>,
    /// Only case, accents, punctuation or a missing comma differ. A name
    /// with initials ("Carlsen, M") or the other way round ("Li, Wei" and
    /// "Wei, Li") can be somebody else's.
    pub certain: bool,
}

/// Games to put under one player's name, by the side the player has.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PlayerGames {
    pub name: String,
    pub white: Vec<u32>,
    pub black: Vec<u32>,
}

/// From this many half-moves on, two games of the same players with the
/// same moves in the same year are one game, and a game can be a shorter
/// copy of another. Short games repeat: a drawing line is played often.
const TELLING_PLIES: usize = 40;
/// Ratings further apart than this are not taken for one player's when a
/// name is only an initial.
const SAME_PLAYER_ELO: u16 = 200;

/// What two copies of a game are compared by.
struct Copy {
    id: u32,
    moves: Vec<u8>,
    date: u32,
    round: Option<String>,
    result: u8,
    flags: u8,
    details: usize,
    /// The user gave it tags or stars.
    marked: bool,
}

impl Copy {
    /// The larger is kept.
    fn worth(&self) -> (bool, bool, bool, usize, usize, std::cmp::Reverse<u32>) {
        (
            self.flags & flags::ANNOTATED != 0,
            self.marked,
            self.flags & flags::TRUNCATED == 0,
            self.moves.len(),
            self.details,
            std::cmp::Reverse(self.id),
        )
    }
}

/// Whether two dates (yyyymmdd, unknown parts 0) can be the same day.
fn dates_agree(a: u32, b: u32) -> bool {
    let part = |x: u32, y: u32| x == 0 || y == 0 || x == y;
    part(a / 10_000, b / 10_000) && part(a / 100 % 100, b / 100 % 100) && part(a % 100, b % 100)
}

/// Whether two rounds can be one: "3" and "3.12" can, "3" and "4" cannot.
fn rounds_agree(a: Option<&str>, b: Option<&str>) -> bool {
    let known = |r: Option<&str>| {
        r.map(|r| r.trim().to_owned())
            .filter(|r| !matches!(r.as_str(), "" | "?" | "-"))
    };
    match (known(a), known(b)) {
        (Some(a), Some(b)) => {
            a == b || {
                let head = |r: &str| r.split('.').next().unwrap_or("").to_owned();
                (!a.contains('.') || !b.contains('.')) && head(&a) == head(&b)
            }
        }
        _ => true,
    }
}

fn same_game(a: &Copy, b: &Copy) -> bool {
    let years_agree =
        a.date / 10_000 == 0 || b.date / 10_000 == 0 || a.date / 10_000 == b.date / 10_000;
    let n = a.moves.len().min(b.moves.len());
    if n >= TELLING_PLIES {
        return years_agree && a.moves[..n] == b.moves[..n];
    }
    a.moves == b.moves
        && dates_agree(a.date, b.date)
        && rounds_agree(a.round.as_deref(), b.round.as_deref())
        && (a.result == b.result || a.result == 0 || b.result == 0)
}

/// A name in small letters without accents or punctuation, as words. The
/// comma stays, as the end of the last name.
pub(crate) fn fold(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars().flat_map(char::to_lowercase) {
        match c {
            'à'..='å' | 'ā' | 'ă' | 'ą' => out.push('a'),
            'æ' => out.push_str("ae"),
            'ç' | 'ć' | 'č' | 'ĉ' | 'ċ' => out.push('c'),
            'ď' | 'đ' | 'ð' => out.push('d'),
            'è'..='ë' | 'ē' | 'ė' | 'ę' | 'ě' | 'ə' => out.push('e'),
            'ğ' | 'ģ' | 'ĝ' | 'ġ' => out.push('g'),
            'ì'..='ï' | 'ī' | 'į' | 'ı' => out.push('i'),
            'ķ' => out.push('k'),
            'ł' | 'ļ' | 'ľ' | 'ĺ' => out.push('l'),
            'ñ' | 'ń' | 'ņ' | 'ň' => out.push('n'),
            'ò'..='ö' | 'ø' | 'ō' | 'ő' => out.push('o'),
            'œ' => out.push_str("oe"),
            'ŕ' | 'ř' => out.push('r'),
            'ś' | 'š' | 'ş' | 'ș' => out.push('s'),
            'ß' => out.push_str("ss"),
            'ť' | 'ţ' | 'ț' => out.push('t'),
            'ù'..='ü' | 'ū' | 'ů' | 'ű' | 'ų' => out.push('u'),
            'ý' | 'ÿ' => out.push('y'),
            'ź' | 'ż' | 'ž' => out.push('z'),
            // Left behind by accents written as marks of their own.
            '\u{300}'..='\u{36f}' | '\'' | '’' => {}
            ',' => out.push(','),
            c if c.is_alphanumeric() => out.push(c),
            _ => out.push(' '),
        }
    }
    out
}

const TITLES: [&str; 9] = ["dr", "prof", "gm", "im", "fm", "cm", "wgm", "wim", "wfm"];

/// The last name and the given names of a folded name. Without a comma the
/// last word is the last name.
fn split_name(folded: &str) -> (String, Vec<String>) {
    let words = |s: &str| -> Vec<String> {
        s.split([' ', ','])
            .filter(|w| !w.is_empty() && !TITLES.contains(w))
            .map(str::to_owned)
            .collect()
    };
    match folded.split_once(',') {
        Some((last, given)) => (words(last).join(" "), words(given)),
        None => {
            let mut all = words(folded);
            (all.pop().unwrap_or_default(), all)
        }
    }
}

/// The words of a name, folded, without titles.
pub(crate) fn name_words(name: &str) -> Vec<String> {
    fold(name)
        .split([' ', ','])
        .filter(|w| !w.is_empty() && !TITLES.contains(w))
        .map(str::to_owned)
        .collect()
}

/// Whether one list of given names can be short for the other: "m" for
/// "magnus", "garry" for "garry k". Two full names must be equal, and a
/// name with one more full word is somebody else's ("van", "van huy").
fn short_for(a: &[String], b: &[String]) -> bool {
    let word = |x: &str, y: &str| {
        x == y || (x.len() == 1 && y.starts_with(x)) || (y.len() == 1 && x.starts_with(y))
    };
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    !short.is_empty()
        && short.iter().zip(long).all(|(x, y)| word(x, y))
        && (short.iter().all(|w| w.len() == 1) || long[short.len()..].iter().all(|w| w.len() == 1))
}

fn initials_only(given: &[String]) -> bool {
    given.iter().all(|w| w.len() == 1)
}

impl Database {
    /// The players of every game, by number: (white, black).
    fn players_of_games(&self) -> Result<Vec<(i64, i64)>> {
        let mut of = vec![(0i64, 0i64); self.meta.len()];
        // Each is answered by the index on the column alone.
        for (white, sql) in [
            (true, "SELECT id, white FROM games"),
            (false, "SELECT id, black FROM games"),
        ] {
            let mut stmt = self.conn.prepare(sql)?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let (id, player): (u32, i64) = (r.get(0)?, r.get(1)?);
                if let Some(g) = of.get_mut(id as usize - 1) {
                    if white {
                        g.0 = player;
                    } else {
                        g.1 = player;
                    }
                }
            }
        }
        Ok(of)
    }

    fn player_names(&self) -> Result<HashMap<i64, String>> {
        let mut stmt = self.conn.prepare("SELECT id, name FROM players")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The games stored more than once: the same players (going by their
    /// last names) and the same moves, or the first moves of the same game,
    /// at a time that can be the same.
    pub fn duplicates(&self) -> Result<Vec<Duplicates>> {
        let last: HashMap<i64, u64> = self
            .player_names()?
            .into_iter()
            .map(|(id, n)| (id, fnv1a(&[split_name(&fold(&n)).0.as_bytes()])))
            .collect();
        let players = self.players_of_games()?;
        let mut keys = self.scan_games("1", Vec::new(), |id, start, moves| {
            let (white, black) = players.get((id as usize).checked_sub(1)?)?;
            let key = fnv1a(&[
                &last.get(white)?.to_le_bytes(),
                &last.get(black)?.to_le_bytes(),
                &start.hash().to_le_bytes(),
                &moves[..moves.len().min(TELLING_PLIES)],
            ]);
            (!moves.is_empty()).then_some((key, id))
        })?;
        keys.sort_unstable();
        let mut found = Vec::new();
        for same in keys.chunk_by(|a, b| a.0 == b.0).filter(|s| s.len() > 1) {
            let mut copies = Vec::with_capacity(same.len());
            for &(_, id) in same {
                copies.extend(self.copy_of(id)?);
            }
            // The best first, so that each group forms around the one to keep.
            copies.sort_by_key(|c| std::cmp::Reverse(c.worth()));
            let mut groups: Vec<Vec<Copy>> = Vec::new();
            for c in copies {
                match groups
                    .iter_mut()
                    .find(|g| g.iter().all(|o| same_game(o, &c)))
                {
                    Some(g) => g.push(c),
                    None => groups.push(vec![c]),
                }
            }
            for g in groups {
                let noted = g[0].flags & flags::ANNOTATED != 0;
                let mut others: Vec<u32> = g[1..]
                    .iter()
                    .filter(|c| !c.marked && (!noted || c.flags & flags::ANNOTATED == 0))
                    .map(|c| c.id)
                    .collect();
                others.sort_unstable();
                if !others.is_empty() {
                    found.push(Duplicates {
                        keep: g[0].id,
                        others,
                    });
                }
            }
        }
        found.sort_by_key(|d| d.keep);
        Ok(found)
    }

    fn copy_of(&self, id: u32) -> Result<Option<Copy>> {
        Ok(self
            .conn
            .prepare_cached(
                "SELECT moves, date, round, result, flags,
                        (white_elo IS NOT NULL) + (black_elo IS NOT NULL) + (eco IS NOT NULL)
                        + (round IS NOT NULL) + (extra_tags IS NOT NULL) + (result > 0)
                        + (date > 0) + (date % 10000 > 0) + (date % 100 > 0),
                        EXISTS(SELECT 1 FROM labels WHERE game_id = ?1)
                        OR EXISTS(SELECT 1 FROM stars WHERE game_id = ?1)
                 FROM games WHERE id = ?1",
            )?
            .query_row([id], |r| {
                Ok(Copy {
                    id,
                    moves: r.get(0)?,
                    date: r.get(1)?,
                    round: r.get(2)?,
                    result: r.get(3)?,
                    flags: r.get(4)?,
                    details: r.get::<_, u32>(5)? as usize,
                    marked: r.get(6)?,
                })
            })
            .optional()?)
    }

    /// Players who seem to be stored under several names, those with the
    /// most games first.
    pub fn similar_names(&self) -> Result<Vec<SameName>> {
        #[derive(Default)]
        struct Tally {
            games: u32,
            years: Option<(u16, u16)>,
            elo_sum: u64,
            rated: u32,
        }
        let mut tally: HashMap<i64, Tally> = HashMap::new();
        for ((white, black), m) in self.players_of_games()?.into_iter().zip(&self.meta) {
            if m.is_deleted() {
                continue;
            }
            for (player, elo) in [(white, m.white_elo), (black, m.black_elo)] {
                let t = tally.entry(player).or_default();
                t.games += 1;
                if m.year > 0 {
                    let (lo, hi) = t.years.unwrap_or((m.year, m.year));
                    t.years = Some((lo.min(m.year), hi.max(m.year)));
                }
                if elo > 0 {
                    t.elo_sum += u64::from(elo);
                    t.rated += 1;
                }
            }
        }
        struct Player {
            of: NameUse,
            last: String,
            given: Vec<String>,
        }
        // Every spelling of the same words, then those by last name.
        let mut spelled: HashMap<String, Vec<Player>> = HashMap::new();
        for (id, name) in self.player_names()? {
            let Some(t) = tally.get(&id) else { continue };
            let folded = fold(&name);
            let (last, given) = split_name(&folded);
            if last.is_empty() {
                continue;
            }
            let mut words: Vec<&str> = last
                .split(' ')
                .chain(given.iter().map(String::as_str))
                .collect();
            words.sort_unstable();
            let of = NameUse {
                name,
                games: t.games,
                years: t.years,
                avg_elo: (t.rated > 0).then(|| (t.elo_sum / u64::from(t.rated)) as u16),
            };
            spelled
                .entry(words.join(" "))
                .or_default()
                .push(Player { of, last, given });
        }
        let mut found = Vec::new();
        let mut by_last: HashMap<String, Vec<Player>> = HashMap::new();
        for mut same in spelled.into_values() {
            // "Last, First" is the usual form in PGN.
            same.sort_by(|a, b| {
                (b.of.name.contains(','), b.of.games, &a.of.name).cmp(&(
                    a.of.name.contains(','),
                    a.of.games,
                    &b.of.name,
                ))
            });
            // "Li, Wei" and "Wei, Li" are two people as often as one.
            let mut lasts = same
                .iter()
                .filter(|p| p.of.name.contains(','))
                .map(|p| &p.last);
            let first = lasts.next();
            let elos = || same.iter().filter_map(|p| p.of.avg_elo);
            let certain = lasts.all(|l| Some(l) == first)
                && elos().max().unwrap_or(0) - elos().min().unwrap_or(0) <= SAME_PLAYER_ELO;
            let mut same = same.into_iter();
            let best = same.next().expect("never empty");
            let others: Vec<NameUse> = same.map(|p| p.of).collect();
            if !others.is_empty() {
                found.push(SameName {
                    keep: best.of.clone(),
                    others,
                    certain,
                });
            }
            if best.of.name.contains(',') && !best.given.is_empty() {
                by_last.entry(best.last.clone()).or_default().push(best);
            }
        }
        for family in by_last.into_values() {
            let near = |a: &Player, b: &Player| match (a.of.avg_elo, b.of.avg_elo) {
                (Some(x), Some(y)) => x.abs_diff(y) <= SAME_PLAYER_ELO,
                _ => true,
            };
            // Each shorter form goes to the one longer name it can stand
            // for; with two, nobody can tell which.
            let mut short: HashMap<usize, Vec<usize>> = HashMap::new();
            for (i, p) in family.iter().enumerate() {
                let size = |g: &[String]| g.iter().map(String::len).sum::<usize>();
                let mut longer = (0..family.len()).filter(|&j| {
                    let q = &family[j];
                    j != i && size(&q.given) > size(&p.given) && short_for(&p.given, &q.given)
                });
                if let (Some(j), None) = (longer.next(), longer.next())
                    && !initials_only(&family[j].given)
                    && near(p, &family[j])
                {
                    short.entry(j).or_default().push(i);
                }
            }
            for (j, mut others) in short {
                others.sort_by_key(|&i| std::cmp::Reverse(family[i].of.games));
                found.push(SameName {
                    keep: family[j].of.clone(),
                    others: others.into_iter().map(|i| family[i].of.clone()).collect(),
                    certain: false,
                });
            }
        }
        let games = |s: &SameName| s.others.iter().map(|o| o.games).sum::<u32>();
        found.sort_by(|a, b| {
            (b.certain, games(b), &a.keep.name).cmp(&(a.certain, games(a), &b.keep.name))
        });
        Ok(found)
    }

    /// Puts the games of the player called by the first name of each pair
    /// under the second, all at once, and returns what
    /// [`Database::set_players`] needs to put them back.
    pub fn rename_players(&mut self, names: &[(String, String)]) -> Result<Vec<PlayerGames>> {
        let mut before = Vec::new();
        let mut after = Vec::new();
        for (from, to) in names {
            let to = normalize_name(to);
            if *from == to {
                continue;
            }
            let ids = |column: &str| -> Result<Vec<u32>> {
                let mut stmt = self.conn.prepare_cached(&format!(
                    "SELECT id FROM games WHERE {column} = (SELECT id FROM players WHERE name = ?1)
                     AND flags & {} = 0 ORDER BY id",
                    flags::DELETED
                ))?;
                let rows = stmt.query_map([from], |r| r.get(0))?;
                Ok(rows.collect::<std::result::Result<_, _>>()?)
            };
            let old = PlayerGames {
                name: from.clone(),
                white: ids("white")?,
                black: ids("black")?,
            };
            after.push(PlayerGames {
                name: to,
                ..old.clone()
            });
            before.push(old);
        }
        let changed = self.set_players(&after)?;
        for b in &mut before {
            b.white.retain(|id| changed.binary_search(id).is_ok());
            b.black.retain(|id| changed.binary_search(id).is_ok());
        }
        before.retain(|b| !b.white.is_empty() || !b.black.is_empty());
        Ok(before)
    }

    /// Changes who played the games given, all at once. Returns the games
    /// changed, in order; one that cannot be read stays as it was.
    pub fn set_players(&mut self, players: &[PlayerGames]) -> Result<Vec<u32>> {
        let mut names: std::collections::BTreeMap<u32, (Option<&str>, Option<&str>)> =
            Default::default();
        for p in players {
            for &id in &p.white {
                names.entry(id).or_default().0 = Some(&p.name);
            }
            for &id in &p.black {
                names.entry(id).or_default().1 = Some(&p.name);
            }
        }
        let mut new = Vec::with_capacity(names.len());
        for (id, (white, black)) in names {
            let Ok(old) = self.game(id) else { continue };
            let details = GameDetails {
                white: white.unwrap_or(&old.white).to_owned(),
                black: black.unwrap_or(&old.black).to_owned(),
                white_elo: old.white_elo,
                black_elo: old.black_elo,
                event: old.event.clone(),
                site: old.site.clone(),
                date: old.date_string(),
                round: old.round.clone(),
                result: old.result,
                eco: old.eco.clone(),
            };
            if let Ok(p) = Database::with_details(&old, details) {
                new.push((id, p));
            }
        }
        self.replace_details(new)
    }
}

#[cfg(test)]
mod tests {
    use super::{dates_agree, fold, rounds_agree, short_for, split_name};

    #[test]
    fn names_are_compared_without_accents_or_titles() {
        let parts = |n: &str| split_name(&fold(n));
        assert_eq!(
            parts("Müller, Karsten Dr."),
            ("muller".into(), vec!["karsten".into()])
        );
        assert_eq!(parts("O’Kelly, A."), ("okelly".into(), vec!["a".into()]));
        assert_eq!(
            parts("Magnus Carlsen"),
            ("carlsen".into(), vec!["magnus".into()])
        );
        assert_eq!(parts("Van Foreest, J").0, "van foreest");
        let short = |a: &str, b: &str| short_for(&parts(a).1, &parts(b).1);
        assert!(short("Carlsen, M", "Carlsen, Magnus"));
        assert!(short("Kasparov, G", "Kasparov, Garry K"));
        assert!(short("Kasparov, Garry", "Kasparov, Garry K"));
        assert!(!short("Nguyen, Van", "Nguyen, Van Huy"));
        assert!(!short("Smith, John", "Smith, James"));
    }

    #[test]
    fn unknown_dates_and_rounds_agree_with_any() {
        assert!(dates_agree(20_210_304, 20_210_000));
        assert!(!dates_agree(20_210_304, 20_210_305));
        assert!(rounds_agree(Some("3"), Some("3.12")));
        assert!(rounds_agree(Some("?"), Some("4")));
        assert!(!rounds_agree(Some("3.1"), Some("3.2")));
        assert!(!rounds_agree(Some("3"), Some("4")));
    }
}
