//! Public games from chess.com. Its servers turn away web views that do not
//! say what they are, so the app asks for them itself, by its own name.
//! Nothing is sent but the player's name.

use serde::Serialize;

/// A busy month of blitz is a few megabytes.
const MAX_BYTES: u64 = 100_000_000;

#[derive(Serialize)]
pub struct Answer {
    status: u16,
    body: String,
}

/// Whether `path` is one of the two pages asked for: a player's list of
/// months, or the games of one. Nothing else can be fetched through here.
fn allowed(path: &str) -> bool {
    let digits = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
    let parts: Vec<&str> = path.split('/').collect();
    let [user, "games", rest @ ..] = parts.as_slice() else {
        return false;
    };
    (2..=30).contains(&user.len())
        && user
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && match rest {
            ["archives"] => true,
            [year, month, "pgn"] => digits(year, 4) && digits(month, 2),
            _ => false,
        }
}

fn fetch(path: &str) -> Result<Answer, String> {
    if !allowed(path) {
        return Err("That is not a Chess.com player's games.".into());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(std::time::Duration::from_secs(15)))
        .timeout_recv_response(Some(std::time::Duration::from_secs(30)))
        .https_only(true)
        .http_status_as_error(false)
        .user_agent(concat!("4Knights/", env!("CARGO_PKG_VERSION")))
        .build()
        .into();
    let mut answer = agent
        .get(format!("https://api.chess.com/pub/player/{path}"))
        .call()
        .map_err(|e| format!("Could not reach chess.com: {e}"))?;
    let status = answer.status().as_u16();
    let body = answer
        .body_mut()
        .with_config()
        .limit(MAX_BYTES)
        .read_to_string()
        .map_err(|e| format!("Could not read the answer of chess.com: {e}"))?;
    Ok(Answer { status, body })
}

/// Fetches a page of a player's public games.
#[tauri::command]
pub async fn chesscom_games(path: String) -> Result<Answer, String> {
    tauri::async_runtime::spawn_blocking(move || fetch(&path))
        .await
        .map_err(|e| format!("Fetching from chess.com failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_players_games_can_be_asked_for() {
        for good in ["erik/games/archives", "a-b_1/games/2026/12/pgn"] {
            assert!(allowed(good), "{good}");
        }
        for bad in [
            "",
            "erik",
            "erik/games",
            "../games/archives",
            "a/games/archives",
            "erik/games/archives/",
            "erik/games/2026/1/pgn",
            "erik/games/2026/12",
            "erik?x/games/archives",
            "e@evil.test/games/archives",
            "erik/games/../../pgn",
        ] {
            assert!(!allowed(bad), "{bad}");
        }
    }

    /// Asks chess.com itself: `cargo test -p sq-client -- --ignored`.
    #[test]
    #[ignore = "needs the internet"]
    fn chess_com_answers() {
        let a = fetch("erik/games/archives").unwrap();
        assert_eq!(a.status, 200, "{}", &a.body[..a.body.len().min(200)]);
        assert!(a.body.contains("archives"));
        assert_eq!(
            fetch("zzqqxxnotthere99/games/archives").unwrap().status,
            404
        );
    }
}
