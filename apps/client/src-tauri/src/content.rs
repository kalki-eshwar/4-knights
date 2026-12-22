//! Content that arrives after the app is installed: game collections,
//! opening books and engines, published upstream as a signed manifest
//! (`content.json`) next to the app's releases.
//!
//! The manifest is trusted only if its signature verifies against the same
//! public key that signs app updates, so a hijacked download host cannot
//! hand out a program the app would run. Files are checked against the
//! manifest's SHA-256 before they are kept. The interface never supplies a
//! URL: it names a pack, and the URL comes from the verified manifest.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};

/// The public half of the update signing key (the same one as in
/// `tauri.conf.json`, base64 of the minisign public key file).
pub const PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDRERDMzQzBCNDcxMUM0MzQKUldRMHhCRkhDenpUVFMzMzErQ3ljN1hzOGFUU2s4aVZJQjl5QmRvdlBxMHhrSGFFRlhGRGpPQ2QK";

/// Where the manifest is published. Forks can build against their own.
const MANIFEST_URL: &str = match option_env!("FOURKNIGHTS_CONTENT_URL") {
    Some(url) => url,
    None => "https://github.com/kalki-eshwar/4-knights/releases/download/content/content.json",
};

const MAX_MANIFEST_BYTES: u64 = 4 * 1024 * 1024;
/// Books are small JSON files handed to the interface as text.
const MAX_BOOK_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct File_ {
    /// `None` for every platform, else `darwin-aarch64`, `windows-x86_64`, …
    #[serde(default)]
    pub platform: Option<String>,
    pub name: String,
    pub url: String,
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Pack {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// `games` (a PGN file, optionally .zst or .gz), `book` (a 4knights-book
    /// JSON file), `engine` (a UCI engine program; desktop only), `database`
    /// (one of the built-in databases, named by `database`) or
    /// `puzzles` (offered on the Puzzles screen: see `puzzles.rs`).
    pub kind: String,
    /// For `games`: the database it is added to (`ocd`, the Open Chess
    /// Database); without it the games go into the user's own database.
    #[serde(default)]
    pub database: Option<String>,
    pub version: String,
    /// For `puzzles`: how many there are.
    #[serde(default)]
    pub puzzles: u64,
    pub files: Vec<File_>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Manifest {
    pub format: u32,
    pub packs: Vec<Pack>,
}

/// What the interface sees of a pack: the one file for this machine.
#[derive(Debug, Serialize)]
pub struct Offer {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub database: Option<String>,
    pub version: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
pub struct Installed {
    pub id: String,
    pub version: String,
    pub kind: String,
    pub database: Option<String>,
    pub name: String,
    pub path: String,
    /// The file's text, for books.
    pub text: Option<String>,
}

#[derive(Clone, Serialize)]
struct Progress {
    id: String,
    done: u64,
    total: u64,
}

/// `darwin-aarch64`, `windows-x86_64`, `linux-x86_64`, …
fn platform() -> String {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        other => other,
    };
    format!("{os}-{}", std::env::consts::ARCH)
}

fn file_for<'a>(pack: &'a Pack, platform: &str) -> Option<&'a File_> {
    pack.files
        .iter()
        .find(|f| f.platform.as_deref() == Some(platform))
        .or_else(|| pack.files.iter().find(|f| f.platform.is_none()))
}

/// Whether this build may use a pack of this kind at all.
fn kind_allowed(kind: &str) -> bool {
    match kind {
        "games" | "book" | "database" => true,
        // Phones cannot run programs the user adds.
        "engine" => cfg!(desktop),
        _ => false,
    }
}

/// Names that cannot step out of the folder they are placed in.
fn safe_name(name: &str) -> Result<&str, String> {
    let ok = !name.is_empty()
        && name.len() <= 100
        && name != "."
        && name != ".."
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '));
    if ok {
        Ok(name)
    } else {
        Err(format!("The content name {name:?} is not allowed."))
    }
}

