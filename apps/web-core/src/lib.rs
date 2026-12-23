//! The core of 4Knights as a WebAssembly module, for the website.
//!
//! It answers the same commands as the app (`sq_app::App::call`), inside a
//! worker of the page: nobody's games are handled by the server. The page
//! gives it a small WASI with files kept in memory and saved in the browser
//! (see `src/web/` in the client). There are no threads and no processes:
//! what needs them says so, and Stockfish runs in a worker of its own.

use std::cell::RefCell;

use sq_app::App;

#[link(wasm_import_module = "page")]
unsafe extern "C" {
    /// Takes a report of the analysis under way, `{"fen": …, "found": …}`.
    fn report(at: *const u8, len: usize);
}

thread_local! {
    static APP: App = App::new();
    static ANSWER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Room for a text of `len` bytes, which the page fills and hands to
/// [`sq_call`] or [`sq_start`]; those free it.
#[unsafe(no_mangle)]
pub extern "C" fn sq_room(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// Takes back what [`sq_room`] gave out.
///
/// # Safety
/// `at` comes from `sq_room(len)` and is used once.
unsafe fn taken(at: *mut u8, len: usize) -> String {
    let bytes = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, len)) };
    String::from_utf8_lossy(&bytes).into_owned()
}

fn answer(text: String) -> usize {
    ANSWER.with(|a| {
        *a.borrow_mut() = text.into_bytes();
        a.borrow().len()
    })
}

/// Where the last answer starts.
#[unsafe(no_mangle)]
pub extern "C" fn sq_answer() -> *const u8 {
    ANSWER.with(|a| a.borrow().as_ptr())
}

/// The folder for the app's own databases. Called once, first.
///
/// # Safety
/// As for [`sq_call`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sq_start(at: *mut u8, len: usize) {
    let folder = std::path::PathBuf::from(unsafe { taken(at, len) });
    APP.with(|a| {
        a.set_catalog(folder.join("installed"), folder.join("none"));
        a.set_puzzle_store(folder.join("puzzles.sqlite"));
        a.watch_analysis(|fen, found| {
            let text = serde_json::json!({ "fen": fen, "found": found }).to_string();
            unsafe { report(text.as_ptr(), text.len()) };
        });
    });
}

/// Runs a command given as `{"cmd": …, "args": …}` and returns the length
/// of its answer, `{"ok": …}` or `{"error": …}`, found at [`sq_answer`].
///
/// # Safety
/// `at` comes from `sq_room(len)` and is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sq_call(at: *mut u8, len: usize) -> usize {
    let text = unsafe { taken(at, len) };
    let mut request: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => return answer(serde_json::json!({ "error": e.to_string() }).to_string()),
    };
    let args = request["args"].take();
    let cmd = request["cmd"].as_str().unwrap_or_default();
    let result = APP.with(|a| a.call(cmd, args));
    answer(match result {
        Ok(v) => serde_json::json!({ "ok": v }).to_string(),
        Err(e) => serde_json::json!({ "error": e.to_string() }).to_string(),
    })
}
