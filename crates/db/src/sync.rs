//! Keeping the games of a database the same on several devices.
//!
//! A game is known by a fingerprint of its text (details, moves, notes and
//! marks), which is the same everywhere; its number is not. A changed game
//! is another game to this: the old text goes and the new one comes.

use std::collections::{HashMap, HashSet};

use sha2::{Digest, Sha256};

use crate::db::Database;
use crate::error::Result;
use crate::import::{ImportOptions, prepare_one};

/// What came of [`Database::sync_apply`]. Numbers are places in `add`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Applied {
    /// Stored, with the fingerprint the game has here: reading a text and
    /// writing it again can lay it out differently.
    pub added: Vec<(usize, String)>,
    /// Left out, as the same game with more in it is here already.
    pub covered: Vec<usize>,
    /// Not a game that can be read.
    pub failed: Vec<usize>,
    /// Games deleted.
    pub removed: usize,
}

/// The fingerprints of a database's games as they were at a stamp. Making them
/// means reading every game, so they are kept while the database is open, and
/// can be handed on to the next time it is ([`Database::take_prints`]).
#[derive(Default)]
pub struct Prints {
    last: u32,
    edits: i64,
    marks: i64,
    list: Vec<(u32, String)>,
}

/// The fingerprint of a game's text.
pub fn fingerprint(pgn: &str) -> String {
    Sha256::digest(pgn.trim().as_bytes())[..10]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Which of two bare versions of one game is kept: the one that says more,
/// and between equals the same one on every device.
fn says_more(a: &str, b: &str) -> bool {
    let (a, b) = (a.trim(), b.trim());
    (a.len(), a) > (b.len(), b)
}

impl Database {
    /// Changes whenever [`Database::sync_list`] might.
    pub fn sync_stamp(&self) -> Result<String> {
        Ok(format!(
            "{}-{}-{}",
            self.last_game_id(),
            self.edits,
            self.marks_revision()?
        ))
    }

    /// The number and fingerprint of every game.
    pub fn sync_list(&self) -> Result<Vec<(u32, String)>> {
        let (last, marks) = (self.last_game_id(), self.marks_revision()?);
        let mut kept = self.prints.lock().unwrap_or_else(|e| e.into_inner());
        // Games that were only added leave the others as they were.
        if kept.edits != self.edits || kept.marks != marks || kept.last > last {
            *kept = Prints {
                edits: self.edits,
                marks,
                ..Prints::default()
            };
        }
        for id in kept.last + 1..=last {
            if !self.meta[id as usize - 1].is_deleted() {
                let print = fingerprint(&self.marked_pgn(id)?);
                kept.list.push((id, print));
            }
            kept.last = id;
        }
        Ok(kept.list.clone())
    }

    /// What it has read of its games so far.
    pub fn take_prints(&mut self) -> Prints {
        std::mem::take(self.prints.get_mut().unwrap_or_else(|e| e.into_inner()))
    }

    /// Takes over what was read when it was open before. Nothing is lost when
    /// another database is in its folder by now: a few games are compared.
    pub fn give_prints(&mut self, prints: Prints) -> Result<()> {
        let list = &prints.list;
        let last = self.last_game_id();
        for i in [0, list.len() / 2, list.len().saturating_sub(1)] {
            let Some((id, print)) = list.get(i) else {
                return Ok(());
            };
            if *id > last || fingerprint(&self.marked_pgn(*id)?) != *print {
                return Ok(());
            }
        }
        *self.prints.get_mut().unwrap_or_else(|e| e.into_inner()) = prints;
        Ok(())
    }

    /// What `sync_list` says from now on, after a change that is known.
    fn keep_prints(&self, list: Vec<(u32, String)>) -> Result<()> {
        *self.prints.lock().unwrap_or_else(|e| e.into_inner()) = Prints {
            last: self.last_game_id(),
            edits: self.edits,
            marks: self.marks_revision()?,
            list,
        };
        Ok(())
    }

    /// Takes over what changed on another device: deletes the games with the
    /// fingerprints `remove` (they can be brought back, as any deleted game)
    /// and stores the texts `add`.
    ///
    /// The same moves by the same players may be here already, from another
    /// source or with notes made here. A version without notes gives way to
    /// one with them; two that both have notes are both kept.
    pub fn sync_apply(&mut self, remove: &[String], add: &[String]) -> Result<Applied> {
        let mut out = Applied::default();
        let here = self.sync_list()?;
        let remove: HashSet<&str> = remove.iter().map(String::as_str).collect();
        let mut gone: Vec<u32> = here
            .iter()
            .filter(|(_, print)| remove.contains(print.as_str()))
            .map(|(id, _)| *id)
            .collect();
        let known: HashSet<&str> = here
            .iter()
            .map(|(_, print)| print.as_str())
            .filter(|p| !remove.contains(p))
            .collect();

        // Bare versions about to be stored, by game, and which games come
        // with notes.
        let mut bare: HashMap<i64, usize> = HashMap::new();
        let mut noted: HashSet<i64> = HashSet::new();
        let mut texts: Vec<Option<&str>> = vec![None; add.len()];
        let mut given = HashSet::new();
        let mut read = Vec::with_capacity(add.len());
        for (i, text) in add.iter().enumerate() {
            let print = fingerprint(text);
            if known.contains(print.as_str()) || !given.insert(print) {
                read.push(None);
                continue;
            }
            let Some(p) = prepare_one(text) else {
                out.failed.push(i);
                read.push(None);
                continue;
            };
            let plain = p.annotated_pgn.is_none() && p.marks.is_empty();
            if !plain {
                noted.insert(p.dedup_key as i64);
            }
            read.push(Some((p.dedup_key as i64, plain)));
        }
        for (i, read) in read.iter().enumerate() {
            let &Some((key, plain)) = read else {
                continue;
            };
            let mut covered = plain && noted.contains(&key);
            for id in self.same_game(key)? {
                if gone.contains(&id) || covered {
                    continue;
                }
                let theirs = self.marked_pgn(id)?;
                let theirs_plain = prepare_one(&theirs)
                    .is_none_or(|p| p.annotated_pgn.is_none() && p.marks.is_empty());
                if theirs_plain && (!plain || says_more(&add[i], &theirs)) {
                    gone.push(id);
                } else if plain {
                    covered = true;
                }
            }
            if plain
                && !covered
                && let Some(&other) = bare.get(&key)
            {
                if says_more(&add[i], &add[other]) {
                    texts[other] = None;
                    out.covered.push(other);
                } else {
                    covered = true;
                }
            }
            if covered {
                out.covered.push(i);
                continue;
            }
            if plain {
                bare.insert(key, i);
            }
            texts[i] = Some(&add[i]);
        }

        let mut now = here.clone();
        // Stored first: if that fails, nothing has been deleted.
        let (mut joined, mut order) = (String::new(), Vec::new());
        for (i, text) in texts.iter().enumerate() {
            if let Some(text) = text {
                joined.push_str(text.trim());
                joined.push_str("\n\n");
                order.push(i);
            }
        }
        if !order.is_empty() {
            let first = self.last_game_id() + 1;
            let options = ImportOptions {
                skip_duplicates: false,
                ..ImportOptions::default()
            };
            self.import_pgn_bytes(joined.as_bytes(), &options, &mut |_| {})?;
            for (id, i) in (first..=self.last_game_id()).zip(order) {
                let print = fingerprint(&self.marked_pgn(id)?);
                now.push((id, print.clone()));
                out.added.push((i, print));
            }
        }
        out.removed = self.delete_games(&gone)?.len();
        if !gone.is_empty() {
            let gone: HashSet<u32> = gone.into_iter().collect();
            now.retain(|(id, _)| !gone.contains(id));
        }
        self.keep_prints(now)?;
        out.covered.sort_unstable();
        Ok(out)
    }

    fn same_game(&self, key: i64) -> Result<Vec<u32>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT id FROM games WHERE dedup_key = ?1 AND flags & ?2 = 0")?;
        let ids = stmt
            .query_map([key, i64::from(crate::meta::flags::DELETED)], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        Ok(ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(std::path::PathBuf, Database);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn database(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("sq-sync-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = Database::open(&dir).unwrap();
        Temp(dir, db)
    }

    fn prints(db: &Database) -> HashSet<String> {
        db.sync_list()
            .unwrap()
            .into_iter()
            .map(|(_, p)| p)
            .collect()
    }

    fn texts(db: &Database) -> Vec<String> {
        let ids = db.sync_list().unwrap();
        ids.iter()
            .map(|(id, _)| db.marked_pgn(*id).unwrap())
            .collect()
    }

    const PLAIN: &str = "[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 1-0";
    const NOTED: &str =
        "[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 {solid} 2. Nf3 (2. f4) 1-0";
    const ODD: &str = "[Event \"Caf\u{e9} \\\"Open\\\"\"]\n[Site \"x\"]\n[Date \"2024.??.??\"]\n[Round \"3\"]\n[White \"\u{c9}mile\"]\n[Black \"?\"]\n[Result \"*\"]\n[WhiteElo \"2100\"]\n[TimeControl \"180+2\"]\n[GameTags \"One; Two\"]\n[GameStars \"4\"]\n\n1.d4  d5 { [%clk 0:03:00] a  b\nc } 2. c4 $1 (2. Nf3 (2. g3) 2... Nf6) *";
    const FROM: &str = "[White \"S\"]\n[Black \"T\"]\n[SetUp \"1\"]\n[FEN \"8/8/8/8/8/4k3/4p3/4K3 b - - 0 1\"]\n[Result \"1/2-1/2\"]\n\n1... Kd3 1/2-1/2";

    #[test]
    fn a_game_keeps_its_fingerprint_from_device_to_device() {
        let (mut a, mut b, mut c) = (database("a"), database("b"), database("c"));
        let all: Vec<String> = [PLAIN, ODD, FROM].map(String::from).to_vec();
        a.1.sync_apply(&[], &all).unwrap();
        b.1.sync_apply(&[], &texts(&a.1)).unwrap();
        c.1.sync_apply(&[], &texts(&b.1)).unwrap();
        assert_eq!(prints(&a.1).len(), 3);
        assert_eq!(prints(&a.1), prints(&b.1));
        assert_eq!(prints(&b.1), prints(&c.1));
        assert!(
            texts(&c.1)
                .iter()
                .any(|t| t.contains("[GameTags \"One; Two\"]"))
        );
        // Nothing is stored twice.
        let again = b.1.sync_apply(&[], &texts(&a.1)).unwrap();
        assert_eq!(again, Applied::default());
    }

    #[test]
    fn notes_win_over_a_bare_game_on_both_devices() {
        let (mut a, mut b) = (database("bare"), database("noted"));
        a.1.sync_apply(&[], &[PLAIN.into()]).unwrap();
        b.1.sync_apply(&[], &[NOTED.into()]).unwrap();
        let (bare, noted) = (texts(&a.1), texts(&b.1));
        assert_eq!(b.1.sync_apply(&[], &bare).unwrap().covered, [0]);
        let r = a.1.sync_apply(&[], &noted).unwrap();
        assert_eq!((r.added.len(), r.removed), (1, 1));
        assert_eq!(prints(&a.1), prints(&b.1));
        // Both at once, in either order.
        for (i, both) in [[PLAIN, NOTED], [NOTED, PLAIN]].iter().enumerate() {
            let mut d = database(&format!("both{i}"));
            d.1.sync_apply(&[], &both.map(String::from)).unwrap();
            assert_eq!(prints(&d.1), prints(&b.1));
        }
    }

    #[test]
    fn notes_made_on_two_devices_are_both_kept() {
        let mut a = database("two");
        a.1.sync_apply(&[], &[NOTED.into()]).unwrap();
        let other = NOTED.replace("solid", "dubious");
        let r = a.1.sync_apply(&[], &[other]).unwrap();
        assert_eq!((r.added.len(), r.removed), (1, 0));
        assert_eq!(prints(&a.1).len(), 2);
    }

    #[test]
    fn a_change_replaces_the_game_and_a_deletion_can_be_undone() {
        let mut a = database("change");
        a.1.sync_apply(&[], &[NOTED.into(), FROM.into()]).unwrap();
        let old = fingerprint(&texts(&a.1)[0]);
        let new = NOTED.replace("solid", "strong");
        let r = a.1.sync_apply(&[old], &[new]).unwrap();
        assert_eq!((r.added.len(), r.removed), (1, 1));
        assert_eq!(prints(&a.1).len(), 2);
        assert_eq!(a.1.deleted_games(), [1]);
    }

    #[test]
    fn the_kept_fingerprints_follow_every_change() {
        // What a database opened afresh says.
        let afresh = |t: &Temp| Database::open(&t.0).unwrap().sync_list().unwrap();
        let mut a = database("kept");
        a.1.sync_apply(&[], &[PLAIN.into(), ODD.into()]).unwrap();
        assert_eq!(a.1.sync_list().unwrap(), afresh(&a));
        let (id, first) = a.1.sync_list().unwrap()[0].clone();
        let noted = NOTED.replace("White \"A\"", "White \"C\"");
        a.1.sync_apply(&[first], &[noted, FROM.into()]).unwrap();
        assert_eq!(a.1.sync_list().unwrap(), afresh(&a));
        // Changes that sync has no part in.
        let more = PLAIN.replace("White \"A\"", "White \"D\"");
        a.1.import_pgn_bytes(more.as_bytes(), &ImportOptions::default(), &mut |_| {})
            .unwrap();
        assert_eq!(a.1.sync_list().unwrap(), afresh(&a));
        a.1.restore_games(&[id]).unwrap();
        assert_eq!(a.1.sync_list().unwrap(), afresh(&a));
        a.1.delete_games(&[id + 1]).unwrap();
        assert_eq!(a.1.sync_list().unwrap(), afresh(&a));
        assert_eq!(a.1.sync_list().unwrap().len(), 4);

        // Handed on to the same database, and to another one.
        let same = a.1.sync_list().unwrap();
        let kept = a.1.take_prints();
        let mut again = Database::open(&a.0).unwrap();
        again.give_prints(kept).unwrap();
        assert_eq!(again.sync_list().unwrap(), same);
        let mut other = database("other");
        let five = [PLAIN, ODD, FROM].map(|t| t.replace("Black \"", "Black \"X"));
        other.1.sync_apply(&[], &five).unwrap();
        other.1.give_prints(again.take_prints()).unwrap();
        assert_eq!(other.1.sync_list().unwrap(), afresh(&other));
    }

    #[test]
    fn what_is_no_game_is_reported() {
        let mut a = database("junk");
        let stamp = a.1.sync_stamp().unwrap();
        let r = a.1.sync_apply(&[], &["".into(), PLAIN.into()]).unwrap();
        assert_eq!((r.failed, r.added.len()), (vec![0], 1));
        assert_ne!(a.1.sync_stamp().unwrap(), stamp);
    }
}
