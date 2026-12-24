//! Looking after databases: their names (and folders), and changing or
//! deleting the games in them.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sq_db::{Database, GameDetails, GameRecord, GameResult, NameUse, PlayerGames, Query};

use crate::types::{DbInfo, GameJson, GamesTextArgs, HeaderJson};
use crate::{App, full_path, game_json_of, lock, same_folder};

/// The ending of the folders the program makes for databases.
const EXTENSION: &str = "sqdb";
/// The longest name a folder is given, in bytes (file systems take 255).
const MAX_FOLDER_NAME: usize = 120;

#[derive(Deserialize)]
pub struct RenameArgs {
    pub path: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct Renamed {
    pub database: DbInfo,
    /// Whether the folder has the name now, too.
    pub folder_renamed: bool,
}

#[derive(Deserialize)]
pub struct GameIdsArgs {
    pub path: String,
    /// Left out when bringing games back: all that were deleted.
    pub ids: Option<Vec<u32>>,
}

#[derive(Serialize)]
pub struct GameIdsChanged {
    /// The games that were deleted, or brought back.
    pub ids: Vec<u32>,
    pub database: DbInfo,
}

#[derive(Deserialize)]
pub struct UpdateGameArgs {
    pub path: String,
    pub id: u32,
    /// The game as the caller read it: its starting position, `|` and its
    /// moves (UCI, with spaces between). Another game that has the number
    /// now is not written over.
    pub origin: String,
    pub pgn: String,
}

#[derive(Deserialize)]
pub struct DetailsArgs {
    pub path: String,
    pub id: u32,
    pub white: String,
    pub black: String,
    pub white_elo: Option<u16>,
    pub black_elo: Option<u16>,
    pub event: String,
    pub site: String,
    pub date: String,
    pub round: Option<String>,
    pub result: String,
    pub eco: Option<String>,
}

#[derive(Serialize)]
pub struct GameUpdated {
    /// The game as it is stored now. Its number is another one if its
    /// moves changed.
    pub game: GameJson,
    pub database: DbInfo,
}

#[derive(Deserialize)]
pub struct PathArgs {
    pub path: String,
}

/// How many groups of duplicates come with their players and dates.
const SHOWN_DUPLICATES: usize = 200;

#[derive(Serialize)]
pub struct DuplicatesFound {
    /// The first groups, with the game to keep first in each.
    pub groups: Vec<Vec<HeaderJson>>,
    pub group_count: usize,
    /// Every game that can go, from all the groups.
    pub extra: Vec<u32>,
}

#[derive(Serialize)]
pub struct NameJson {
    pub name: String,
    pub games: u32,
    pub years: Option<(u16, u16)>,
    pub avg_elo: Option<u16>,
}

impl From<NameUse> for NameJson {
    fn from(n: NameUse) -> NameJson {
        NameJson {
            name: n.name,
            games: n.games,
            years: n.years,
            avg_elo: n.avg_elo,
        }
    }
}

#[derive(Serialize)]
pub struct SameNameJson {
    pub keep: NameJson,
    pub others: Vec<NameJson>,
    pub certain: bool,
}

#[derive(Deserialize)]
pub struct RenamePlayersArgs {
    pub path: String,
    /// (the name now, the name to have).
    pub names: Vec<(String, String)>,
}

/// The games of a player, by side.
#[derive(Deserialize, Serialize)]
pub struct PlayerGamesJson {
    pub name: String,
    pub white: Vec<u32>,
    pub black: Vec<u32>,
}

#[derive(Deserialize)]
pub struct SetPlayersArgs {
    pub path: String,
    pub players: Vec<PlayerGamesJson>,
}

#[derive(Serialize)]
pub struct PlayersChanged {
    pub games: usize,
    /// For `set_players`, to put the names back.
    pub undo: Vec<PlayerGamesJson>,
    pub database: DbInfo,
}

/// `name` as the name of a folder on any system, or `None` if nothing
/// usable is left of it.
fn folder_name(name: &str) -> Option<String> {
    let spaced: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let mut clean = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    while clean.len() > MAX_FOLDER_NAME {
        clean.pop();
    }
    // A leading dot hides a folder; Windows drops dots and spaces at the end.
    let clean = clean
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' '])
        .to_owned();
    if clean.is_empty() {
        return None;
    }
    // Names Windows keeps for devices, whatever follows the dot.
    let stem = clean.split('.').next().unwrap_or("").trim_end();
    let upper = stem.to_ascii_uppercase();
    let numbered = |p: &str| {
        upper
            .strip_prefix(p)
            .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
    };
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&upper.as_str())
        || numbered("COM")
        || numbered("LPT");
    Some(if reserved {
        format!("{clean} db")
    } else {
        clean
    })
}

