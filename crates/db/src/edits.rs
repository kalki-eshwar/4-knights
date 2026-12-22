//! Changing games already stored: deleting them (and bringing them back),
//! correcting their details, and saving new notes or moves. Also the name
//! a database carries with it.
//!
//! A deleted game keeps its row and its number, marked `flags::DELETED`,
//! and everything that reads games passes it over. So the other games keep
//! their numbers (which open tabs, notes and the position index go by),
//! and a deletion can be undone.

use std::path::Path;

use rusqlite::{OptionalExtension, Transaction, TransactionBehavior};

use crate::db::{Database, GameRecord, Interners, LOCK_WAIT, remove_file};
use crate::error::{Error, Result};
use crate::import::{
    INSERT_ANNOTATIONS, INSERT_GAME, Prepared, REPLACE_GAME, parse_date, prepare_one,
};
use crate::marks::move_marks;
use crate::meta::{self, GameMeta, GameResult, flags};

/// What is known about a game besides its moves, as a person edits it.
#[derive(Clone, Debug, Default)]
pub struct GameDetails {
    pub white: String,
    pub black: String,
    pub white_elo: Option<u16>,
    pub black_elo: Option<u16>,
    pub event: String,
    pub site: String,
    /// As in PGN: "2024.05.17", unknown parts as "??".
    pub date: String,
    pub round: Option<String>,
    pub result: GameResult,
    pub eco: Option<String>,
}

/// What a change did to the games' records.
struct Changed<T> {
    records: Vec<(u32, GameMeta)>,
    added: Option<GameMeta>,
    value: T,
}

impl Database {
    /// Deletes the games with these numbers, and returns those that were
    /// there to delete. [`Database::restore_games`] brings them back.
    pub fn delete_games(&mut self, ids: &[u32]) -> Result<Vec<u32>> {
        self.mark_deleted(ids, true)
    }

    /// Brings back deleted games, and returns those that were deleted.
    pub fn restore_games(&mut self, ids: &[u32]) -> Result<Vec<u32>> {
        self.mark_deleted(ids, false)
    }

    /// The games the user deleted, which can be brought back.
    pub fn deleted_games(&self) -> Vec<u32> {
        let gone = |m: &GameMeta| m.is_deleted() && m.flags & flags::REPLACED == 0;
        (1..=self.last_game_id())
            .zip(&self.meta)
            .filter(|(_, m)| gone(m))
            .map(|(id, _)| id)
            .collect()
    }

    fn mark_deleted(&mut self, ids: &[u32], deleted: bool) -> Result<Vec<u32>> {
        let mut ids = ids.to_vec();
        ids.sort_unstable();
        ids.dedup();
        self.change(|tx, _, meta| {
            let mut mark = tx.prepare_cached(if deleted {
                "UPDATE games SET flags = flags | ?2 WHERE id = ?1"
            } else {
                "UPDATE games SET flags = flags & ~?2 WHERE id = ?1"
            })?;
            let mut records = Vec::new();
            for id in ids {
                let Some(old) = (id as usize).checked_sub(1).and_then(|i| meta.get(i)) else {
                    continue;
                };
                if old.is_deleted() == deleted || old.flags & flags::REPLACED != 0 {
                    continue;
                }
                mark.execute([id, u32::from(flags::DELETED)])?;
                let flags = old.flags ^ flags::DELETED;
                records.push((id, GameMeta { flags, ..*old }));
            }
            Ok(Changed {
                value: records.iter().map(|&(id, _)| id).collect(),
                records,
                added: None,
            })
        })
    }

