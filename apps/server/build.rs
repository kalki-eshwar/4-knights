//! Puts the website into the program: every file under `SQ_WEBSITE_DIR` (the
//! client's `npm run build:web`), with a compressed copy where that is
//! smaller. Without it the server has no website, only online play.

use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::{env, fs};

fn files(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("SQ_WEBSITE_DIR {}: {e}", dir.display()))
        .flatten()
        .map(|e| e.path())
        .collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            files(&path, out);
        } else {
            out.push(path);
        }
    }
}

fn kind(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "webmanifest" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=SQ_WEBSITE_DIR");
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let mut table = String::from("static PAGES: &[Page] = &[\n");
    if let Some(dir) = env::var_os("SQ_WEBSITE_DIR").filter(|d| !d.is_empty()) {
        let dir = fs::canonicalize(&dir).expect("SQ_WEBSITE_DIR is a folder");
        println!("cargo:rerun-if-changed={}", dir.display());
        let mut all = Vec::new();
        files(&dir, &mut all);
        assert!(
            all.iter().any(|f| *f == dir.join("index.html")),
            "SQ_WEBSITE_DIR has no index.html"
        );
        for (i, file) in all.iter().enumerate() {
            let plain = fs::read(file).expect("a file of the website");
            let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
            gz.write_all(&plain).expect("compress");
            let gz = gz.finish().expect("compress");
            let squeezed = if gz.len() < plain.len() * 9 / 10 {
                let to = out.join(format!("page-{i}.gz"));
                fs::write(&to, gz).expect("write a compressed page");
                format!("Some(include_bytes!({to:?}))")
            } else {
                "None".into()
            };
            let path = file.strip_prefix(&dir).expect("inside the folder");
            let path = format!("/{}", path.to_string_lossy().replace('\\', "/"));
            writeln!(
                table,
                "Page {{ path: {path:?}, kind: {:?}, plain: include_bytes!({file:?}), gz: {squeezed} }},",
                kind(file)
            )
            .expect("write");
        }
    }
    table.push_str("];\n");
    fs::write(out.join("website.rs"), table).expect("write the website's table");
}
