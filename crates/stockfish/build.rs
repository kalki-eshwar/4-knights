//! Builds Stockfish from `vendor/stockfish` for the CPU this is built for.
//!
//! The engine is compiled once per CPU level (for example without and with
//! AVX2) and the right copy is chosen when the program starts, so one build
//! runs everywhere and is fast where it can be. The network (about 98 MB) is
//! not in git: it is fetched the first time and checked against a pinned
//! SHA-256, or taken from the file named in `SQ_STOCKFISH_NET`.

use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

const NET_NAME: &str = "nn-1a298aa575a0.nnue";
const NET_SHA256: &str = "1a298aa575a085434d29027978dc36867fe9c5bcea9376654b7a8eba1e52dfc2";
/// Where the network can be had; the pinned SHA-256 vouches for whichever answers.
const NET_URLS: &[&str] = &[
    "https://tests.stockfishchess.org/api/nn/nn-1a298aa575a0.nnue",
    "https://github.com/official-stockfish/networks/raw/master/nn-1a298aa575a0.nnue",
];

struct Variant {
    name: &'static str,
    flags: &'static [&'static str],
}

fn variants(arch: &str, os: &str) -> &'static [Variant] {
    match arch {
        "x86_64" => &[
            Variant {
                name: "sse41",
                flags: &[
                    "-DUSE_POPCNT",
                    "-DUSE_SSE41",
                    "-DUSE_SSSE3",
                    "-DUSE_SSE2",
                    "-msse4.1",
                    "-mssse3",
                    "-mpopcnt",
                ],
            },
            Variant {
                name: "avx2",
                flags: &[
                    "-DUSE_POPCNT",
                    "-DUSE_AVX2",
                    "-DUSE_SSE41",
                    "-DUSE_SSSE3",
                    "-DUSE_SSE2",
                    "-mavx2",
                    "-mbmi",
                    "-msse4.1",
                    "-mssse3",
                    "-mpopcnt",
                ],
            },
        ],
        // Apple silicon always has the dot-product instructions; phones
        // older than the A13 do not, so iOS gets the plain NEON build.
        "aarch64" if os == "macos" => &[Variant {
            name: "dotprod",
            flags: &[
                "-DUSE_POPCNT",
                "-DUSE_NEON=8",
                "-DUSE_NEON_DOTPROD",
                "-march=armv8.2-a+dotprod",
            ],
        }],
        "aarch64" if os == "ios" => &[Variant {
            name: "neon",
            flags: &["-DUSE_POPCNT", "-DUSE_NEON=8"],
        }],
        "aarch64" => &[
            Variant {
                name: "neon",
                flags: &["-DUSE_POPCNT", "-DUSE_NEON=8"],
            },
            Variant {
                name: "dotprod",
                flags: &[
                    "-DUSE_POPCNT",
                    "-DUSE_NEON=8",
                    "-DUSE_NEON_DOTPROD",
                    "-march=armv8.2-a+dotprod",
                ],
            },
        ],
        _ => &[],
    }
}