    /// Stores `pgn` (one game) in place of game `id`: its details, notes,
    /// variations and moves. Tags of the stored game that `pgn` does not
    /// have are kept.
    ///
    /// Returns the game's number. That is `id`, unless the main line or
    /// the starting position changed: the game is then stored under a new
    /// number and the old version deleted, as the position index lists the
    /// moves of the games it has for good.
    pub fn update_game(&mut self, id: u32, pgn: &str) -> Result<u32> {
        let old = self.game(id)?;
        if old.truncated {
            return Err(Error::Invalid(
                "this game has a move that cannot be read, and saving would lose the moves after it"
                    .into(),
            ));
        }
        let games = sq_pgn::read_games(pgn);
        let [game] = games.as_slice() else {
            return Err(Error::Invalid("the text is not one game".into()));
        };
        let mut kept = String::new();
        for (name, value) in &old.extra_tags {
            if game.tag(name).is_none() {
                let value = value.replace('\\', "\\\\").replace('"', "\\\"");
                kept.push_str(&format!("[{name} \"{value}\"]\n"));
            }
        }
        // After the tags the text has, before the empty line that ends them.
        let text = match pgn.find("\n\n") {
            Some(at) if pgn.starts_with('[') => {
                format!("{}{kept}{}", &pgn[..=at], &pgn[at + 1..])
            }
            _ => format!("{kept}{pgn}"),
        };
        let new = prepare_one(&text)
            .filter(|p| p.flags & flags::TRUNCATED == 0)
            .ok_or_else(|| Error::Invalid("the game has a move that cannot be read".into()))?;
        self.replace(id, new)
    }

    /// Changes what is known about game `id`, and nothing about its moves
    /// or notes.
    pub fn update_details(&mut self, id: u32, details: GameDetails) -> Result<()> {
        let new = Database::with_details(&self.game(id)?, details)?;
        let new_id = self.replace_if(id, new, true)?;
        debug_assert_eq!(new_id, id);
        Ok(())
    }

    /// `old` with other details, ready to store.
    pub(crate) fn with_details(old: &GameRecord, details: GameDetails) -> Result<Prepared> {
        if old.truncated && old.custom_start && old.moves.is_empty() {
            return Err(Error::Invalid(
                "this game's starting position cannot be read".into(),
            ));
        }
        let new = GameRecord {
            white: details.white,
            black: details.black,
            event: details.event,
            site: details.site,
            date: parse_date(&details.date),
            round: details.round,
            result: details.result,
            white_elo: details.white_elo,
            black_elo: details.black_elo,
            eco: details.eco,
            annotated_pgn: None,
            ..old.clone()
        };
        let text = match &old.annotated_pgn {
            None => new.to_pgn(),
            // The text of its moves stays as it is, under the new tags.
            Some(text) => {
                let empty = GameRecord {
                    moves: Vec::new(),
                    ..new
                };
                let tags = empty.to_pgn();
                let tags = tags.split("\n\n").next().unwrap_or_default();
                format!("{tags}\n\n{}\n", movetext(text, details.result))
            }
        };
        prepare_one(&text).ok_or_else(|| Error::Invalid("the game's text cannot be changed".into()))
    }

    /// Stores these games over those that have the numbers, in one step. A
    /// game whose moves would not stay the same is left as it is. Returns
    /// the games stored.
    pub(crate) fn replace_details(&mut self, games: Vec<(u32, Prepared)>) -> Result<Vec<u32>> {
        if games.is_empty() {
            return Ok(Vec::new());
        }
        self.change(|tx, names, _| {
            let mut stored = tx.prepare_cached(
                "SELECT start_fen, moves, flags FROM games WHERE id = ?1 AND flags & ?2 = 0",
            )?;
            let mut forget = tx.prepare_cached("DELETE FROM annotations WHERE game_id = ?1")?;
            let mut store = tx.prepare_cached(REPLACE_GAME)?;
            let mut annotate = tx.prepare_cached(INSERT_ANNOTATIONS)?;
            let mut records = Vec::with_capacity(games.len());
            for (id, new) in &games {
                let same = stored
                    .query_row([*id, u32::from(flags::DELETED)], |r| {
                        Ok(r.get::<_, Option<String>>(0)? == new.start_fen
                            && r.get::<_, Vec<u8>>(1)? == new.moves
                            && (r.get::<_, u8>(2)? ^ new.flags) & flags::CHESS960 == 0)
                    })
                    .optional()?;
                if same != Some(true) {
                    continue;
                }
                forget.execute([id])?;
                new.insert(tx, names, &mut store, &mut annotate, *id)?;
                records.push((*id, new.meta()));
            }
            Ok(Changed {
                value: records.iter().map(|&(id, _)| id).collect(),
                records,
                added: None,
            })
        })
    }

