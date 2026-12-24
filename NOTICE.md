# Notices

4Knights is free software: you can redistribute it and/or modify it under the
terms of the GNU Affero General Public License as published by the Free
Software Foundation, either version 3 of the License, or (at your option) any
later version. It is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
FITNESS FOR A PARTICULAR PURPOSE. See the `LICENSE` file for the full text.

Copyright (C) 2026 Kalki Eshwar D and contributors.

## Where the source is

The complete source of every release is in this repository, at the tag of that
release. If you run a modified copy of the online play server (`apps/server`)
for other people, the AGPL asks you to offer them your modified source.

## Third-party software

- **Rust and JavaScript libraries** are used under permissive licences (MIT,
  Apache-2.0, BSD, ISC, Zlib, Unicode, Unlicense) and MPL-2.0. `deny.toml`
  keeps the list in check; `cargo deny check licenses` and `npm ls` show it.
- **Mozilla's list of certificate authorities** (the `webpki-roots` and
  `webpki-root-certs` crates), which the app checks HTTPS downloads against,
  under the Community Data License Agreement Permissive 2.0
  (https://cdla.dev/permissive-2-0/).
- **Fonts**: Host Grotesk, under the SIL Open Font License 1.1.
- **The "Lichess" pieces** (`apps/client/src/cburnett.ts`) are the "cburnett" set
  that Lichess shows by default. Copyright (C) Colin M.L. Burnett
  (https://en.wikipedia.org/wiki/User:Cburnett), under the GNU GPL version 2 or
  later, which the AGPL can be combined with. They are unchanged from
  https://github.com/lichess-org/lila/tree/master/public/piece/cburnett.
- **Stockfish 19** is part of 4Knights (`crates/stockfish`), under the GNU GPL
  version 3 or later, which the AGPL can be combined with. Copyright (C)
  2004-2026 The Stockfish developers (see `crates/stockfish/vendor/stockfish/AUTHORS`).
  Our copy of the source is in `crates/stockfish/vendor/stockfish`, with its
  `Copying.txt`; the changes we made to it are listed in
  `crates/stockfish/vendor/stockfish/CHANGES-4KNIGHTS.md`. The official source
  of this version is https://github.com/official-stockfish/Stockfish/tree/sf_19.
  Its neural network, `nn-1a298aa575a0.nnue` (downloaded when 4Knights is
  built and checked against a pinned SHA-256), is also under the GNU GPL
  version 3; it comes from https://tests.stockfishchess.org/nns and
  https://github.com/official-stockfish/networks.
- **Stockfish on the website** is stockfish.js 19.0.2, a small build of
  Stockfish 19 for browsers (`apps/client/src/web/stockfish`), under the GNU GPL
  version 3. Copyright (C) 2026 Chess.com, LLC, and the Stockfish developers;
  its network is by Chris Bao. The two files are unchanged; their source is
  https://github.com/nmrugg/stockfish.js/tree/v19.0.2.
- **Masters Chess Database (MCD)**, the games in `data/mcd/mcd.pgn.zst`, which
  the app can download: 202,729 games between players rated 2300 or more,
  some of them online or between engines, from the broadcasts of tournaments on
  Lichess (https://lichess.org/broadcast).
  They are licensed under the Creative Commons Attribution-ShareAlike 4.0
  International licence (https://creativecommons.org/licenses/by-sa/4.0/);
  every game keeps its `Source`, `License` and `URL` tags. If you share the
  database, or one adapted from it, you must keep this attribution and share it
  under the same licence. The file was cut from a larger collection by
  `scripts/databases/make-mcd.py --free`, which keeps only games under a free
  licence; no other game collection is part of 4Knights. The opening books in
  `apps/client/src/data/openings/` take their figures and model games from it.
- **The 3D board** is drawn with three.js (https://threejs.org) and
  three-mesh-bvh (https://github.com/gkjohnson/three-mesh-bvh), both under the
  MIT licence. The pieces, the places and the ray tracer are 4Knights' own.
- **The sounds of the board** (`apps/client/src/assets/sounds`) are cut from
  three recordings of chess pieces on Freesound, all given to the public domain
  (CC0 1.0): "chess pieces.wav" by simone_ds (https://freesound.org/s/366065/),
  "Chess Pieces Move (Close)" by JJTaynos (https://freesound.org/s/733927/) and
  "Chess Pieces" by MattyCauldron (https://freesound.org/s/765866/). Single
  knocks were taken out and made equally loud.
- **Other chess engines.** 4Knights can run UCI engines you add (such as Lc0);
  each is a separate program that keeps its own licence.