fn decode_text(maybe_base64: &str) -> Result<String, String> {
    let t = maybe_base64.trim();
    if t.starts_with("untrusted comment:") {
        return Ok(t.to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(t)
        .map_err(|e| format!("The signature is not readable: {e}"))?;
    String::from_utf8(bytes).map_err(|e| format!("The signature is not readable: {e}"))
}

/// Checks `data` against a detached minisign signature made with the update key.
pub fn verify(data: &[u8], signature: &str, public_key: &str) -> Result<(), String> {
    let pk = minisign_verify::PublicKey::decode(&decode_text(public_key)?)
        .map_err(|e| format!("The built-in update key is invalid: {e}"))?;
    let sig = minisign_verify::Signature::decode(&decode_text(signature)?)
        .map_err(|e| format!("The content signature is invalid: {e}"))?;
    pk.verify(data, &sig, false)
        .map_err(|_| "The content list is not signed by 4Knights and was ignored.".to_string())
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(std::time::Duration::from_secs(15)))
        .timeout_recv_response(Some(std::time::Duration::from_secs(30)))
        .https_only(true)
        .build()
        .into()
}

fn fetch_signed_manifest(url: &str, public_key: &str) -> Result<Manifest, String> {
    let agent = agent();
    let get = |u: &str| -> Result<Vec<u8>, String> {
        agent
            .get(u)
            .call()
            .map_err(|e| format!("Could not reach {u}: {e}"))?
            .into_body()
            .with_config()
            .limit(MAX_MANIFEST_BYTES)
            .read_to_vec()
            .map_err(|e| format!("Could not read {u}: {e}"))
    };
    let body = get(url)?;
    let sig = String::from_utf8(get(&format!("{url}.sig"))?)
        .map_err(|_| "The content signature is not text.".to_string())?;
    verify(&body, &sig, public_key)?;
    let manifest: Manifest =
        serde_json::from_slice(&body).map_err(|e| format!("The content list is damaged: {e}"))?;
    if manifest.format != 1 {
        return Err("The content list is from a newer 4Knights; update the app first.".into());
    }
    Ok(manifest)
}

/// The ready-made sets of puzzles, each with its one file.
pub fn puzzle_packs() -> Result<Vec<(Pack, File_)>, String> {
    let manifest = fetch_signed_manifest(MANIFEST_URL, PUBLIC_KEY)?;
    Ok(puzzle_packs_of(manifest))
}

fn puzzle_packs_of(manifest: Manifest) -> Vec<(Pack, File_)> {
    let usable = |p: &Pack| p.kind == "puzzles" && (1..sq_app::MOST_PUZZLES).contains(&p.puzzles);
    let packs = manifest.packs.into_iter().filter(usable);
    packs
        .filter_map(|p| p.files.first().cloned().map(|f| (p, f)))
        .collect()
}

/// Downloads `file` to `dest`, reporting progress and checking its hash.
fn download(
    file: &File_,
    dest: &Path,
    mut progress: impl FnMut(u64, u64),
    limit: Option<u64>,
) -> Result<(), String> {
    let response = agent()
        .get(&file.url)
        .config()
        .timeout_recv_body(Some(std::time::Duration::from_secs(3600)))
        .build()
        .call()
        .map_err(|e| format!("The download failed: {e}"))?;
    let total = response
        .body()
        .content_length()
        .filter(|n| *n > 0)
        .unwrap_or(file.size);
    if let Some(limit) = limit
        && total > limit
    {
        return Err("The file is larger than this app accepts.".into());
    }
    let part = dest.with_extension("part");
    let result = (|| {
        let mut reader = response.into_body().into_reader();
        let mut out = File::create(&part).map_err(|e| format!("Could not save the file: {e}"))?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        let mut done = 0u64;
        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("The download was interrupted: {e}"))?;
            if n == 0 {
                break;
            }
            done += n as u64;
            if let Some(limit) = limit
                && done > limit
            {
                return Err("The file is larger than this app accepts.".to_string());
            }
            hasher.update(&buf[..n]);
            out.write_all(&buf[..n])
                .map_err(|e| format!("Could not save the file: {e}"))?;
            progress(done, total);
        }
        out.flush()
            .map_err(|e| format!("Could not save the file: {e}"))?;
        let hash: String = hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if !hash.eq_ignore_ascii_case(file.sha256.trim()) {
            return Err(
                "The downloaded file does not match its checksum and was discarded.".into(),
            );
        }
        Ok(())
    })();
    match result {
        Ok(()) => fs::rename(&part, dest).map_err(|e| format!("Could not save the file: {e}")),
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

#[cfg(unix)]
fn make_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("Could not make the program runnable: {e}"))
}

