//! Tags and stars on games, and lists of the players, tournaments and
//! places in a database.

use serde::{Deserialize, Serialize};
use sq_db::{Marks, NameKind, NameUse, NamedGames};

use crate::library::NameJson;
use crate::types::DbInfo;
use crate::{App, lock};

/// The most names given at once.
const MAX_NAMES: usize = 500;

#[derive(Deserialize)]
pub struct MarkGamesArgs {
    pub path: String,
    pub ids: Vec<u32>,
    #[serde(default)]
    pub add: Vec<String>,
    #[serde(default)]
    pub remove: Vec<String>,
    /// 0 takes the stars away; left out, they stay as they are.
    pub stars: Option<u8>,
}

#[derive(Deserialize, Serialize)]
pub struct MarksJson {
    pub id: u32,
    pub stars: u8,
    pub labels: Vec<String>,
}

#[derive(Deserialize)]
pub struct SetMarksArgs {
    pub path: String,
    pub marks: Vec<MarksJson>,
}

/// What the games changed had before, for `set_marks` to undo it.
#[derive(Serialize)]
pub struct MarksChanged {
    pub undo: Vec<MarksJson>,
}

#[derive(Serialize)]
pub struct LabelJson {
    pub label: String,
    pub games: u32,
}

#[derive(Deserialize)]
pub struct RenameLabelArgs {
    pub path: String,
    pub from: String,
    /// Left out, the tag is taken off every game.
    pub to: Option<String>,
}

#[derive(Deserialize)]
pub struct NamesArgs {
    pub path: String,
    /// `player`, `event` or `site`.
    pub kind: String,
    /// Part of the name.
    #[serde(default)]
    pub text: String,
    /// `games`, `name`, `last` (the last year) or `elo`.
    #[serde(default)]
    pub sort: String,
    #[serde(default)]
    pub descending: bool,
    #[serde(default)]
    pub offset: usize,
    pub limit: Option<usize>,
}

#[derive(Serialize)]
pub struct NamesFound {
    pub total: usize,
    pub names: Vec<NameJson>,
}

#[derive(Deserialize)]
pub struct RenameNamedArgs {
    pub path: String,
    pub kind: String,
    /// The name now and the name to have.
    pub names: Vec<(String, String)>,
}

#[derive(Deserialize, Serialize)]
pub struct NamedGamesJson {
    pub name: String,
    pub ids: Vec<u32>,
}

#[derive(Deserialize)]
pub struct SetNamedArgs {
    pub path: String,
    pub kind: String,
    pub named: Vec<NamedGamesJson>,
}

#[derive(Serialize)]
pub struct NamedChanged {
    pub games: usize,
    /// For `set_named`, to undo it.
    pub undo: Vec<NamedGamesJson>,
    pub database: DbInfo,
}

fn kind_of(kind: &str) -> Result<NameKind, String> {
    Ok(match kind {
        "player" => NameKind::Player,
        "event" => NameKind::Event,
        "site" => NameKind::Site,
        _ => return Err("The names must be of players, events or sites.".into()),
    })
}

fn changed(before: Vec<(u32, Marks)>) -> MarksChanged {
    MarksChanged {
        undo: before
            .into_iter()
            .map(|(id, m)| MarksJson {
                id,
                stars: m.stars,
                labels: m.labels,
            })
            .collect(),
    }
}

impl App {
    pub(crate) fn mark_games(&self, a: &MarkGamesArgs) -> Result<MarksChanged, String> {
        self.with_database_at(&a.path, |db| {
            db.mark_games(&a.ids, &a.add, &a.remove, a.stars)
                .map(changed)
                .map_err(|e| e.to_string())
        })
    }

