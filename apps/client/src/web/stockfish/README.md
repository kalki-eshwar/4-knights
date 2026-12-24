# Stockfish for the website

`stockfish-19-lite-single.js` and `stockfish-19-lite-single.wasm` are Stockfish
19 for browsers, with a small network and one thread, by Nathan Rugg and
Chess.com. They are unchanged from the npm package `stockfish` 19.0.2 (`bin/`),
which holds five such builds and 200 MB, so only these two are kept here.

- Licence: GNU GPL version 3, in `Copying.txt`.
- Source: https://github.com/nmrugg/stockfish.js/tree/v19.0.2, made from
  https://github.com/official-stockfish/Stockfish (built with
  `./build.js --single-threaded --lite`).
- Network: `nn-61e7af4bb97d.nnue`, by Chris Bao (sscg13), from
  https://tests.stockfishchess.org/nns.

SHA-256, checked by `tests/stockfishWeb.test.ts`:

    2ecba87750dc4dbd47085c1975610980f0cedba87ebab2e47a91f43ba5c3404c  stockfish-19-lite-single.js
    ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de  stockfish-19-lite-single.wasm

The apps have the full Stockfish instead (`crates/stockfish`).
