//! 4Knights app: a Tauri window around the shared application API, for
//! desktop (macOS, Windows, Linux) and mobile (iOS, Android). The
//! interface calls a single command, `api`, with a command name and JSON
//! arguments; the work runs off the UI thread.

mod chesscom;
mod content;
mod puzzles;
mod weekly;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Condvar, Mutex, PoisonError};

use serde_json::Value;
use sq_app::App;
use tauri::Manager;

/// Work done once at start-up, off the main thread: opening the phone's
/// database, which can take a while (repairing its index after the app was
/// killed during an import, say). Done on the main thread it held up the
/// first frame, and iOS ends apps that take too long to start. Commands
/// that may touch the database wait for it.
#[derive(Default)]
struct Startup {
    state: Mutex<StartupState>,
    finished: Condvar,
}

#[derive(Default)]
struct StartupState {
    finished: bool,
    /// Why the phone database could not be opened, if it could not.
    error: Option<String>,
}

impl Startup {
    fn finish(&self, error: Option<String>) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.finished = true;
        state.error = error;
        self.finished.notify_all();
    }

    /// Waits until start-up has finished; returns its error, if any.
    fn wait(&self) -> Option<String> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        while !state.finished {
            state = self
                .finished
                .wait(state)
                .unwrap_or_else(PoisonError::into_inner);
        }
        state.error.clone()
    }
}

/// Commands that never touch the database, and so need not wait for
/// start-up. Any other (including new ones) waits.
fn needs_no_database(cmd: &str) -> bool {
    matches!(
        cmd,
        "info"
            | "catalog"
            | "position"
            | "play"
            | "game_state"
            | "end_game"
            | "analyse"
            | "bot_move"
            | "puzzle_move"
            | "puzzle_store"
            | "stored_puzzles"
            | "add_puzzles"
            | "stop_puzzles"
            | "remove_puzzles"
    )
}

#[tauri::command]
async fn api(
    state: tauri::State<'_, Arc<App>>,
    startup: tauri::State<'_, Arc<Startup>>,
    cmd: String,
    args: Value,
) -> Result<Value, String> {
    let app = Arc::clone(&state);
    let startup = Arc::clone(&startup);
    let name = cmd.clone();
    // On a thread of its own: commands can take seconds (an analysis, an
    // import), and waiting for start-up blocks.
    tauri::async_runtime::spawn_blocking(move || {
        if needs_no_database(&cmd) {
            return app.call(&cmd, args);
        }
        let error = startup.wait();
        if cmd == "startup_error" {
            return Ok(error.map_or(Value::Null, Value::String));
        }
        app.call(&cmd, args)
    })
    .await
    .map_err(|e| format!("The {name} command failed: {e}"))?
}

/// Where the phone and tablet apps keep their games: one database in the
/// app's private storage (Application Support on iOS, the app's internal
/// files on Android), never seen by other apps.
fn open_phone_database(handle: &tauri::AppHandle, app: &App) -> Result<(), String> {
    let dir = handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("The app's storage could not be found: {e}"))?
        .join("My games");
    app.open_database(&dir.display().to_string()).map(drop)
}

/// The games of the Masters Chess Database, inside the program itself, so
/// that every platform has them, phones included (an Android app cannot read
/// its own resources as plain files).
static MCD_GAMES: &[u8] = include_bytes!("../../../../data/mcd/mcd.pgn.zst");

/// Sets up the databases that come with the program: where they are kept
/// (the app's data folder), and makes any that is not there yet, off the main
/// thread. The games are part of the program; the database made from them is
/// the user's copy, made once.
fn set_up_bundled_databases(handle: &tauri::AppHandle, app: Arc<App>) {
    let Ok(data) = handle.path().app_data_dir() else {
        return;
    };
    let dir = data.join("Databases");
    let staging = dir.join("staging");
    app.set_catalog(dir, staging.clone());
    std::thread::spawn(move || {
        let installed = |app: &App| {
            app.call("catalog", serde_json::json!({}))
                .ok()
                .and_then(|l| l[0]["installed"].as_bool())
                .unwrap_or(false)
        };
        if installed(&app) {
            return;
        }
        let result = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
            std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
            std::fs::write(staging.join("mcd.pgn.zst"), MCD_GAMES).map_err(|e| e.to_string())?;
            app.call("catalog_install", serde_json::json!({ "id": "mcd" }))
                .map(|_| ())
        }));
        let _ = std::fs::remove_dir_all(&staging);
        match result {
            Ok(Err(e)) => eprintln!("the bundled database was not installed: {e}"),
            Err(_) => eprintln!("installing the bundled database failed"),
            Ok(Ok(())) => {}
        }
    });
}

