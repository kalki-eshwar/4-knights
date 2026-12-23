//! What the app needs from the core to keep databases the same on several
//! devices. The rest (keys, encryption, the server) is in the interface:
//! `src/shell/cloud/` in the client.

use serde::Deserialize;
use serde_json::{Value, json};
use sq_db::Database;

use crate::{App, full_path};

#[derive(Deserialize)]
pub struct SyncListArgs {
    pub path: String,
    /// From the last list: when nothing has changed since, there is no list.
    #[serde(default)]
    pub stamp: Option<String>,
}

#[derive(Deserialize)]
pub struct SyncTextsArgs {
    pub path: String,
    pub ids: Vec<u32>,
}

#[derive(Deserialize)]
pub struct SyncApplyArgs {
    pub path: String,
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub add: Vec<String>,
    /// Make the database if it is not there.
    #[serde(default)]
    pub create: bool,
}

#[derive(Deserialize)]
pub struct StretchArgs {
    pub password: String,
    pub salt: String,
}

impl App {
    /// `with_database_at` for a database whose fingerprints were asked for
    /// before: making them all again takes seconds for a large one.
    fn with_prints<T>(
        &self,
        path: &str,
        f: impl FnOnce(&mut Database) -> Result<T, String>,
    ) -> Result<T, String> {
        let dir = full_path(path)?;
        let before = self.prints.lock().ok().and_then(|mut p| p.remove(&dir));
        self.with_database_at(path, |db| {
            if let Some(p) = before {
                db.give_prints(p).map_err(|e| e.to_string())?;
            }
            let out = f(db);
            if let Ok(mut p) = self.prints.lock() {
                p.insert(dir, db.take_prints());
            }
            out
        })
    }

    /// The number and fingerprint of every game of a database.
    pub(crate) fn sync_list(&self, a: &SyncListArgs) -> Result<Value, String> {
        self.with_prints(&a.path, |db| {
            let stamp = db.sync_stamp().map_err(|e| e.to_string())?;
            if a.stamp.as_ref() == Some(&stamp) {
                return Ok(json!({ "stamp": stamp, "games": null }));
            }
            let games = db.sync_list().map_err(|e| e.to_string())?;
            Ok(json!({ "stamp": stamp, "games": games }))
        })
    }

    /// Games as text, with their notes and marks.
    pub(crate) fn sync_texts(&self, a: &SyncTextsArgs) -> Result<Value, String> {
        self.with_database_at(&a.path, |db| {
            let texts: Result<Vec<String>, _> = a.ids.iter().map(|&id| db.marked_pgn(id)).collect();
            Ok(json!(texts.map_err(|e| e.to_string())?))
        })
    }

    /// Takes over what changed on another device.
    pub(crate) fn sync_apply(&self, a: &SyncApplyArgs) -> Result<Value, String> {
        if a.create {
            // Made and closed again, unless it is there (and perhaps open).
            let dir = full_path(&a.path)?;
            if !dir.join("games.sqlite").is_file() {
                Database::open(&dir).map_err(|e| e.to_string())?;
            }
        }
        self.with_prints(&a.path, |db| {
            let r = db
                .sync_apply(&a.remove, &a.add)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "added": r.added,
                "covered": r.covered,
                "failed": r.failed,
                "removed": r.removed,
                "database": self.describe(db)?,
            }))
        })
    }
}

/// The slow step from a password to an account's keys (see `sq_keys`).
pub(crate) fn stretch_password(a: &StretchArgs) -> Result<Value, String> {
    let salt = sq_keys::from_hex(&a.salt).ok_or("The account's salt could not be read.")?;
    Ok(json!(sq_keys::to_hex(&sq_keys::stretch(
        a.password.as_bytes(),
        &salt
    )?)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_database_reaches_another_device_and_an_unchanged_one_is_not_listed_again() {
        let root = std::env::temp_dir().join(format!("sq-app-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = App::new();
        let (a, b) = (root.join("a.sqdb"), root.join("b.sqdb"));
        assert!(
            app.call("sync_list", json!({ "path": a })).is_err(),
            "a missing database is not an empty one"
        );
        let game = "[White \"A\"]\n[Black \"B\"]\n\n1. e4 {best} e5 *\n";
        let r = app
            .call(
                "sync_apply",
                json!({ "path": a, "create": true, "add": [game] }),
            )
            .unwrap();
        assert_eq!(r["database"]["games"], 1);
        let list = app.call("sync_list", json!({ "path": a })).unwrap();
        let again = app
            .call("sync_list", json!({ "path": a, "stamp": list["stamp"] }))
            .unwrap();
        assert!(again["games"].is_null());
        let texts = app
            .call("sync_texts", json!({ "path": a, "ids": [1] }))
            .unwrap();
        app.call(
            "sync_apply",
            json!({ "path": b, "create": true, "add": texts }),
        )
        .unwrap();
        let there = app.call("sync_list", json!({ "path": b })).unwrap();
        assert_eq!(there["games"], list["games"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_password_becomes_a_key() {
        let app = App::new();
        let key = app
            .call(
                "stretch_password",
                json!({ "password": "pass word", "salt": "00".repeat(16) }),
            )
            .unwrap();
        assert_eq!(key.as_str().unwrap().len(), 64);
        assert!(
            app.call("stretch_password", json!({ "password": "x", "salt": "zz" }))
                .is_err()
        );
    }
}
