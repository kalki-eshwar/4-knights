//! Preparing for a player: what they play, where they do badly, and how
//! far a line of one's own meets their games.

use std::collections::HashMap;

use rusqlite::types::Value;
use sq_rules::{Color, Move, Position};

use crate::clean::{NameUse, fold, name_words};
use crate::db::Database;
use crate::encode::decode_moves;
use crate::error::Result;
use crate::meta::GameResult;

/// Half-moves of each game looked at: openings, not the whole game.
const PREP_PLIES: usize = 30;
/// Weak and strong lines are named by a position at most this deep.
const LINE_PLIES: usize = 16;
/// Fewer games than this say nothing about a line.
const LINE_GAMES: usize = 5;
/// How far from chance a line's results must be to be named, in standard
/// deviations. Many lines are compared, so a little is not enough.
const SURE: f64 = 1.5;
/// How many weak (and strong) lines are given.
const LINES: usize = 6;
/// The games of a position whose numbers are given, latest first.
const GAMES: usize = 100;
/// Names looked at when a search for a player is very short.
const MATCHES: usize = 1500;

/// Whose games, on which side, and since when.
#[derive(Clone, Debug)]
pub struct PlayerGamesOf {
    /// Every spelling of the player's name, exactly as stored.
    pub names: Vec<String>,
    pub side: Color,
    pub year_from: Option<u16>,
}

/// How a player did in some games.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Record {
    pub games: u32,
    pub wins: u32,
    pub draws: u32,
    pub losses: u32,
    pub last_year: u16,
    /// Points a game above (or below) what the ratings promise, compared
    /// with all the player's games on this side: -0.1 is ten points in a
    /// hundred worse than usual.
    pub versus_usual: f64,
}

#[derive(Clone, Debug)]
pub struct PlayerMove {
    pub mv: Move,
    pub san: String,
    pub record: Record,
}

/// What the player's games did from a position.
#[derive(Clone, Debug, Default)]
pub struct PlayerTree {
    pub record: Record,
    /// The most played first.
    pub moves: Vec<PlayerMove>,
    /// The games that reached the position, the latest first.
    pub games: Vec<u32>,
}

/// A line the player does notably well or badly in.
#[derive(Clone, Debug)]
pub struct PlayerLine {
    pub moves: Vec<Move>,
    pub sans: Vec<String>,
    pub record: Record,
}

/// How a line of one's own meets the player's games.
#[derive(Clone, Debug, Default)]
pub struct Meeting {
    /// Half-moves of the line that the player has had on the board.
    pub known: usize,
    /// Games that reached the last of them.
    pub games: u32,
    /// The chance that the player follows the line that far, if the other
    /// side plays it: how often they chose each of its moves.
    pub likely: f64,
    pub record: Record,
    /// Where they usually leave the line: after how many half-moves, their
    /// move, and in how many of the games there.
    pub leaves: Option<(usize, String, u32, u32)>,
}

#[derive(Clone, Debug, Default)]
pub struct PlayerReport {
    pub record: Record,
    pub weak: Vec<PlayerLine>,
    pub strong: Vec<PlayerLine>,
    /// One for each line asked about.
    pub meetings: Vec<Meeting>,
}

/// One of the player's games, as far as the opening.
struct Played {
    id: u32,
    moves: Vec<Move>,
    /// The position before each move, and after the last.
    hashes: Vec<u64>,
    year: u16,
    /// 1, 0.5 or 0 for the player; none without a result.
    points: Option<f64>,
    /// What the ratings promised; none if one is unknown.
    expected: Option<f64>,
}

/// The player's games, and what is usual in them.
struct Games {
    all: Vec<Played>,
    /// Average points, for games without ratings.
    average: f64,
    /// Average of points above what the ratings promise.
    usual: f64,
}

impl Games {
    fn above(&self, g: &Played) -> Option<f64> {
        Some(g.points? - g.expected.unwrap_or(self.average))
    }

    fn record(&self, of: impl IntoIterator<Item = usize>) -> Record {
        let mut r = Record::default();
        let mut above = 0.0;
        for i in of {
            let g = &self.all[i];
            r.games += 1;
            r.last_year = r.last_year.max(g.year);
            match g.points {
                Some(p) if p > 0.9 => r.wins += 1,
                Some(p) if p < 0.1 => r.losses += 1,
                Some(_) => r.draws += 1,
                None => {}
            }
            above += self.above(g).map_or(0.0, |a| a - self.usual);
        }
        let decided = r.wins + r.draws + r.losses;
        if decided > 0 {
            r.versus_usual = above / f64::from(decided);
        }
        r
    }

