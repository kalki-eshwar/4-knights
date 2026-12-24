<p align="center">
  <img src="brand/icon.svg" width="104" alt="4Knights logo">
</p>

<h1 align="center">4Knights</h1>

<p align="center">
  <b>Your games, your prep, everywhere.</b><br>
  A free chess workstation: a fast game database, Stockfish analysis, training and online play,<br>
  in one app for Windows, macOS, Linux, Android and iOS.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/licence-AGPL--3.0--or--later-1c2430?style=flat-square" alt="Licence: AGPL-3.0-or-later">
  <img src="https://img.shields.io/badge/engine-Stockfish%2019%20built%20in-2f6f9f?style=flat-square" alt="Stockfish 19 built in">
  <img src="https://img.shields.io/badge/platforms-Windows%20·%20macOS%20·%20Linux%20·%20Android%20·%20iOS-8ba2b2?style=flat-square" alt="Platforms">
  <img src="https://img.shields.io/badge/made%20with-Rust%20%2B%20Tauri-b7410e?style=flat-square" alt="Made with Rust and Tauri">
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#download">Download</a> ·
  <a href="#online-play">Online play</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="docs/DEVELOPMENT.md">Developer guide</a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/analysis-light.png">
  <img src="docs/screenshots/analysis.png" alt="The analysis board: Carlsen–Vitiugov, Tata Steel 2020, with Stockfish 19 showing three lines">
</picture>

## Why 4Knights

- **Stockfish 19 inside.** Every build carries Stockfish and uses it by default, on phones too. Nothing to install or configure.
- **200,000 master games out of the box.** The Masters Chess Database (202,729 games between players rated 2300+, from Lichess broadcasts) is set up on first start.
- **Built for big databases.** Millions of games, searched in milliseconds: an exact position at any move of 12 million games takes about half a millisecond.
- **One app, every device.** The same interface and the same Rust core on desktop and mobile, with phone layouts that are designed, not shrunk.
- **Yours to keep.** Free software under the AGPL. No subscription, and no account needed: your games stay on your machine unless you ask for them to be synced, and then only you can read them.

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/database.png" alt="Database search">
      <h3>Search millions of games</h3>
      Search by player, colour, event, result, rating, year, ECO, material or exact position.
      Find pawn structures, typical endings and sacrifices with the advanced search.
      Look up a player's record and rating history, or a tournament's standings.
      Remove duplicate games and merge different spellings of a name.
      Import PGN (also <code>.zst</code> and <code>.gz</code>) at tens of thousands of games a second.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/tree.png" alt="Opening tree">
      <h3>Opening tree</h3>
      See every move played from the position on the board, with game counts, scores and average ratings,
      straight from the position index. One click lists the games that reached it.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/notation.png" alt="Notation with variations">
      <h3>Notation that keeps up</h3>
      Variations, comments and annotation symbols, a scoresheet view, arrows and highlights on the board,
      and PGN in and out. Game review explains mistakes in words, and can annotate a game for you, with better lines and the first new move. Deep analysis and printing to PDF are a click away.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/play.png" alt="Play against the computer">
      <h3>Play</h3>
      Eight engine levels from beginner to maximum, piece-odds handicaps, a sparring mode that adapts to you,
      clocks, and engine-vs-engine matches. Or play people online, rated or casual.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/puzzles.png" alt="Puzzles">
      <h3>Train</h3>
      Puzzles by theme at your level, puzzles found in your own games, a repertoire whose lines come back when
      they are due, preparation for an opponent, guess-the-move on master games, endgame drills, and opening books
      built from your database.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/home-light.png">
        <img src="docs/screenshots/home.png" alt="Home screen">
      </picture>
      <h3>Light or dark, twelve boards</h3>
      Light and dark themes that follow your system, and twelve board styles, wood and marble among them.
      Every board in the app follows your choice.
    </td>
  </tr>
</table>

See [everything 4Knights does, and what is still missing](docs/FEATURES.md).

## Download

