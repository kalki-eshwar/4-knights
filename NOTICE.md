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
- **Fonts**: Host Grotesk, under the SIL Open Font License 1.1.
- **Chess engines.** 4Knights can run UCI engines you add (Stockfish, Lc0 and
  others); each keeps its own licence. Stockfish and Lc0 are under the GNU GPL
  version 3. When a build includes one, this file names its version and the
  place its source can be obtained.