fn sources(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            sources(&path, out);
        } else if path.extension().is_some_and(|e| e == "cpp") {
            out.push(path);
        }
    }
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The network's bytes on disk, fetched and verified if need be.
fn network(manifest: &Path) -> Result<PathBuf, String> {
    if let Ok(path) = std::env::var("SQ_STOCKFISH_NET") {
        let bytes = fs::read(&path).map_err(|e| format!("SQ_STOCKFISH_NET {path}: {e}"))?;
        if sha256(&bytes) != NET_SHA256 {
            return Err(format!("{path} is not Stockfish's {NET_NAME}."));
        }
        return Ok(PathBuf::from(path));
    }
    let dir = manifest.join("net");
    let file = dir.join(NET_NAME);
    if let Ok(bytes) = fs::read(&file)
        && sha256(&bytes) == NET_SHA256
    {
        return Ok(file);
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    println!("cargo:warning=Downloading Stockfish's network ({NET_NAME}, about 98 MB) once.");
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(600)))
        .https_only(true)
        .build()
        .into();
    let mut last = String::new();
    let mut found = None;
    for url in NET_URLS {
        let got = agent
            .get(*url)
            .call()
            .map_err(|e| e.to_string())
            .and_then(|mut r| {
                r.body_mut()
                    .with_config()
                    .limit(200 * 1024 * 1024)
                    .read_to_vec()
                    .map_err(|e| e.to_string())
            });
        match got {
            Ok(bytes) if sha256(&bytes) == NET_SHA256 => {
                found = Some(bytes);
                break;
            }
            Ok(_) => last = format!("{url} did not match the pinned SHA-256."),
            Err(e) => last = format!("Could not download {url}: {e}"),
        }
    }
    let bytes = found.ok_or(last)?;
    let part = dir.join(format!("{NET_NAME}.part"));
    fs::write(&part, &bytes).map_err(|e| e.to_string())?;
    fs::rename(&part, &file).map_err(|e| e.to_string())?;
    Ok(file)
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/shim.cpp");
    println!("cargo:rerun-if-changed=vendor");
    println!("cargo:rerun-if-env-changed=SQ_STOCKFISH_NET");
    println!(
        "cargo:rustc-check-cfg=cfg(sq_sf_sse41,sq_sf_avx2,sq_sf_neon,sq_sf_dotprod,sq_sf_any)"
    );

    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let list = variants(&arch, &os);
    if list.is_empty() {
        println!(
            "cargo:warning=No built-in Stockfish for {arch}; the program's own engine is used."
        );
        return;
    }

    // The compiler must be one that understands GCC-style flags (GCC, Clang,
    // clang-cl); plain MSVC cl.exe does not build Stockfish.
    let probe = cc::Build::new().cpp(true).get_compiler();
    if probe.is_like_msvc() && !probe.is_like_clang_cl() {
        println!(
            "cargo:warning=Stockfish needs clang-cl, not cl.exe, on Windows (set CXX=clang-cl); \
             the program's own engine is used."
        );
        return;
    }

    let net = match network(&manifest) {
        Ok(p) => p,
        Err(e) => {
            println!("cargo:warning={e}");
            println!("cargo:warning=No built-in Stockfish; the program's own engine is used.");
            return;
        }
    };
    println!("cargo:rustc-env=SQ_STOCKFISH_NET_FILE={}", net.display());
    println!("cargo:rustc-cfg=sq_sf_any");

    let src = manifest.join("vendor/stockfish/src");
    let mut files = Vec::new();
    sources(&src, &mut files);
    files.sort();

    for (n, v) in list.iter().enumerate() {
        let first = n == 0;
        let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join(v.name);
        fs::create_dir_all(&out).unwrap();
        let mut build = cc::Build::new();
        build
            .out_dir(&out)
            .cpp(true)
            .std("c++17")
            .opt_level(3)
            .warnings(false)
            .include(&src)
            .define("NDEBUG", None)
            // Renames the namespace, so the CPU levels live side by side.
            .define("Stockfish", Some(format!("Stockfish_{}", v.name).as_str()))
            .define("SQ_VARIANT", Some(v.name))
            .flag_if_supported("-funroll-loops")
            .flag_if_supported("-fno-exceptions");
        if !build.get_compiler().is_like_msvc() {
            build.flag_if_supported("-pthread");
        }
        if os == "android" {
            // One native library, so the C++ library goes inside it rather
            // than needing libc++_shared.so in the package. Only the first
            // CPU level asks for it: rustc refuses a library named twice
            // with link modifiers ("overriding linking modifiers from
            // command line is not supported"), and each level is a Build
            // of its own.
            if first {
                build
                    .cpp_link_stdlib("c++_static")
                    .cpp_link_stdlib_static(true);
            } else {
                build.cpp_link_stdlib(None);
            }
        }
        for f in v.flags {
            if let Some(d) = f.strip_prefix("-D") {
                match d.split_once('=') {
                    Some((k, val)) => build.define(k, Some(val)),
                    None => build.define(d, None),
                };
            } else {
                build.flag(f);
            }
        }
        build.file(manifest.join("src/shim.cpp"));
        for f in &files {
            build.file(f);
        }
        build.compile(&format!("stockfish_{}", v.name));
        println!("cargo:rustc-cfg=sq_sf_{}", v.name);
    }
    if os == "android" {
        // libc++_static leaves the C++ ABI (exceptions, RTTI, operator new)
        // to libc++abi, which the NDK ships beside it.
        println!("cargo:rustc-link-lib=static:-bundle=c++abi");
    }
}
