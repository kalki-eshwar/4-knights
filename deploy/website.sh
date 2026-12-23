#!/usr/bin/env bash
# Builds the website: the interface, the core and the sign-in page's key maker
# as WebAssembly. Usage: deploy/website.sh <folder>. Then build the server with
# SQ_WEBSITE_DIR=<folder>. Needs Docker, or on GitHub the tools themselves
# (SQ_WASM_HERE=1), and the client's packages (npm ci).
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:?Say which folder to build the website into}
mkdir -p "$out" target/wasm
out=$(cd "$out" && pwd)

build=(cargo build --locked --release --target wasm32-wasip1 -p sq-web -p sq-web-keys)
if [ -n "${SQ_WASM_HERE:-}" ]; then
  CARGO_TARGET_DIR=target/wasm "${build[@]}"
else
  docker build -q -t 4k-wasm - < apps/web-core/Dockerfile > /dev/null
  docker run --rm -v "$PWD":/src:ro -v "$PWD/target/wasm":/target -v 4k-cargo:/usr/local/cargo/registry \
    -w /src -e CARGO_TARGET_DIR=/target 4k-wasm "${build[@]}"
fi

(cd apps/client && npx vite build --mode web --outDir "$out" --emptyOutDir)
cp target/wasm/wasm32-wasip1/release/sq_web.wasm "$out/core.wasm"
cp target/wasm/wasm32-wasip1/release/sq_web_keys.wasm "$out/keys.wasm"
echo "The website is in $out"