    /// The games by the positions they had, with the half-move.
    fn by_position(&self, plies: usize) -> HashMap<u64, Vec<(usize, usize)>> {
        let mut at: HashMap<u64, Vec<(usize, usize)>> = HashMap::new();
        for (i, g) in self.all.iter().enumerate() {
            for (ply, &h) in g.hashes.iter().take(plies + 1).enumerate() {
                let here = at.entry(h).or_default();
                // A position repeated in one game counts once.
                if here.last().is_none_or(|&(last, _)| last != i) {
                    here.push((i, ply));
                }
            }
        }
        at
    }
}

impl Database {
    fn games_of(&self, of: &PlayerGamesOf) -> Result<Games> {
        let column = match of.side {
            Color::White => "white",
            Color::Black => "black",
        };
        let names: Vec<String> = of
            .names
            .iter()
            .map(|n| format!("\"{}\"", n.replace('\\', "\\\\").replace('"', "\\\"")))
            .collect();
        let start = Position::startpos().hash();
        let meta = &self.meta;
        let all = self.scan_games(
            &format!(
                "{column} IN (SELECT id FROM players WHERE name IN (SELECT value FROM json_each(?)))
                 AND date >= ?"
            ),
            vec![
                Value::Text(format!("[{}]", names.join(","))),
                Value::Integer(i64::from(of.year_from.unwrap_or(0)) * 10_000),
            ],
            |id, from, bytes| {
                if from.hash() != start {
                    return None;
                }
                let m = meta.get((id as usize).checked_sub(1)?)?;
                let mut moves = Vec::with_capacity(PREP_PLIES);
                let mut hashes = Vec::with_capacity(PREP_PLIES + 1);
                let end = decode_moves(from, bytes, |p, mv| {
                    hashes.push(p.hash());
                    if moves.len() == PREP_PLIES {
                        return false;
                    }
                    moves.push(mv);
                    true
                });
                if moves.is_empty() {
                    return None;
                }
                if hashes.len() == moves.len() {
                    hashes.extend(end.map(|e| e.hash()));
                }
                let white = match m.result {
                    GameResult::WhiteWins => Some(1.0),
                    GameResult::Draw => Some(0.5),
                    GameResult::BlackWins => Some(0.0),
                    GameResult::Unknown => None,
                };
                let (mine, theirs) = match of.side {
                    Color::White => (m.white_elo, m.black_elo),
                    Color::Black => (m.black_elo, m.white_elo),
                };
                Some(Played {
                    id,
                    moves,
                    hashes,
                    year: m.year,
                    points: white.map(|w| match of.side {
                        Color::White => w,
                        Color::Black => 1.0 - w,
                    }),
                    expected: (mine > 0 && theirs > 0).then(|| {
                        1.0 / (1.0 + 10f64.powf((f64::from(theirs) - f64::from(mine)) / 400.0))
                    }),
                })
            },
        )?;
        let mean = |v: Vec<f64>| {
            let n = v.len().max(1) as f64;
            v.into_iter().sum::<f64>() / n
        };
        let average = mean(all.iter().filter_map(|g| g.points).collect());
        let mut games = Games {
            all,
            average,
            usual: 0.0,
        };
        games.usual = mean(games.all.iter().filter_map(|g| games.above(g)).collect());
        Ok(games)
    }

    /// What the player's games did from `pos`.
    pub fn player_tree(&self, of: &PlayerGamesOf, pos: &Position) -> Result<PlayerTree> {
        let games = self.games_of(of)?;
        let hash = pos.hash();
        let mut here = Vec::new();
        let mut next: HashMap<Move, Vec<usize>> = HashMap::new();
        for (i, g) in games.all.iter().enumerate() {
            let Some(ply) = g.hashes.iter().position(|&h| h == hash) else {
                continue;
            };
            here.push(i);
            if let Some(&m) = g.moves.get(ply)
                && pos.is_legal(m)
            {
                next.entry(m).or_default().push(i);
            }
        }
        let mut moves: Vec<PlayerMove> = next
            .into_iter()
            .map(|(mv, of)| PlayerMove {
                mv,
                san: pos.san(mv),
                record: games.record(of),
            })
            .collect();
        moves.sort_by(|a, b| (b.record.games, &a.san).cmp(&(a.record.games, &b.san)));
        let record = games.record(here.iter().copied());
        let mut ids: Vec<(u16, u32)> = here
            .iter()
            .map(|&i| (games.all[i].year, games.all[i].id))
            .collect();
        ids.sort_unstable_by(|a, b| b.cmp(a));
        ids.truncate(GAMES);
        Ok(PlayerTree {
            record,
            moves,
            games: ids.into_iter().map(|(_, id)| id).collect(),
        })
    }