    pub(crate) fn set_marks(&self, a: SetMarksArgs) -> Result<MarksChanged, String> {
        let marks: Vec<(u32, Marks)> = a
            .marks
            .into_iter()
            .map(|m| {
                let (stars, labels) = (m.stars, m.labels);
                (m.id, Marks { stars, labels })
            })
            .collect();
        self.with_database_at(&a.path, |db| {
            db.set_marks(&marks).map(changed).map_err(|e| e.to_string())
        })
    }

    pub(crate) fn list_labels(&self, path: &str) -> Result<Vec<LabelJson>, String> {
        self.with_database_at(path, |db| {
            let found = db.labels().map_err(|e| e.to_string())?;
            Ok(found
                .into_iter()
                .map(|l| LabelJson {
                    label: l.label,
                    games: l.games,
                })
                .collect())
        })
    }

    pub(crate) fn rename_label(&self, a: &RenameLabelArgs) -> Result<MarksChanged, String> {
        self.with_database_at(&a.path, |db| {
            db.rename_label(&a.from, a.to.as_deref())
                .map(changed)
                .map_err(|e| e.to_string())
        })
    }

    /// A page of the names in a database. The whole list is kept until the
    /// games change, so typing and sorting do not count them again.
    pub(crate) fn browse_names(&self, a: &NamesArgs) -> Result<NamesFound, String> {
        let kind = kind_of(&a.kind)?;
        let all = self.with_database_at(&a.path, |db| {
            let key = format!("{kind:?} {} {:?}", db.dir().display(), db.revision());
            if let Some((k, names)) = lock(&self.last_names).as_ref()
                && *k == key
            {
                return Ok(names.clone());
            }
            let names = std::sync::Arc::new(db.names(kind).map_err(|e| e.to_string())?);
            *lock(&self.last_names) = Some((key, names.clone()));
            Ok(names)
        })?;
        let needle = a.text.trim().to_lowercase();
        let mut found: Vec<&NameUse> = all
            .iter()
            .filter(|n| needle.is_empty() || n.name.to_lowercase().contains(&needle))
            .collect();
        // Ties are in alphabetical order whichever way the list runs, and a
        // name without a year or a rating comes last.
        let number = |n: &NameUse| match a.sort.as_str() {
            "last" => n.years.map_or(0, |y| u32::from(y.1)),
            "elo" => n.avg_elo.map_or(0, u32::from),
            _ => n.games,
        };
        if a.sort == "name" {
            found.sort_by_cached_key(|n| n.name.to_lowercase());
            if a.descending {
                found.reverse();
            }
        } else {
            found.sort_by_cached_key(|n| {
                let v = number(n);
                let order = if a.descending { u32::MAX - v } else { v };
                (v == 0, order, n.name.to_lowercase())
            });
        }
        Ok(NamesFound {
            total: found.len(),
            names: found
                .into_iter()
                .skip(a.offset)
                .take(a.limit.unwrap_or(100).min(MAX_NAMES))
                .map(|n| n.clone().into())
                .collect(),
        })
    }

    pub(crate) fn rename_named(&self, a: &RenameNamedArgs) -> Result<NamedChanged, String> {
        let kind = kind_of(&a.kind)?;
        if a.names.iter().any(|(_, to)| to.trim().is_empty()) {
            return Err("Give it a name.".into());
        }
        self.with_database_at(&a.path, |db| {
            let before = db.rename_named(kind, &a.names).map_err(|e| e.to_string())?;
            Ok(NamedChanged {
                games: before.iter().map(|b| b.ids.len()).sum(),
                undo: before
                    .into_iter()
                    .map(|b| NamedGamesJson {
                        name: b.name,
                        ids: b.ids,
                    })
                    .collect(),
                database: self.describe(db)?,
            })
        })
    }