    fn replace(&mut self, id: u32, new: Prepared) -> Result<u32> {
        self.replace_if(id, new, false)
    }

    /// Stores `new` in place of game `id`; with `same_moves`, only if its
    /// main line is the same.
    fn replace_if(&mut self, id: u32, new: Prepared, same_moves: bool) -> Result<u32> {
        self.change(|tx, names, meta| {
            let stored = tx
                .query_row(
                    "SELECT start_fen, moves, flags FROM games WHERE id = ?1 AND flags & ?2 = 0",
                    [id, u32::from(flags::DELETED)],
                    |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, Vec<u8>>(1)?,
                            r.get::<_, u8>(2)?,
                        ))
                    },
                )
                .optional()?;
            let Some((start_fen, moves, old_flags)) = stored else {
                return Err(Error::NotFound(format!("game {id}")));
            };
            let same = start_fen == new.start_fen
                && moves == new.moves
                && (old_flags ^ new.flags) & flags::CHESS960 == 0;
            if !same && same_moves {
                return Err(Error::Invalid("the game's text cannot be changed".into()));
            }
            let mut annotate = tx.prepare_cached(INSERT_ANNOTATIONS)?;
            if same {
                tx.execute("DELETE FROM annotations WHERE game_id = ?1", [id])?;
                let mut store = tx.prepare_cached(REPLACE_GAME)?;
                new.insert(tx, names, &mut store, &mut annotate, id)?;
                return Ok(Changed {
                    records: vec![(id, new.meta())],
                    added: None,
                    value: id,
                });
            }
            tx.execute(
                "UPDATE games SET flags = flags | ?2 WHERE id = ?1",
                [id, u32::from(flags::DELETED | flags::REPLACED)],
            )?;
            let old = meta[id as usize - 1];
            let gone = GameMeta {
                flags: old.flags | flags::DELETED | flags::REPLACED,
                ..old
            };
            let new_id = meta.len() as u32 + 1;
            let mut store = tx.prepare_cached(INSERT_GAME)?;
            new.insert(tx, names, &mut store, &mut annotate, new_id)?;
            move_marks(tx, id, new_id)?;
            Ok(Changed {
                records: vec![(id, gone)],
                added: Some(new.meta()),
                value: new_id,
            })
        })
    }

    /// Runs `f`, which changes stored games, in one transaction, and brings
    /// the records in memory and in `meta2.bin` in step with it.
    ///
    /// The lock is held throughout, so no other program reads the file with
    /// the change half made. Should this one stop part way, the marker left
    /// (`changing_path`) has the file built again from the games.
    fn change<T>(
        &mut self,
        f: impl FnOnce(&Transaction<'_>, &mut Interners, &[GameMeta]) -> Result<Changed<T>>,
    ) -> Result<T> {
        self.prepare_names();
        let lock = self.lock_disk(Some(LOCK_WAIT))?;
        let marker = self.changing_path();
        if marker.exists() || !self.up_to_date()? {
            self.sync(&lock)?;
        }
        std::fs::File::create(&marker)?.sync_all()?;
        // On disk before the records are, so a power cut cannot leave them
        // showing a change the database lost.
        self.conn.pragma_update(None, "synchronous", "FULL")?;
        let result = self.change_tx(f);
        let _ = self.conn.pragma_update(None, "synchronous", "NORMAL");
        let names = self.interners.as_mut().expect("just prepared");
        for i in [&mut names.players, &mut names.events, &mut names.sites] {
            if result.is_ok() {
                i.committed();
            } else {
                i.rolled_back();
            }
        }
        let (done, edits) = match result {
            Ok(done) => done,
            Err(e) => {
                remove_file(&marker);
                return Err(e);
            }
        };
        // The change is made: a file that cannot be written now is built
        // again later, as the marker stays.
        if self.write_records(&done.records, done.added).is_ok() {
            remove_file(&marker);
        }
        for (id, m) in done.records {
            self.meta[id as usize - 1] = m;
        }
        self.meta.extend(done.added);
        self.edits = edits;
        self.count_deleted();
        if done.added.is_some() && self.index_missing(&lock).is_err() {
            // Left out until the next refresh indexes it.
            self.forget_unindexed();
        }
        Ok(done.value)
    }

    fn write_records(
        &self,
        records: &[(u32, GameMeta)],
        added: Option<GameMeta>,
    ) -> std::io::Result<()> {
        let path = self.meta_path();
        meta::patch(&path, records)?;
        match added {
            Some(m) => meta::append(&path, &[m]),
            None => Ok(()),
        }
    }

    #[allow(clippy::type_complexity)]
    fn change_tx<T>(
        &mut self,
        f: impl FnOnce(&Transaction<'_>, &mut Interners, &[GameMeta]) -> Result<Changed<T>>,
    ) -> Result<(Changed<T>, i64)> {
        let edits = self.stored_edits()? + 1;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let stored: u32 =
            tx.query_row("SELECT COALESCE(MAX(id), 0) FROM games", [], |r| r.get(0))?;
        if stored as usize != self.meta.len() {
            return Err(Error::Busy(
                "Another program is adding games to this database. Try again when it has finished."
                    .into(),
            ));
        }
        let names = self.interners.as_mut().expect("just prepared");
        let done = f(&tx, names, &self.meta)?;
        tx.execute(
            "INSERT OR REPLACE INTO info (key, value) VALUES ('edits', ?1)",
            [edits.to_string()],
        )?;
        tx.commit()?;
        Ok((done, edits))
    }

    /// The name the user gave this database. It is stored in it, so it
    /// goes where the folder goes.
    pub fn name(&self) -> Result<Option<String>> {
        self.info("name")
    }

    pub fn set_name(&self, name: Option<&str>) -> Result<()> {
        self.set_info("name", name)
    }

    /// Which of the program's own databases this is ("lichess", say),
    /// whatever its folder is called now.
    pub fn role(&self) -> Result<Option<String>> {
        self.info("role")
    }

    pub fn set_role(&self, role: &str) -> Result<()> {
        self.set_info("role", Some(role))
    }

    /// The role stored in the database in `dir`, read without opening the
    /// whole database (or changing anything); `None` if there is none.
    pub fn role_of(dir: &Path) -> Option<String> {
        let conn = rusqlite::Connection::open_with_flags(
            dir.join("games.sqlite"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .ok()?;
        conn.query_row("SELECT value FROM info WHERE key = 'role'", [], |r| {
            r.get(0)
        })
        .ok()
    }

    fn info(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .prepare_cached("SELECT value FROM info WHERE key = ?1")?
            .query_row([key], |r| r.get(0))
            .optional()?)
    }

    fn set_info(&self, key: &str, value: Option<&str>) -> Result<()> {
        match value {
            Some(v) => self.conn.execute(
                "INSERT OR REPLACE INTO info (key, value) VALUES (?1, ?2)",
                [key, v],
            )?,
            None => self
                .conn
                .execute("DELETE FROM info WHERE key = ?1", [key])?,
        };
        Ok(())
    }
}

/// The moves of a game's PGN text, without its tags, ending in `result`.
fn movetext(text: &str, result: GameResult) -> String {
    let mut rest = text.trim_start_matches('\u{feff}');
    loop {
        let line = rest.split_inclusive('\n').next().unwrap_or("");
        let is_tag = matches!(line.trim_start().bytes().next(), None | Some(b'[' | b'%'));
        if line.is_empty() || !is_tag {
            break;
        }
        rest = &rest[line.len()..];
    }
    let body = rest.trim();
    // In a comment to the end of the line nothing can be told apart: the
    // Result tag counts, so the text can stay.
    if body.lines().last().is_some_and(|l| l.contains(';')) {
        return body.to_owned();
    }
    let moves = ["1/2-1/2", "1-0", "0-1", "*"]
        .iter()
        .find_map(|r| {
            body.strip_suffix(r).filter(|b| {
                b.is_empty() || b.ends_with(|c: char| c.is_whitespace() || c == '}' || c == ')')
            })
        })
        .unwrap_or(body)
        .trim_end();
    format!("{moves} {}", result.as_pgn()).trim().to_owned()
}