    /// The player's results on this side, the lines they do notably badly
    /// and well in, and how each of `lines` meets their games.
    pub fn player_report(&self, of: &PlayerGamesOf, lines: &[Vec<Move>]) -> Result<PlayerReport> {
        let games = self.games_of(of)?;
        let at = games.by_position(PREP_PLIES);
        let (weak, strong) = notable(&games, &at);
        Ok(PlayerReport {
            record: games.record(0..games.all.len()),
            weak,
            strong,
            meetings: lines
                .iter()
                .map(|l| meeting(&games, &at, l, of.side))
                .collect(),
        })
    }

    /// Players whose name has all the words of `text` (or begins a word
    /// with them), whatever the accents and the order, those with the most
    /// games first. Spellings of one name come together, as one entry.
    pub fn find_players(&self, text: &str, limit: usize) -> Result<Vec<Vec<NameUse>>> {
        let folded = fold(text);
        let wanted: Vec<&str> = folded.split([' ', ',']).filter(|w| !w.is_empty()).collect();
        if wanted.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare("SELECT id, name FROM players")?;
        let mut rows = stmt.query([])?;
        let mut hits: Vec<(i64, String, Vec<String>)> = Vec::new();
        while let Some(r) = rows.next()? {
            let name = r.get_ref(1)?.as_str().unwrap_or_default();
            let words = name_words(name);
            if wanted
                .iter()
                .all(|w| words.iter().any(|x| x.starts_with(w)))
            {
                hits.push((r.get(0)?, name.to_owned(), words));
            }
        }
        // Whole words first, so that a short name is not lost in the cut.
        hits.sort_by_key(|(_, _, words)| {
            wanted
                .iter()
                .filter(|w| !words.iter().any(|x| x == *w))
                .count()
        });
        hits.truncate(MATCHES);
        let mut people: HashMap<String, Vec<NameUse>> = HashMap::new();
        for (id, name, mut words) in hits {
            let used = self.name_use(id, name)?;
            if used.games > 0 {
                words.sort_unstable();
                people.entry(words.join(" ")).or_default().push(used);
            }
        }
        let mut found: Vec<Vec<NameUse>> = people.into_values().collect();
        for p in &mut found {
            p.sort_by(|a, b| (b.games, &a.name).cmp(&(a.games, &b.name)));
        }
        let total = |p: &[NameUse]| p.iter().map(|n| n.games).sum::<u32>();
        found.sort_by(|a, b| (total(b), &a[0].name).cmp(&(total(a), &b[0].name)));
        found.truncate(limit);
        Ok(found)
    }

    fn name_use(&self, player: i64, name: String) -> Result<NameUse> {
        let mut used = NameUse {
            name,
            games: 0,
            years: None,
            avg_elo: None,
        };
        let (mut sum, mut rated) = (0u64, 0u64);
        for (white, sql) in [
            (true, "SELECT id FROM games WHERE white = ?1"),
            (false, "SELECT id FROM games WHERE black = ?1"),
        ] {
            let mut stmt = self.conn.prepare_cached(sql)?;
            let mut rows = stmt.query([player])?;
            while let Some(r) = rows.next()? {
                let id: u32 = r.get(0)?;
                let Some(m) = (id as usize).checked_sub(1).and_then(|i| self.meta.get(i)) else {
                    continue;
                };
                if m.is_deleted() {
                    continue;
                }
                used.games += 1;
                if m.year > 0 {
                    let (lo, hi) = used.years.unwrap_or((m.year, m.year));
                    used.years = Some((lo.min(m.year), hi.max(m.year)));
                }
                let elo = if white { m.white_elo } else { m.black_elo };
                if elo > 0 {
                    sum += u64::from(elo);
                    rated += 1;
                }
            }
        }
        used.avg_elo = (rated > 0).then(|| (sum / rated) as u16);
        Ok(used)
    }
}

