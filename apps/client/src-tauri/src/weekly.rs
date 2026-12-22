//! The Week in Chess: a free file of the week's tournament games, every
//! week since 1994, by Mark Crowther (theweekinchess.com). It is free for
//! personal use only, so nothing of it comes with the program: the user's
//! copy fetches the issues they ask for, from the site itself.

use std::io::{Cursor, Read};
use std::time::Duration;

/// An issue is a few megabytes packed, and some ten unpacked.
const MAX_ZIP: u64 = 50_000_000;
const MAX_PGN: u64 = 200_000_000;
/// The first issue whose games the site offers.
const FIRST: u32 = 920;

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_global(Some(Duration::from_secs(300)))
        .https_only(true)
        .http_status_as_error(false)
        .user_agent(concat!("4Knights/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

fn get(address: &str, most: u64) -> Result<Vec<u8>, String> {
    let mut answer = agent()
        .get(address)
        .call()
        .map_err(|e| format!("Could not reach theweekinchess.com: {e}"))?;
    match answer.status().as_u16() {
        200 => {}
        404 => return Err("The site does not have that issue.".into()),
        n => return Err(format!("theweekinchess.com answered {n}.")),
    }
    answer
        .body_mut()
        .with_config()
        .limit(most)
        .read_to_vec()
        .map_err(|e| format!("The download from theweekinchess.com broke off: {e}"))
}

/// The number of the newest issue whose games are linked on the page.
fn latest_in(page: &str) -> Option<u32> {
    page.split("/twic")
        .skip(1)
        .filter_map(|rest| {
            let (number, after) = rest.split_at(rest.find(|c: char| !c.is_ascii_digit())?);
            after.starts_with("g.zip").then(|| number.parse().ok())?
        })
        .filter(|n| (FIRST..100_000).contains(n))
        .max()
}

/// The games in an issue's file.
fn unpack(zip: Vec<u8>) -> Result<String, String> {
    let bad = |e: &dyn std::fmt::Display| format!("The issue's file cannot be read: {e}");
    let mut archive = zip::ZipArchive::new(Cursor::new(zip)).map_err(|e| bad(&e))?;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| bad(&e))?;
        let named = file.name().map_err(|e| bad(&e))?;
        if !named.to_ascii_lowercase().ends_with(".pgn") {
            continue;
        }
        let mut bytes = Vec::new();
        (&mut file)
            .take(MAX_PGN + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| bad(&e))?;
        if bytes.len() as u64 > MAX_PGN {
            return Err("The issue's file is far larger than an issue is.".into());
        }
        return Ok(sq_pgn::decode_text(&bytes).into_owned());
    }
    Err("The issue's file has no games in it.".into())
}

async fn off_thread<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("Fetching the weekly games failed: {e}"))?
}

/// The number of the newest issue.
#[tauri::command]
pub async fn weekly_latest() -> Result<u32, String> {
    off_thread(|| {
        let page = get("https://theweekinchess.com/twic", 5_000_000)?;
        latest_in(&String::from_utf8_lossy(&page))
            .ok_or_else(|| "No issues were found on theweekinchess.com.".into())
    })
    .await
}

/// The games of one issue, as PGN.
#[tauri::command]
pub async fn weekly_issue(number: u32) -> Result<String, String> {
    if !(FIRST..100_000).contains(&number) {
        return Err("There is no such issue.".into());
    }
    off_thread(move || {
        unpack(get(
            &format!("https://theweekinchess.com/zips/twic{number}g.zip"),
            MAX_ZIP,
        )?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn the_newest_issue_is_found_on_the_page() {
        let page = r#"<a href="https://theweekinchess.com/zips/twic1674g.zip">PGN</a>
            <a href="https://theweekinchess.com/zips/twic1676g.zip">PGN</a>
            <a href="https://theweekinchess.com/zips/twic1677c6.zip">other</a>
            <a href="https://theweekinchess.com/html/twic1678.html">read</a> /twic"#;
        assert_eq!(latest_in(page), Some(1676));
        assert_eq!(latest_in("<a href='/zips/twic99999999999g.zip'>"), None);
        assert_eq!(latest_in(""), None);
    }

    fn zip_of(name: &str, bytes: &[u8]) -> Vec<u8> {
        let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
        out.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        out.write_all(bytes).unwrap();
        out.finish().unwrap().into_inner()
    }

    #[test]
    fn the_games_are_unpacked() {
        // Older issues are not in UTF-8.
        let pgn = b"[White \"M\xfcller\"]\n\n1. e4 *\n";
        let text = unpack(zip_of("twic920.pgn", pgn)).unwrap();
        assert_eq!(text, "[White \"Müller\"]\n\n1. e4 *\n");
        assert!(unpack(zip_of("read.me", pgn)).is_err());
        assert!(unpack(b"<html>".to_vec()).is_err());
    }

    /// Asks the site itself: `cargo test -p sq-client -- --ignored`.
    #[test]
    #[ignore = "needs the internet"]
    fn the_site_answers() {
        let page = get("https://theweekinchess.com/twic", 5_000_000).unwrap();
        assert!(latest_in(&String::from_utf8_lossy(&page)).unwrap() > 1600);
    }
}