fn without_extension(name: &str) -> &str {
    match name.rsplit_once('.') {
        Some((stem, ending)) if ending.eq_ignore_ascii_case(EXTENSION) => stem.trim_end(),
        _ => name,
    }
}

/// What `UpdateGameArgs::origin` is for a stored game.
fn origin_of(g: &GameRecord) -> String {
    let mut pos = g.start.clone();
    let mut moves = Vec::with_capacity(g.moves.len());
    for &m in &g.moves {
        moves.push(pos.uci(m));
        pos.play(m);
    }
    format!("{}|{}", g.start.to_fen(), moves.join(" "))
}

impl App {
    /// Gives the database in the folder `path` a name: stored in it, so it
    /// goes along when the folder is moved or copied, and as the folder's
    /// own name. The folders of the databases that come with the program
    /// (and the one a phone keeps) stay as they are, since the program
    /// finds them by name.
    pub(crate) fn rename_database(&self, a: &RenameArgs) -> Result<Renamed, String> {
        let dir = full_path(&a.path)?;
        let name = a.name.split_whitespace().collect::<Vec<_>>().join(" ");
        // Someone who types the folder's ending means the name before it.
        let name = without_extension(&name);
        if name.is_empty() || name.chars().any(char::is_control) {
            return Err("Give the database a name.".into());
        }
        let _opening = lock(&self.opening);
        let mut slot = self.lock_db()?;
        if !dir.join("games.sqlite").is_file() {
            return Err(format!("There is no database in {}.", dir.display()));
        }
        let fixed =
            cfg!(any(target_os = "ios", target_os = "android")) || self.builtin_at(&dir).is_some();
        let target = if fixed {
            dir.clone()
        } else {
            self.renamed_folder(&dir, name)?
        };
        let is_open = slot.as_ref().is_some_and(|db| same_folder(db.dir(), &dir));
        let moving = target != dir;
        if moving {
            // Closed while its folder moves: Windows would refuse, and
            // elsewhere its files would go on being looked for in the old
            // place.
            if is_open {
                slot.take();
            }
            if let Err(e) = std::fs::rename(&dir, &target) {
                if is_open {
                    *slot = Database::open_existing(&dir).ok();
                }
                return Err(format!(
                    "The folder could not be renamed, so the name was not changed: {e}"
                ));
            }
        }
        let opened;
        let db = if is_open {
            if slot.is_none() {
                *slot = Some(Database::open_existing(&target).map_err(|e| e.to_string())?);
            }
            slot.as_ref().expect("just opened")
        } else {
            opened = Database::open_existing(&target).map_err(|e| e.to_string())?;
            &opened
        };
        if moving && db.role().map_err(|e| e.to_string())?.is_none() {
            // One of the program's own (the Lichess games, say) is found by
            // its role from now on.
            if let Some(role) = self.own_role(&dir) {
                db.set_role(&role).map_err(|e| e.to_string())?;
            }
        }
        db.set_name(Some(name)).map_err(|e| e.to_string())?;
        Ok(Renamed {
            database: self.describe(db)?,
            folder_renamed: !fixed,
        })
    }