/// The application state. Only the desktop app may run other chess engines
/// (programs the user picks); phones cannot, and `sq serve` does not offer it
/// to whatever can reach its port.
fn desktop_app() -> App {
    let app = App::new();
    if cfg!(desktop) {
        app.allow_external_engines();
    }
    app
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Links in the app (the source, release notes) open in the browser.
        .plugin(tauri_plugin_opener::init());
    // The app replaces itself on desktop; the phone apps update through the stores.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    builder
        .manage(Arc::new(desktop_app()))
        .manage(Arc::new(Startup::default()))
        .setup(|app| {
            let startup = Arc::clone(&app.state::<Arc<Startup>>());
            if let Ok(data) = app.path().app_data_dir() {
                let state = app.state::<Arc<App>>();
                state.set_puzzle_store(data.join("puzzles.sqlite"));
            }
            set_up_bundled_databases(app.handle(), Arc::clone(&app.state::<Arc<App>>()));
            // Phones and tablets have no folders to choose from: games live
            // in one database inside the app's own storage.
            if cfg!(mobile) {
                let handle = app.handle().clone();
                let state = Arc::clone(&app.state::<Arc<App>>());
                std::thread::spawn(move || {
                    // Whatever happens, start-up finishes, or every
                    // database command would wait for ever.
                    let error =
                        catch_unwind(AssertUnwindSafe(|| open_phone_database(&handle, &state)))
                            .unwrap_or_else(|_| Err("Opening the games database failed.".into()))
                            .err();
                    if let Some(e) = &error {
                        eprintln!("could not open the games database: {e}");
                    }
                    startup.finish(error);
                });
            } else {
                startup.finish(None);
            }
            #[cfg(target_os = "macos")]
            quit_by_closing(app.handle())?;
            #[cfg(target_os = "ios")]
            if let Some(window) = app.get_webview_window("main") {
                fill_screen_on_ios(&window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            api,
            chesscom::chesscom_games,
            weekly::weekly_latest,
            weekly::weekly_issue,
            puzzles::puzzles_fetch,
            puzzles::puzzle_sets,
            puzzles::puzzles_install,
            content::content_list,
            content::content_install
        ])
        .run(tauri::generate_context!())
        .expect("error while running 4Knights");
}

/// The usual menu bar, with a Quit that closes the window. The system's own
/// ends the program at once, so the page could not ask first about games that
/// are not saved.
#[cfg(target_os = "macos")]
fn quit_by_closing(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    let Some(own) = items.first().and_then(|m| m.as_submenu()) else {
        return Ok(());
    };
    let last = own.items()?.len().saturating_sub(1);
    own.remove_at(last)?;
    let name = &app.package_info().name;
    let quit = MenuItem::with_id(app, "quit", format!("Quit {name}"), true, Some("Cmd+Q"))?;
    own.append(&quit)?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id() == "quit" {
            let closing = app.get_webview_window("main").map(|w| w.close());
            if !matches!(closing, Some(Ok(()))) {
                app.exit(0);
            }
        }
    });
    Ok(())
}

/// Lets the page draw edge to edge and handle the safe areas itself (it
/// uses `env(safe-area-inset-*)`). With UIKit's automatic inset
/// adjustment the page is drawn from the top but touches are shifted by
/// the inset, so taps near the bottom miss.
#[cfg(target_os = "ios")]
fn fill_screen_on_ios(window: &tauri::WebviewWindow) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let _ = window.with_webview(|webview| unsafe {
        let wk = webview.inner() as *mut AnyObject;
        let scroll: *mut AnyObject = msg_send![wk, scrollView];
        // UIScrollViewContentInsetAdjustmentBehaviorNever
        let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: 2isize];
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn commands_wait_for_start_up_and_see_its_error() {
        let startup = Arc::new(Startup::default());
        let waiter = {
            let startup = Arc::clone(&startup);
            std::thread::spawn(move || startup.wait())
        };
        std::thread::sleep(Duration::from_millis(100));
        assert!(!waiter.is_finished());
        startup.finish(Some("disk full".into()));
        assert_eq!(waiter.join().unwrap().as_deref(), Some("disk full"));
        assert_eq!(startup.wait().as_deref(), Some("disk full"));
    }

    #[test]
    fn only_commands_that_never_touch_the_database_skip_the_wait() {
        for cmd in ["position", "play", "analyse", "bot_move", "info"] {
            assert!(needs_no_database(cmd), "{cmd}");
        }
        for cmd in [
            "database_info",
            "open_database",
            "tree",
            "puzzles",
            "startup_error",
            "a_new_command",
        ] {
            assert!(!needs_no_database(cmd), "{cmd}");
        }
    }
}
