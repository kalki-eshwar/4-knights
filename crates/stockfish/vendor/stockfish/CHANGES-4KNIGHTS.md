# Changes to Stockfish in this copy

This directory holds Stockfish 19 (tag `sf_19`, https://github.com/official-stockfish/Stockfish),
distributed under the GNU General Public License, version 3 or later (see `Copying.txt`).
Copyright (C) 2004-2026 The Stockfish developers (see `AUTHORS`).

4Knights changed it as follows (GPLv3, section 5(a)):

- **Removed** files not needed to build it as a library: `src/main.cpp`, `src/Makefile`,
  `src/universal/` (the runtime-dispatch build, which `crates/stockfish/build.rs` replaces),
  and `src/incbin/`.
- **`src/nnue/network.cpp`**: the default network is no longer embedded with `incbin`. The
  program hands over a pointer to the network's bytes before the engine starts
  (`Stockfish::set_embedded_nnue`), and `load_internal` returns early if none was given. Nothing
  else in the file changed. This works with every compiler and keeps the 98 MB file out of git.
- **Built differently**: `crates/stockfish/build.rs` compiles the sources once for each CPU level
  with the namespace renamed through the preprocessor (`-DStockfish=Stockfish_<level>`), so the
  copies sit side by side; `crates/stockfish/src/shim.cpp` runs `UCIEngine::loop` on a thread
  with `std::cin` and `std::cout` replaced by in-memory queues.

All other source files are exactly as released.