    pub(crate) fn set_named(&self, a: SetNamedArgs) -> Result<NamedChanged, String> {
        let kind = kind_of(&a.kind)?;
        let named: Vec<NamedGames> = a
            .named
            .into_iter()
            .map(|n| NamedGames {
                name: n.name,
                ids: n.ids,
            })
            .collect();
        self.with_database_at(&a.path, |db| {
            let changed = db.set_named(kind, &named).map_err(|e| e.to_string())?;
            Ok(NamedChanged {
                games: changed.len(),
                undo: Vec::new(),
                database: self.describe(db)?,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const PGN: &str = "[White \"A\"]\n[Black \"B\"]\n[Event \"Cup\"]\n[Date \"2020\"]\n\n1. e4 e5 *\n\n[White \"C\"]\n[Black \"A\"]\n[Event \"Cup 2\"]\n\n1. d4 d5 *\n";

    #[test]
    fn marks_and_names_through_the_commands() {
        let root = std::env::temp_dir().join(format!("sq-app-marks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = App::new();
        let path = root.join("one.sqdb").display().to_string();
        let call = |cmd: &str, args: Value| app.call(cmd, args).unwrap();
        call(
            "import_pgn_text_into",
            json!({ "path": path, "name": "a", "text": PGN }),
        );
        call("open_database", json!({ "path": path }));

        let r = call(
            "mark_games",
            json!({ "path": path, "ids": [1], "add": ["Fine"], "stars": 5 }),
        );
        assert_eq!(r["undo"][0], json!({ "id": 1, "stars": 0, "labels": [] }));
        let games = call("search_games", json!({ "label": "fine", "min_stars": 5 }));
        assert_eq!(games["total"], 1);
        assert_eq!(games["games"][0]["labels"], json!(["Fine"]));
        assert_eq!(games["games"][0]["stars"], 5);
        assert_eq!(
            call("list_labels", json!({ "path": path })),
            json!([{ "label": "Fine", "games": 1 }])
        );
        // They go along to another database and in a backup.
        let text = call("database_pgn", json!({ "path": path }));
        assert!(
            text["pgn"]
                .as_str()
                .unwrap()
                .contains("[GameTags \"Fine\"]")
        );
        // Only some of them, when only some are asked for.
        let all = text["games"].as_u64().unwrap();
        assert!(all > 1);
        let count = |args: Value| call("database_pgn", args)["games"].as_u64().unwrap();
        assert_eq!(count(json!({ "path": path, "label": "fine" })), 1);
        assert_eq!(count(json!({ "path": path, "min_stars": 1 })), 1);
        assert_eq!(count(json!({ "path": path, "label": "Other" })), 0);
        assert_eq!(count(json!({ "path": path, "ids": [2] })), 1);
        let two = root.join("two.sqdb").display().to_string();
        call("open_database", json!({ "path": two, "create": true }));
        call("merge_database", json!({ "path": path }));
        assert_eq!(call("search_games", json!({ "label": "Fine" }))["total"], 1);
        call("set_marks", json!({ "path": path, "marks": r["undo"] }));
        assert_eq!(call("list_labels", json!({ "path": path })), json!([]));

        let names = |args: Value| call("browse_names", args);
        let r =
            names(json!({ "path": path, "kind": "player", "sort": "games", "descending": true }));
        assert_eq!(r["total"], 3);
        assert_eq!(r["names"][0]["name"], "A");
        let r = names(json!({ "path": path, "kind": "event", "sort": "last" }));
        assert_eq!(r["names"][0]["name"], "Cup", "no year goes last: {r}");
        let r = call(
            "rename_named",
            json!({ "path": path, "kind": "event", "names": [["Cup 2", "Cup"]] }),
        );
        assert_eq!(r["games"], 1);
        let one = json!({ "path": path, "kind": "event", "text": "cup" });
        assert_eq!(names(one.clone())["total"], 1);
        call(
            "set_named",
            json!({ "path": path, "kind": "event", "named": r["undo"] }),
        );
        assert_eq!(names(one)["total"], 2);
        assert!(
            app.call("browse_names", json!({ "path": path, "kind": "x" }))
                .is_err()
        );
        drop(app);
        let _ = std::fs::remove_dir_all(&root);
    }
}