    /// Where the folder `dir` goes when its database is called `name`.
    fn renamed_folder(&self, dir: &Path, name: &str) -> Result<PathBuf, String> {
        let mut folder = folder_name(name)
            .ok_or("That name cannot be a folder's name. Use at least one letter or number.")?;
        if dir
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION))
        {
            folder.push('.');
            folder.push_str(EXTENSION);
        }
        let target = dir.with_file_name(&folder);
        // On most Macs and on Windows "games" and "Games" are one folder:
        // that is not another one in the way.
        if target != dir && target.symlink_metadata().is_ok() && !same_folder(&target, dir) {
            return Err(format!(
                "There is already something called \"{folder}\" in the same place. Choose another name."
            ));
        }
        Ok(target)
    }

    /// The role of a folder that `own_database_path` made: its name there.
    fn own_role(&self, dir: &Path) -> Option<String> {
        let (root, _) = self.catalog_paths()?;
        let parent = dir.parent()?;
        if !same_folder(parent, &root) || dir.extension()? != EXTENSION {
            return None;
        }
        Some(dir.file_stem()?.to_str()?.to_owned())
    }

    /// The folder in `root` whose database has the role, if one was renamed.
    pub(crate) fn folder_with_role(root: &Path, role: &str) -> Option<PathBuf> {
        let mut folders: Vec<PathBuf> = std::fs::read_dir(root)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e == EXTENSION))
            .collect();
        folders.sort();
        folders
            .into_iter()
            .find(|p| Database::role_of(p).as_deref() == Some(role))
    }

    /// Runs `f` on the database in the folder `path`, open or not. The open
    /// one stays the open one.
    pub(crate) fn with_database_at<T>(
        &self,
        path: &str,
        f: impl FnOnce(&mut Database) -> Result<T, String>,
    ) -> Result<T, String> {
        let dir = full_path(path)?;
        let mut open = self.lock_db()?;
        match open.as_mut() {
            Some(db) if same_folder(db.dir(), &dir) => {
                let _busy = self.busy("changing games");
                f(db)
            }
            _ => {
                drop(open);
                f(&mut Database::open_existing(&dir).map_err(|e| e.to_string())?)
            }
        }
    }

    /// The games of a database as one PGN text, for a backup: every one, or
    /// those asked for. No text when it is too much to be handed over in one
    /// piece.
    pub(crate) fn database_pgn(&self, a: GamesTextArgs) -> Result<Value, String> {
        const MAX_BYTES: usize = 100_000_000;
        let marked = a.min_stars.is_some() || a.label.is_some();
        self.with_database_at(&a.path, |db| {
            let ids: Vec<u32> = if marked {
                let q = Query {
                    label: a.label.clone(),
                    min_stars: a.min_stars,
                    ..Query::default()
                };
                let mut ids = db.search(&q).map_err(|e| e.to_string())?.ids;
                ids.sort_unstable();
                if let Some(only) = &a.ids {
                    ids.retain(|id| only.contains(id));
                }
                ids
            } else if let Some(ids) = a.ids.clone() {
                ids
            } else {
                (1..=db.last_game_id()).collect()
            };
            let (mut pgn, mut games) = (String::new(), 0u32);
            for id in ids {
                if let Ok(text) = db.marked_pgn(id) {
                    pgn.push_str(&text);
                    pgn.push('\n');
                    games += 1;
                    if pgn.len() > MAX_BYTES {
                        return Ok(json!({ "games": games, "pgn": null }));
                    }
                }
            }
            Ok(json!({ "games": games, "pgn": pgn }))
        })
    }

    /// Deletes games, or brings deleted ones back.
    pub(crate) fn delete_games(
        &self,
        a: &GameIdsArgs,
        delete: bool,
    ) -> Result<GameIdsChanged, String> {
        self.with_database_at(&a.path, |db| {
            let ids = match &a.ids {
                Some(ids) if delete => db.delete_games(ids),
                Some(ids) => db.restore_games(ids),
                None if delete => return Err("No games were given.".into()),
                None => db.restore_games(&db.deleted_games()),
            }
            .map_err(|e| e.to_string())?;
            Ok(GameIdsChanged {
                ids,
                database: self.describe(db)?,
            })
        })
    }

    /// The games stored more than once.
    pub(crate) fn find_duplicates(&self, a: &PathArgs) -> Result<DuplicatesFound, String> {
        self.with_database_at(&a.path, |db| {
            let found = db.duplicates().map_err(|e| e.to_string())?;
            let groups = found
                .iter()
                .take(SHOWN_DUPLICATES)
                .map(|d| {
                    let ids: Vec<u32> = std::iter::once(d.keep)
                        .chain(d.others.iter().copied())
                        .collect();
                    let headers = db.headers(&ids).map_err(|e| e.to_string())?;
                    Ok(headers.into_iter().map(HeaderJson::from).collect())
                })
                .collect::<Result<_, String>>()?;
            Ok(DuplicatesFound {
                groups,
                group_count: found.len(),
                extra: found.into_iter().flat_map(|d| d.others).collect(),
            })
        })
    }

    /// The players who seem to have several names.
    pub(crate) fn similar_names(&self, a: &PathArgs) -> Result<Vec<SameNameJson>, String> {
        self.with_database_at(&a.path, |db| {
            let found = db.similar_names().map_err(|e| e.to_string())?;
            Ok(found
                .into_iter()
                .map(|s| SameNameJson {
                    keep: s.keep.into(),
                    others: s.others.into_iter().map(NameJson::from).collect(),
                    certain: s.certain,
                })
                .collect())
        })
    }

    /// Puts the games of players under other names.
    pub(crate) fn rename_players(&self, a: &RenamePlayersArgs) -> Result<PlayersChanged, String> {
        if a.names.iter().any(|(_, to)| to.trim().is_empty()) {
            return Err("Give the player a name.".into());
        }
        self.with_database_at(&a.path, |db| {
            let before = db.rename_players(&a.names).map_err(|e| e.to_string())?;
            let mut ids: Vec<u32> = before
                .iter()
                .flat_map(|p| p.white.iter().chain(&p.black).copied())
                .collect();
            ids.sort_unstable();
            ids.dedup();
            Ok(PlayersChanged {
                games: ids.len(),
                undo: before
                    .into_iter()
                    .map(|p| PlayerGamesJson {
                        name: p.name,
                        white: p.white,
                        black: p.black,
                    })
                    .collect(),
                database: self.describe(db)?,
            })
        })
    }

    /// Puts names back as `rename_players` found them.
    pub(crate) fn set_players(&self, a: SetPlayersArgs) -> Result<PlayersChanged, String> {
        let players: Vec<PlayerGames> = a
            .players
            .into_iter()
            .map(|p| PlayerGames {
                name: p.name,
                white: p.white,
                black: p.black,
            })
            .collect();
        self.with_database_at(&a.path, |db| {
            let changed = db.set_players(&players).map_err(|e| e.to_string())?;
            Ok(PlayersChanged {
                games: changed.len(),
                undo: Vec::new(),
                database: self.describe(db)?,
            })
        })
    }

    /// Saves a game as it is on the board over the stored one.
    pub(crate) fn update_game(&self, a: &UpdateGameArgs) -> Result<GameUpdated, String> {
        self.with_database_at(&a.path, |db| {
            let stored = db.game(a.id).map_err(|_| {
                "This game is not in the database any more. Save it as a new game to add it again."
                    .to_owned()
            })?;
            if origin_of(&stored) != a.origin {
                return Err("The game in the database has changed since it was opened here. Open it again to see it, or save this one as a new game.".into());
            }
            // What the board could not show would be lost by saving it.
            let unread = stored.annotated_pgn.as_deref().is_some_and(|text| {
                sq_pgn::read_games(text)
                    .first()
                    .is_none_or(|g| !g.errors.is_empty())
            });
            if stored.truncated || unread {
                return Err("The stored game has moves that cannot be read, and saving over it would lose them. Save this one as a new game instead.".into());
            }
            let id = db.update_game(a.id, &a.pgn).map_err(|e| e.to_string())?;
            Ok(GameUpdated {
                game: game_json_of(db, id)?,
                database: self.describe(db)?,
            })
        })
    }

    /// Changes a game's players, event, date, result and so on.
    pub(crate) fn update_game_details(&self, a: DetailsArgs) -> Result<GameUpdated, String> {
        let result = match a.result.trim() {
            "" | "*" => GameResult::Unknown,
            r => match GameResult::from_pgn(r) {
                GameResult::Unknown => {
                    return Err("The result must be 1-0, 0-1, 1/2-1/2 or *.".into());
                }
                known => known,
            },
        };
        let some = |s: Option<String>| s.filter(|v| !v.trim().is_empty());
        let details = GameDetails {
            white: a.white,
            black: a.black,
            white_elo: a.white_elo.filter(|&e| e > 0),
            black_elo: a.black_elo.filter(|&e| e > 0),
            event: a.event,
            site: a.site,
            date: a.date,
            round: some(a.round),
            result,
            eco: some(a.eco),
        };
        self.with_database_at(&a.path, |db| {
            db.update_details(a.id, details)
                .map_err(|e| e.to_string())?;
            Ok(GameUpdated {
                game: game_json_of(db, a.id)?,
                database: self.describe(db)?,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const PGN: &str = "[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n[White \"C\"]\n[Black \"D\"]\n\n1. d4 {Solid} d5 *\n";

    struct Setup {
        root: PathBuf,
        app: App,
    }
    impl Drop for Setup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    impl Setup {
        fn new(name: &str) -> Setup {
            let root = std::env::temp_dir().join(format!("sq-lib-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            let app = App::new();
            app.set_catalog(root.clone(), root.join("none"));
            Setup { root, app }
        }
        fn path(&self, folder: &str) -> String {
            self.root.join(folder).display().to_string()
        }
        fn fill(&self, folder: &str) -> String {
            let path = self.path(folder);
            self.call(
                "import_pgn_text_into",
                json!({ "path": path, "name": "a.pgn", "text": PGN }),
            );
            path
        }
        fn call(&self, cmd: &str, args: Value) -> Value {
            self.app.call(cmd, args).unwrap()
        }
    }

    #[test]
    fn folder_names_work_on_every_system() {
        for (name, want) in [
            ("Open Chess Database", Some("Open Chess Database")),
            (" a/b\\c: \"d\" ", Some("a b c d")),
            ("..", None),
            ("../../etc", Some("etc")),
            ("  ?*  ", None),
            ("My games.", Some("My games")),
            ("con", Some("con db")),
            ("COM1.old", Some("COM1.old db")),
            ("Company", Some("Company")),
            ("Партии 2024", Some("Партии 2024")),
        ] {
            assert_eq!(folder_name(name).as_deref(), want, "{name}");
        }
        assert!(folder_name(&"ж".repeat(200)).unwrap().len() <= MAX_FOLDER_NAME);
    }

    #[test]
    fn renaming_moves_the_folder_and_keeps_the_games() {
        let s = Setup::new("rename");
        let old = s.fill("my-games.sqdb");
        s.call("open_database", json!({ "path": old }));
        let r = s.call(
            "rename_database",
            json!({ "path": old, "name": " Open  Chess: Database " }),
        );
        let new = s.path("Open Chess Database.sqdb");
        assert_eq!(r["folder_renamed"], true);
        assert_eq!(r["database"]["path"], json!(new));
        assert_eq!(r["database"]["name"], "Open Chess: Database");
        assert_eq!(r["database"]["games"], 2);
        assert!(!Path::new(&old).exists());
        // It is still the open database, and everything in it is found.
        let info = s.call("database_info", json!({}));
        assert_eq!(info["path"], json!(new));
        assert_eq!(
            s.call("load_game", json!({ "id": 2 }))["db_path"],
            json!(new)
        );
        // The program finds its own database under the new name.
        assert_eq!(
            s.call("own_database_path", json!({ "name": "my-games" })),
            json!(new)
        );
        // Only the case changes.
        let r = s.call(
            "rename_database",
            json!({ "path": new, "name": "open chess database.sqdb" }),
        );
        assert_eq!(
            r["database"]["path"],
            json!(s.path("open chess database.sqdb"))
        );
        // The name is in the database: it is there after another program
        // (or another computer) opens the folder.
        let again = App::new();
        let info = again
            .call(
                "open_database",
                json!({ "path": s.path("open chess database.sqdb") }),
            )
            .unwrap();
        assert_eq!(info["name"], "open chess database");
        assert_eq!(info["named"], true);
    }

    #[test]
    fn a_name_that_is_taken_or_unusable_changes_nothing() {
        let s = Setup::new("taken");
        let one = s.fill("one.sqdb");
        let two = s.fill("two.sqdb");
        s.call("open_database", json!({ "path": one }));
        for name in ["two", "", "  ", "..", "???"] {
            assert!(
                s.app
                    .call("rename_database", json!({ "path": one, "name": name }))
                    .is_err(),
                "{name}"
            );
        }
        assert_eq!(s.call("database_info", json!({}))["path"], json!(one));
        assert_eq!(s.call("database_info", json!({}))["name"], "one.sqdb");
        // A folder that is not a database is never renamed.
        std::fs::create_dir(s.root.join("papers")).unwrap();
        assert!(
            s.app
                .call(
                    "rename_database",
                    json!({ "path": s.path("papers"), "name": "x" })
                )
                .is_err()
        );
        assert!(s.root.join("papers").is_dir());
        // One that is not open is renamed, and the open one stays open.
        let r = s.call("rename_database", json!({ "path": two, "name": "Three" }));
        assert_eq!(r["database"]["path"], json!(s.path("Three.sqdb")));
        assert_eq!(s.call("database_info", json!({}))["path"], json!(one));
    }

    #[test]
    fn a_database_of_the_program_is_renamed_without_its_folder() {
        let s = Setup::new("builtin");
        let mcd = s.fill("mcd.sqdb");
        let r = s.call("rename_database", json!({ "path": mcd, "name": "Masters" }));
        assert_eq!(r["folder_renamed"], false);
        assert_eq!(r["database"]["path"], json!(mcd));
        assert_eq!(r["database"]["name"], "Masters");
    }

    #[test]
    fn games_are_deleted_and_brought_back() {
        let s = Setup::new("delete");
        let path = s.fill("db.sqdb");
        s.call("open_database", json!({ "path": path }));
        let r = s.call("delete_games", json!({ "path": path, "ids": [1, 7] }));
        assert_eq!(r["ids"], json!([1]));
        assert_eq!(r["database"]["games"], 1);
        assert_eq!(r["database"]["deleted"], 1);
        assert!(s.app.call("delete_games", json!({ "path": path })).is_err());
        assert!(s.app.call("load_game", json!({ "id": 1 })).is_err());
        assert_eq!(s.call("search_games", json!({}))["total"], 1);
        // Neither an export nor a merge has it, and both have the rest.
        let out = s.path("out.pgn");
        assert_eq!(
            s.call("export_database", json!({ "path": out }))["games"],
            1
        );
        assert!(!std::fs::read_to_string(&out).unwrap().contains("\"A\""));
        let other = s.path("other.sqdb");
        s.call("open_database", json!({ "path": other, "create": true }));
        assert_eq!(
            s.call("merge_database", json!({ "path": path }))["games"],
            1
        );
        // The other one is open now: the games of this one still change.
        let r = s.call("restore_games", json!({ "path": path }));
        assert_eq!(
            (&r["ids"], &r["database"]["games"]),
            (&json!([1]), &json!(2))
        );
        assert_eq!(s.call("database_info", json!({}))["path"], json!(other));
    }

    #[test]
    fn a_sync_leaves_deleted_games_out() {
        let s = Setup::new("sync");
        let path = s.fill("lichess.sqdb");
        s.call("delete_games", json!({ "path": path, "ids": [1] }));
        let args = |sync: bool| json!({ "path": path, "name": "a.pgn", "text": PGN, "sync": sync });
        assert_eq!(s.call("import_pgn_text_into", args(true))["games"], 0);
        assert_eq!(s.call("import_pgn_text_into", args(false))["games"], 1);
    }

    #[test]
    fn a_game_is_saved_over_only_if_it_is_the_one_that_was_opened() {
        let s = Setup::new("update");
        let path = s.fill("db.sqdb");
        s.call("open_database", json!({ "path": path }));
        let start = sq_rules::Position::STARTPOS_FEN;
        let origin = format!("{start}|d2d4 d7d5");
        let save = |id: u32, origin: &str, moves: &str| {
            s.app.call(
                "update_game",
                json!({ "path": path, "id": id, "origin": origin,
                    "pgn": format!("[White \"C\"]\n[Black \"D\"]\n\n{moves} *\n") }),
            )
        };
        let r = save(2, &origin, "1. d4 d5 {Closed} (1... Nf6)").unwrap();
        assert_eq!(r["game"]["header"]["id"], 2);
        assert_eq!(r["game"]["annotated"]["nodes"][1]["comment"], "Closed");
        assert!(save(1, &origin, "1. d4").is_err());
        assert!(save(3, &origin, "1. d4").is_err());
        // Other moves: a new number, and the old version is gone.
        let r = save(2, &origin, "1. d4 d5 2. c4").unwrap();
        assert_eq!(r["game"]["header"]["id"], 3);
        assert_eq!(r["database"]["games"], 2);
        assert!(save(2, &origin, "1. d4").is_err());
    }

    #[test]
    fn a_game_the_board_could_not_show_whole_is_not_saved_over() {
        let s = Setup::new("unread");
        let path = s.path("db.sqdb");
        s.call(
            "import_pgn_text_into",
            json!({ "path": path, "name": "a.pgn",
                "text": "[White \"C\"]\n\n1. d4 d5 (1... -- 2. c4) 2. Nf3 *\n" }),
        );
        let start = sq_rules::Position::STARTPOS_FEN;
        let r = s.app.call(
            "update_game",
            json!({ "path": path, "id": 1, "origin": format!("{start}|d2d4 d7d5 g1f3"),
                "pgn": "[White \"C\"]\n\n1. d4 d5 2. Nf3 *\n" }),
        );
        assert!(r.unwrap_err().contains("cannot be read"));
    }

    #[test]
    fn details_are_changed() {
        let s = Setup::new("details");
        let path = s.fill("db.sqdb");
        let args = |result: &str| {
            json!({ "path": path, "id": 2, "white": "Carlsen,M", "black": "D",
                "white_elo": 2830, "black_elo": null, "event": "", "site": "Oslo",
                "date": "2024.05.??", "round": " ", "result": result, "eco": "D00" })
        };
        let r = s.call("update_game_details", args("0-1"));
        let h = &r["game"]["header"];
        assert_eq!(
            (&h["white"], &h["event"]),
            (&json!("Carlsen, M"), &json!("?"))
        );
        assert_eq!(
            (&h["result"], &h["date"]),
            (&json!("0-1"), &json!("2024.05.??"))
        );
        assert_eq!(h["round"], Value::Null);
        assert_eq!(r["game"]["annotated"]["nodes"][0]["comment"], "Solid");
        assert!(s.app.call("update_game_details", args("2-0")).is_err());
    }

    #[test]
    fn duplicates_and_names_are_found_and_put_right() {
        let s = Setup::new("clean");
        let path = s.path("clean.sqdb");
        let pgn = "[White \"Carlsen, Magnus\"]\n[Black \"Doe, Jane\"]\n[Date \"2021.03.04\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n[White \"Carlsen, M\"]\n[Black \"Doe, Jane\"]\n[Date \"2021.??.??\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n";
        s.call(
            "import_pgn_text_into",
            json!({ "path": path, "name": "a.pgn", "text": pgn }),
        );
        let found = s.call("find_duplicates", json!({ "path": path }));
        assert_eq!(found["extra"], json!([2]));
        assert_eq!(found["groups"][0][0]["white"], "Carlsen, Magnus");
        let names = s.call("similar_names", json!({ "path": path }));
        assert_eq!(names[0]["keep"]["name"], "Carlsen, Magnus");
        assert_eq!(names[0]["others"][0]["name"], "Carlsen, M");
        let r = s.call(
            "rename_players",
            json!({ "path": path, "names": [["Carlsen, M", "Carlsen, Magnus"]] }),
        );
        assert_eq!(r["games"], 1);
        assert_eq!(s.call("similar_names", json!({ "path": path })), json!([]));
        s.call("set_players", json!({ "path": path, "players": r["undo"] }));
        assert_eq!(s.call("similar_names", json!({ "path": path })), names);
        assert!(
            s.app
                .call(
                    "rename_players",
                    json!({ "path": path, "names": [["Doe, Jane", " "]] })
                )
                .is_err()
        );
    }
}