type ByPosition = HashMap<u64, Vec<(usize, usize)>>;

/// The lines the player does worst and best in, compared with their usual
/// results. Lines that are mostly the same games are given once.
fn notable(games: &Games, at: &ByPosition) -> (Vec<PlayerLine>, Vec<PlayerLine>) {
    struct Line {
        games: Vec<usize>,
        /// One game that has it, and after how many half-moves.
        shown_by: (usize, usize),
        /// How sure it is that the results are not chance, with the sign
        /// of the difference.
        weight: f64,
    }
    let mut lines: Vec<Line> = at
        .values()
        .filter_map(|here| {
            // The usual way to the position is the shortest.
            let &shown_by = here.iter().min_by_key(|&&(i, ply)| (ply, i))?;
            if !(2..=LINE_PLIES).contains(&shown_by.1) || here.len() == games.all.len() {
                return None;
            }
            let of: Vec<usize> = here.iter().map(|&(i, _)| i).collect();
            let r = games.record(of.iter().copied());
            let decided = f64::from(r.wins + r.draws + r.losses);
            // Results of single games spread by about 0.42 of a point.
            (decided as usize >= LINE_GAMES).then(|| Line {
                games: of,
                shown_by,
                weight: r.versus_usual * decided.sqrt() / 0.42,
            })
        })
        .collect();
    let mut pick = |sign: f64| {
        lines.sort_by(|a, b| {
            (b.weight * sign)
                .total_cmp(&(a.weight * sign))
                // The position later in the line says more.
                .then(b.shown_by.1.cmp(&a.shown_by.1))
                .then(a.shown_by.0.cmp(&b.shown_by.0))
        });
        let mut picked: Vec<&Line> = Vec::new();
        for l in lines.iter().take_while(|l| l.weight * sign >= SURE) {
            let same = |o: &&Line| {
                let both = l
                    .games
                    .iter()
                    .filter(|g| o.games.binary_search(g).is_ok())
                    .count();
                both * 2 >= l.games.len().min(o.games.len())
            };
            if !picked.iter().any(same) {
                picked.push(l);
                if picked.len() == LINES {
                    break;
                }
            }
        }
        picked
            .iter()
            .map(|l| {
                let (game, plies) = l.shown_by;
                let moves = games.all[game].moves[..plies].to_vec();
                let mut pos = Position::startpos();
                let sans = moves
                    .iter()
                    .map(|&m| {
                        let san = pos.san(m);
                        pos.play(m);
                        san
                    })
                    .collect();
                PlayerLine {
                    moves,
                    sans,
                    record: games.record(l.games.iter().copied()),
                }
            })
            .collect()
    };
    (pick(-1.0), pick(1.0))
}

/// How `line`, from the usual start, meets the games of a player who has
/// `side`.
fn meeting(games: &Games, at: &ByPosition, line: &[Move], side: Color) -> Meeting {
    let mut pos = Position::startpos();
    let mut m = Meeting {
        likely: 1.0,
        ..Default::default()
    };
    let none = Vec::new();
    for ply in 0..=line.len().min(PREP_PLIES) {
        let here = at.get(&pos.hash()).unwrap_or(&none);
        if here.is_empty() {
            break;
        }
        m.known = ply;
        m.games = here.len() as u32;
        m.record = games.record(here.iter().map(|&(i, _)| i));
        let Some(&mv) = line.get(ply) else { break };
        if !pos.is_legal(mv) {
            break;
        }
        if pos.turn() == side {
            let mut chosen: HashMap<Move, u32> = HashMap::new();
            for &(i, at) in here {
                if let Some(&x) = games.all[i].moves.get(at) {
                    *chosen.entry(x).or_default() += 1;
                }
            }
            let all: u32 = chosen.values().sum();
            let follow = chosen.get(&mv).copied().unwrap_or(0);
            if m.leaves.is_none()
                && let Some((&x, &n)) = chosen
                    .iter()
                    .max_by_key(|&(x, &n)| (n, *x == mv, std::cmp::Reverse(x.raw())))
                && x != mv
                && pos.is_legal(x)
            {
                m.leaves = Some((ply, pos.san(x), n, all));
            }
            if all > 0 && follow > 0 {
                m.likely *= f64::from(follow) / f64::from(all);
            }
        }
        pos.play(mv);
    }
    m
}
