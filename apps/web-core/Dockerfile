# The tools that build the browser version of the core: Rust for WASI, and a
# clang and C library for the SQLite in it. See docs/DEVELOPMENT.md.
FROM rust:1-bookworm
RUN apt-get update -q && apt-get install -qy --no-install-recommends clang llvm lld wasi-libc libclang-rt-14-dev-wasm32 && rm -rf /var/lib/apt/lists/* \
  && rustup target add wasm32-wasip1
ENV CC_wasm32_wasip1=clang AR_wasm32_wasip1=llvm-ar-14 CFLAGS_wasm32_wasip1="--sysroot=/usr -isystem /usr/include/wasm32-wasi"