#[cfg(not(unix))]
fn make_executable(_: &Path) -> Result<(), String> {
    Ok(())
}

fn content_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("The app's storage could not be found: {e}"))?
        .join("content"))
}

/// The packs offered for this machine.
#[tauri::command]
pub async fn content_list() -> Result<Vec<Offer>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let manifest = fetch_signed_manifest(MANIFEST_URL, PUBLIC_KEY)?;
        let platform = platform();
        Ok(manifest
            .packs
            .iter()
            .filter(|p| kind_allowed(&p.kind))
            .filter_map(|p| {
                file_for(p, &platform).map(|f| Offer {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    description: p.description.clone(),
                    kind: p.kind.clone(),
                    database: p.database.clone(),
                    version: p.version.clone(),
                    size: f.size,
                })
            })
            .collect())
    })
    .await
    .map_err(|e| format!("Checking for content failed: {e}"))?
}

/// Downloads and verifies a pack. Progress arrives as `content-progress` events.
#[tauri::command]
pub async fn content_install(app: tauri::AppHandle, id: String) -> Result<Installed, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // The manifest is fetched again, so that the URL and hash come from
        // a verified list and never from the interface.
        let manifest = fetch_signed_manifest(MANIFEST_URL, PUBLIC_KEY)?;
        let pack = manifest
            .packs
            .iter()
            .find(|p| p.id == id && kind_allowed(&p.kind))
            .ok_or("That content is not offered any more.")?;
        let file =
            file_for(pack, &platform()).ok_or("That content is not offered for this device.")?;
        let dir = content_dir(&app)?
            .join(safe_name(&pack.id)?)
            .join(safe_name(&pack.version)?);
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Could not create the content folder: {e}"))?;
        let dest = dir.join(safe_name(&file.name)?);
        let emit = |done, total| {
            let _ = app.emit(
                "content-progress",
                Progress {
                    id: pack.id.clone(),
                    done,
                    total,
                },
            );
        };
        let limit = (pack.kind == "book").then_some(MAX_BOOK_BYTES);
        download(file, &dest, emit, limit)?;
        if pack.kind == "engine" {
            make_executable(&dest)?;
        }
        if pack.kind == "database" {
            // Made here, so that the file it is made from can go again.
            let id = pack.database.as_deref().unwrap_or(&pack.id);
            let made = app.state::<Arc<sq_app::App>>().call(
                "catalog_install",
                serde_json::json!({ "id": id, "path": dest.display().to_string() }),
            );
            let _ = fs::remove_file(&dest);
            made?;
        }
        let text = if pack.kind == "book" {
            Some(
                fs::read_to_string(&dest)
                    .map_err(|e| format!("The book could not be read: {e}"))?,
            )
        } else {
            None
        };
        Ok(Installed {
            id: pack.id.clone(),
            version: pack.version.clone(),
            kind: pack.kind.clone(),
            database: pack.database.clone(),
            name: pack.name.clone(),
            path: dest.display().to_string(),
            text,
        })
    })
    .await
    .map_err(|e| format!("The download failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(files: Vec<File_>) -> Pack {
        Pack {
            id: "p".into(),
            name: "P".into(),
            description: String::new(),
            kind: "games".into(),
            database: None,
            version: "1".into(),
            puzzles: 0,
            files,
        }
    }

    fn file(platform: Option<&str>) -> File_ {
        File_ {
            platform: platform.map(str::to_string),
            name: "f.pgn".into(),
            url: "https://example.com/f".into(),
            sha256: "00".into(),
            size: 1,
        }
    }

    #[test]
    fn a_file_for_this_platform_beats_the_one_for_all() {
        let p = pack(vec![file(None), file(Some("darwin-aarch64"))]);
        assert_eq!(
            file_for(&p, "darwin-aarch64").unwrap().platform.as_deref(),
            Some("darwin-aarch64")
        );
        assert!(file_for(&p, "linux-x86_64").unwrap().platform.is_none());
        let only = pack(vec![file(Some("windows-x86_64"))]);
        assert!(file_for(&only, "linux-x86_64").is_none());
    }

    #[test]
    fn names_cannot_leave_their_folder() {
        for bad in ["", "..", ".", "a/b", "a\\b", "../x", "x\0y"] {
            assert!(safe_name(bad).is_err(), "{bad:?}");
        }
        assert_eq!(safe_name("stockfish-17.1.exe"), Ok("stockfish-17.1.exe"));
        assert!(safe_name("2026.12.1").is_ok());
    }

    #[test]
    fn unknown_kinds_are_not_offered() {
        assert!(kind_allowed("games") && kind_allowed("book") && kind_allowed("database"));
        assert!(!kind_allowed("script"));
    }

    #[test]
    fn puzzle_sets_are_offered_apart_from_the_rest() {
        // They are not for the list in Settings, which would import them as something else.
        assert!(!kind_allowed("puzzles"));
        let set = |kind: &str, puzzles| Pack {
            kind: kind.into(),
            puzzles,
            ..pack(vec![file(None)])
        };
        let packs = vec![set("games", 5), set("puzzles", 0), set("puzzles", 100)];
        let found = puzzle_packs_of(Manifest { format: 1, packs });
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0.puzzles, 100);
    }

    #[test]
    fn a_manifest_signed_by_someone_else_is_refused() {
        let err = verify(b"{}", "not a signature", PUBLIC_KEY).unwrap_err();
        assert!(err.contains("signature"), "{err}");
    }

    #[test]
    fn the_built_in_key_is_a_valid_minisign_key() {
        // A well-formed key and a signature that cannot match must fail on
        // the signature, not on the key.
        let sig = "untrusted comment: x\nRUQ0xBFHCzzTTQ1oQ1ZC5fhzTt2dmrhYDDV8ynG9bWQ7UfKvLs+FQ+G7\ntrusted comment: t\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==\n";
        let err = verify(b"{}", sig, PUBLIC_KEY).unwrap_err();
        assert!(!err.contains("built-in update key"), "{err}");
    }

    /// Made with `tauri signer sign` and the real update key.
    const SIGNED: &[u8] = br#"{"format":1,"packs":[]}"#;
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRMHhCRkhDenpUVFYvSGg3WUE3V25zYXNUcjJaVTducjVjblUrR1RxZDFSSnNud2tBdjByZ2ZYR2loNml6dkVPb3ZVTW0xNU1qUWkvbWNUV05wa08zR0trWXNLaGYwdndZPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NzQyNjk5CWZpbGU6bS5qc29uCjlnOTQ2cWRQWkpQQXRiZHZ5QllLTFVuclJTeUE0ZXdobzJ4OVNLWVpPdDhCa0dVVXBZWjBwRFRpcmhabjNGWTJrRGFsR3AzR3JWcWJySTVuMlZBN0R3PT0K";

    #[test]
    fn a_manifest_signed_with_the_update_key_verifies_and_a_changed_one_does_not() {
        verify(SIGNED, SIGNATURE, PUBLIC_KEY).unwrap();
        assert!(verify(br#"{"format":1,"packs":[{}]}"#, SIGNATURE, PUBLIC_KEY).is_err());
    }
}