Installers for every platform are on the [Releases](https://github.com/kalki-eshwar/4-knights/releases/latest) page:

| Platform | File |
| --- | --- |
| Windows 10 and 11 | `4Knights_x.y.z_x64-setup.exe` or `.msi` |
| macOS 12 or later (Apple silicon and Intel) | `4Knights_x.y.z_universal.dmg` |
| Linux | `.AppImage`, `.deb` or `.rpm` |
| Android 7 or later | `app-universal-debug.apk` (a test build, until release builds are signed) |
| iOS | Simulator build only, for now |

The desktop apps update themselves: each new release installs the next time the app starts (you can turn that off in Settings).
The installers are not code-signed yet, so Windows SmartScreen and macOS Gatekeeper warn the first time you open them.

## Accounts, sync and the website

An account is optional, and anyone can make one: it is for rated games and for 4Knights in a browser. With an invitation to
cloud storage, your databases, notes, repertoire, training progress and settings are also the same on every device, with
10 GB for each person. [What the cloud is used for](docs/CLOUD.md) has the list.

Everything is encrypted on your device before it is sent. The server never gets your password or a key, so whoever runs it
cannot read your games. It also means nobody can reset your password: at sign-up you get a recovery code, and without the
password and the code, what is in the cloud is lost. You can share a database with a link: whoever has it gets a copy of
the games, and you can end it at any time. How it works is in the
[developer guide](docs/DEVELOPMENT.md#accounts-and-cloud-storage).

## Online play

4Knights comes with its own server, `sq-server`: online play with accounts and guests, seeks and challenges, server-side
clocks, Glicko-2 ratings, chat and spectators, cloud storage and the website, all in one program with a SQLite file.

```bash
cargo run --release -p sq-server -- --db online.sqlite   # then connect to ws://127.0.0.1:8165/ws
```

To run your own on the internet, follow [the deployment guide](docs/DEPLOYING.md): one script sets up the server, and GitHub
installs each release on it. The [developer guide](docs/DEVELOPMENT.md#online-play-server) covers the protocol and the limits.

## Build from source

You need Rust 1.85 or newer, Node 20 or newer and a C compiler.

```bash
cargo test --workspace                       # the Rust core, server and command line
npm --prefix apps/client install
npm --prefix apps/client run tauri dev       # the desktop app, live-reloading
npm --prefix apps/client run tauri build     # an installer for this platform
```

Linux needs WebKitGTK; Android and iOS need their SDKs. The [developer guide](docs/DEVELOPMENT.md#the-app) has the details for each platform.

There is also a command-line tool, `sq`, for working with databases directly:

```bash
sq import my.sqdb games.pgn.zst                       # create or add to a database
sq search my.sqdb --player Carlsen --min-elo 2700
sq tree my.sqdb --moves "e4 c5 Nf3"                   # opening tree
sq search my.sqdb --fen "<FEN>"                       # every game that reached a position
```

## How it is made

| Path | What it is |
| --- | --- |
| [`crates/rules`](crates/rules) | Chess rules written from scratch: bitboards, legal moves (standard and Chess960), FEN, SAN, and how games end. |
| [`crates/pgn`](crates/pgn) | A streaming PGN reader and writer with variations, comments and NAGs. |
| [`crates/db`](crates/db) | The game database: SQLite headers, about one byte per move, and a memory-mapped position index. |
| [`crates/engine`](crates/engine) | The built-in engine and bot levels, and an exact mate solver for puzzles. |
| [`crates/stockfish`](crates/stockfish) | Stockfish 19, compiled into the program and run in-process. |
| [`crates/app`](crates/app) | The application API every interface uses. |
| [`apps/client`](apps/client) | The app: Tauri 2 around a React and TypeScript interface. |
| [`apps/server`](apps/server) | `sq-server`, the online play server. |
| [`apps/cli`](apps/cli) | `sq`, the command-line tool. |

The [developer guide](docs/DEVELOPMENT.md) explains the database format, how games end, the update system,
signing for the stores, and benchmarks on real data.

## Licence and credits

4Knights is free software under the **GNU Affero General Public License, version 3 or later** (see [`LICENSE`](LICENSE)).
You may use, study, change and share it. If you distribute it, or run a modified copy of the online server for other people,
you must offer them the matching source under the same licence.

It stands on the work of others, listed in [`NOTICE.md`](NOTICE.md):
[Stockfish](https://stockfishchess.org) (GPLv3), the games of the
[Lichess broadcasts](https://lichess.org/broadcast) (CC BY-SA 4.0), the Host Grotesk font (OFL), and many Rust and JavaScript libraries.
