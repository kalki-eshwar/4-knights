# Developing 4Knights

How 4Knights is built, how its parts fit together and how they behave. For
what the app is and how to get it, see the [README](../README.md).

**4Knights**, previously "BKR" and before that "64 Squares". The name appears
only in `PRODUCT_NAME` (in `apps/cli/src/main.rs` and
`crates/app/src/lib.rs`), the server's name constant,
`apps/client/src-tauri/tauri.conf.json`, the generated iOS and Android
projects' display names, interface text, crate doc comments, CI artifact
names, the README and this guide; crates and binaries use neutral names (`sq-*`, `sq`)
so a rename touches no code paths.

## Brand

- The name is written **4Knights** everywhere in the interface, the website and
  the docs: never "4 Knights" or "Four-Knights".
- Tagline: "Your games, your prep, everywhere" (`TAGLINE` in
  `apps/client/src/logo.ts`).
- Logo: four knight heads in a 2 × 2 pinwheel, each turned a quarter further
  than the one before, so every head faces the next around a square like a
  board. `brand/logo.svg` is the mark; `brand/icon.svg` is the app icon (the
  mark on a rounded square). Both are drawn by `logoSvg` in `logo.ts`; the
  app's icons for every platform come from `brand/icon.svg` with
  `npx tauri icon ../../brand/icon.svg` (run in `apps/client`).
- Colours: the two tones of the default board (light `#dfe4e8`, dark
  `#8ba2b2`), the ink `#1c2430`, and one accent for links and highlights
  (`#2f6f9f`, `#5d9fd1` on dark backgrounds): `BRAND` in `logo.ts`.
- Still to do by the owner: register 4knights and fourknights (.com, .app or
  .dev) and the matching GitHub organisation and social handles, with the
  fourknights ones pointing at the main ones; search IP India's and the
  USPTO's trademark registers for "4Knights" and "Four Knights" in the
  software class before spending on a logo.

## Layout

| Path | What it is |
| --- | --- |
| `crates/rules` | Chess rules written in-house: bitboards, legal move generation (standard chess and Chess960), FEN/X-FEN/Shredder-FEN, SAN, UCI, Zobrist hashing, and how games end (`ending.rs`). No dependencies. |
| `crates/pgn` | Streaming zero-copy PGN reader (visitor API), game tree with variations/comments/NAGs, PGN writer. |
| `crates/db` | Game database: SQLite headers with interned names, ~1 byte per move, position index, opening tree, header/position/material search, duplicate detection. |
| `crates/engine` | Built-in engine: alpha-beta search with quiescence, evaluation, eight bot levels, and an exact mate solver for puzzles. |
| `crates/stockfish` | Stockfish 19, compiled into the program (a GPLv3 engine, vendored in `vendor/stockfish`) and run in-process behind the UCI protocol. The 98 MB network is fetched and checked by `build.rs` the first time. |
| `crates/app` | The application API every interface uses: named JSON commands for databases, the board, analysis, play and tactics. |
| `apps/cli` | `sq` command-line tool over the core, including `sq serve` (the API over HTTP on localhost). |
| `apps/client` | The app for every platform: Tauri 2 (`src-tauri`) around a React + TypeScript interface (`src`). One code base builds the Windows, macOS, Linux, iOS and Android apps. |
| `crates/keys` | Argon2id for passwords, the same in the app and on the website. |
| `apps/web-core`, `apps/web-keys` | The Rust core and the password hashing as WebAssembly, for the website. |
| `apps/server` | `sq-server`: accounts, cloud storage, the website, and online play: seeks and challenges, server-checked moves and clocks, Glicko-2 ratings, chat, spectators. One WebSocket per client; SQLite storage. |
| `.github/workflows/build.yml` | CI: tests, lints and licence checks, then builds for every platform. |

**Stockfish is built in.** Every build of 4Knights (desktop, Android, iOS) carries Stockfish 19 and
uses it for analysis by default; there is nothing to install. It runs inside the app's process, on
its own threads, and talks UCI through in-memory queues. The build compiles one copy per CPU level
(for example with and without AVX2) and picks the fastest one the processor can run. The first
build downloads Stockfish's network once (set `SQ_STOCKFISH_NET` to a local copy to build offline);
where a platform has no copy (32-bit ARM and x86), the app falls back to its own small engine.

**Other chess engines (desktop app).** In Analysis, *Add engine…* takes any UCI engine program
(Lc0 and so on) you have installed. 4Knights runs it as a separate program and talks to
it over the UCI protocol, so each keeps its own licence. The
engine can report up to five candidate lines. Phones cannot run other programs, and `sq serve`
does not offer this, because it would let anything that can reach its port start a program.
The Stockfish inside is not such a program, so it works everywhere.

**The Masters Chess Database (MCD).** A download of 202,729 games between players rated
2300 or more, taken from the Lichess tournament broadcasts, which include some online and engine
events (CC BY-SA 4.0; see `NOTICE.md`). The
games are in `data/mcd/mcd.pgn.zst` (38 MB), which the Content workflow publishes (see
`content/README.md`). They are not in the installer: the app asks at first start which extras to
install, and *Settings → Extras* adds or removes them later. The app turns the file into a database in
its data folder (a few seconds). It is an ordinary database: games can be added to it, and a newer
version adds games without touching what is there.

**The opening books.** `scripts/books/openings.json` holds the text and the main lines of each book.
`scripts/books/make-openings.py` adds what a program can find out: how masters did with each move, what
Stockfish thinks, and model games, all from the MCD. The result is in `src/data/openings/`, one file per
book, read only when a book is opened.
`scripts/databases/make-mcd.py --free` cuts the file from a larger collection, keeping only games
under a free licence. A bigger, private cut and a database of a whole collection can be built with
`scripts/databases/build.sh`; they are not part of 4Knights, because most of the available game
collections state no licence.

**Search by position.** *Search database* on the Analysis board lists the games that reached the
position on the board (the first 40 plies use the position index; later ones read every game);
clicking one opens it at that move. The Database screen's search takes a FEN as well.

## Build and test

Needs Rust 1.85 or newer (edition 2024) and a C compiler (SQLite is
compiled in).

```bash
cargo test --workspace
cargo build --release
```

`cargo test --workspace` includes the app crate, which needs the
platform web view libraries (WebKitGTK on Linux); add
`--exclude sq-client` to test only the core. The rules crate checks its
move generator against an independent, slow model of the rules over
random games, and deeper move counts run with
`cargo test -p sq-rules --release -- --ignored`.

The interface's game logic (clocks, endings, material, stored settings,
the tap guard) has unit tests on Node's own test runner, with no extra
packages: `npm --prefix apps/client run test:unit`.

## The app

One app runs everywhere. The interface calls Rust through one Tauri
command, `api(cmd, args)`, which runs `sq_app::App::call` off the UI
thread. On phones (narrow screens) the sections become a bottom tab bar,
and the app keeps its games in a "My games" database in its own storage.

Games (Play and Online) share one layout, `components/GameLayout.tsx`. On
wide screens: game details and chat on the left, the board in the middle,
and on the right one panel exactly as tall as the board with the
opponent's clock and name, the moves, notices, the game buttons, then your
name and clock. Notices take room from the moves, so nothing moves under
the pointer when a draw offer or the result appears. On phones the moves
become a strip above the board, with a name and clock bar above and below
it and the buttons underneath. Resign, abort, draw and agreement ask first:
"Keep playing" takes the whole button row, so a second tap on the button
that asked lands on it, and the question with its answers takes a row of
its own. The question goes away after 5 seconds or when the board is
touched, and the answers ignore a tap for half a second after they
appear. The arrow keys and the ⏮ ◀ ▶ ⏭ buttons look back through a game
while it goes on. On a phone held sideways the Analysis and Tactics boards
keep a usable size and the page scrolls instead.

The board picker (sidebar **Board**, the palette button by any game, or
Home on phones) has twelve boards, two of them with a drawn grain, and a
coordinates switch. Themes are in `src/boardTheme.ts`; every board in the
app follows the choice.

| Platform | Build here | Output | Verified |
| --- | --- | --- | --- |
| macOS | `npm run tauri build` | `.app`, `.dmg` | Built and run on Apple silicon |
| Windows | CI (`windows-latest`) | `.msi`, `.exe` (NSIS) | CI only |
| Linux | `npm run tauri build` | `.deb`, `.rpm`, AppImage | Tests pass; `.deb` (arm64) installed and run on a clean Debian 12; x86-64 in CI |
| iOS | `scripts/ios-simulator.sh` | Simulator `.app` | Run in the iPhone 16 Simulator |
| Android | `npx tauri android build` | `.apk`, `.aab` | Run in the Android 16 emulator |

Everything needs Node 20+ and the Rust toolchain; run commands from
`apps/client` after `npm install`.

```bash
npm run tauri dev              # live-reloading desktop window
npm run tauri build            # installer/bundle for this platform
```

The apps need macOS 12, iOS 15 or Android 7 (API 24) or later. Without a
screen session (over SSH, say), run `CI=true npm run tauri build` on
macOS: otherwise the `.dmg` step tries to arrange the window in Finder
and waits. The desktop program is called `sq-desktop`.

**Linux.** Install WebKitGTK first (Debian/Ubuntu:
`sudo apt install libwebkit2gtk-4.1-dev build-essential libssl-dev
libayatana-appindicator3-dev librsvg2-dev libxdo-dev patchelf`).

**Windows.** Needs the Visual Studio C++ build tools and WebView2 (built
into Windows 10 and 11). CI builds it on every push.

**iOS** (macOS with Xcode, `rustup target add aarch64-apple-ios
aarch64-apple-ios-sim`). `npm run tauri ios dev` runs it on a simulator
or device. `tauri ios build` refuses to run unless a Simulator runtime
matching the Xcode SDK is installed, so `scripts/ios-simulator.sh
[--install]` builds the Rust library and calls `xcodebuild` itself.
`scripts/ios-device.sh [version]` does the same for real iPhones and iPads and
makes `target/4-knights-ios.ipa`, unsigned: AltStore signs it with the Apple ID
of whoever installs it (*AltServer > Sideload .ipa*). With a free Apple ID such
an app runs for seven days before AltStore has to refresh it.
`scripts/my-iphone.sh` signs that file with your own Apple account in Xcode
instead, installs it on the iPhone that is connected, and has the Mac renew it
every 3 days (`my-iphone.sh stop` ends that). Set
`VITE_ONLINE_SERVER` to a `wss://` address for online play.

**Android** (JDK 17, Android SDK and NDK, `rustup target add
aarch64-linux-android armv7-linux-androideabi i686-linux-android
x86_64-linux-android`):

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@17   # macOS + Homebrew
export ANDROID_HOME=$HOME/Library/Android/sdk
export NDK_HOME=$ANDROID_HOME/ndk/28.2.13676358
npx tauri android dev                               # emulator or USB device
npx tauri android build --debug --apk --target aarch64   # installable test build
```

The Xcode and Android Studio projects are generated into
`src-tauri/gen/apple` and `src-tauri/gen/android`; keep them in version
control.

### Signing and stores

Builds are unsigned until keys are added:

- **Android**: put `keystore.properties` (`storeFile`, `storePassword`,
  `keyAlias`, `keyPassword`) in `src-tauri/gen/android`; it is
  git-ignored. In CI, set the secrets `ANDROID_KEYSTORE` (the keystore,
  base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and
  `ANDROID_KEY_PASSWORD`.
- **iOS and macOS**: need an Apple Developer account. Set
  `bundle.iOS.developmentTeam` in `tauri.conf.json` to the team ID for
  device and App Store builds; notarising the macOS app needs a
  Developer ID certificate.
- **Windows**: an Authenticode certificate removes the SmartScreen
  warning.

### Updates

Desktop apps update themselves (Tauri's updater); phones update through the
stores. Content (game collections, opening books, engines) is downloaded
separately, so it can change without a new app. Both are checked at launch
and every hour while the app is open; *Check
for updates* in Settings > Updates (and in About) checks at once. With
*Install updates automatically* on (the default) a new app version installs in
the background and the app offers a restart (it never restarts by itself), and
new versions of books and engines already downloaded are fetched. The tabs
are saved before the restart and always come back (`sq.tabs.force`, see
`App.tsx`), whatever the *Reopen my tabs* setting says. Game collections change
the user's database, so they always wait for a click, and nothing is
downloaded for the first time unasked.

### Tabs

`apps/client/src/shell/tabs.ts` holds the plain logic (open, close, reorder,
step through a list of games, save and restore); `App.tsx` holds the state.
Home is always the first tab. Unless *Settings > General > Open things in new tabs*
is on (or the click is with Cmd, Ctrl elsewhere), a screen opens in place of the
one in the tab (`openPlace`), which keeps a trail for Back, and a game opens on
the board used last (`boardToReuse`), except when that holds work kept nowhere
else (`Tab.own`). So a tab's id does not say which screen it shows: read
`Tab.module`. Screens left this way stay mounted (`alive` in `App.tsx`), so a
game being played there goes on.

The ribbon (`components/Ribbon.tsx`; the Tools sheet on phones) has the tools of the
page that is open, in named groups: `shell/ribbon.ts` says which. Put a new page in
`PAGES` (`shell/sections.ts`) and give it a ribbon there; only what goes with that page
belongs on it. A tool that cannot be used yet is greyed, not taken away. A test
fails for a page that no section's start page or ribbon leads to.

The Database screen is another place for each database (`Tab.dbPath`): the tab in front
decides which database is the main one (the backend keeps one open), and `App.tsx` opens
the database of the tab that comes to the front. A game tab has
its own analysis board (`modules/Analysis.tsx`), and "the game on the board"
for Review, Print, Export and the other screens that work on a game is the game
tab used last. A game opened from a search keeps the search (not its ids,
which are read again with `search_games` and `all_ids: true`, at most 100,000)
so that Previous and Next work, also after a restart. The tabs are saved to
`sq.tabs` in local storage; a save that does not validate is ignored tab by tab.
The list is read when the game is opened (so the tab knows "game 3 of 2,000"
at once), and again after a restart.

The panes on the right of a game (`components/PaneHost.tsx`,
`shell/paneLayout.ts`) share one layout for every game. They are stacked by
default (Settings > Appearance can make them tabs). A pane is dragged by its
title, and the edge under a stacked pane changes its height; the bar between
the board and the panes (`components/Splitter.tsx`) changes their width. The
panes sit at the far right and the board is centred in what is left: the board
size comes from the container's size in CSS (`.analysis-workspace`).

### Engine analysis

The analysis board asks the app to `analyse` a position: `infinite`, for `ms`, or
to a `depth`, as chosen under *Think for* in the engine settings (`LIMITS` in
`engines.ts`; no limit is the default). It reads what has been found so far with
`analysis_progress` every 0.4 s, from every engine, so the depth climbs on
screen. A new analysis by an engine ends its earlier one; `stop_analysis` ends
one engine's (`engine`) or all. An analysis with no time limit also ends when
nobody has asked for its progress for five minutes, as a window that was closed
says nothing.

Engines analysing side by side share the cores (`share`, `uci::shared_threads`):
each gets the threads chosen for it, but no more than an even part. When the user
has added their own copy of the Stockfish that is inside the program, the two are
listed as one and theirs is used (`engineChoices`, `withoutTwin`).

- **App**: a release (tag `v*`) also publishes `latest.json`, which the app
  reads from `releases/latest/download/latest.json`. The updater only
  installs packages signed with our update key.
- **Content**: edit `content/packs.json` (see `content/README.md`); the
  *Content* workflow publishes a signed `content.json` to the release
  tagged `content`. The app checks the signature and every file's SHA-256.
- **Key**: one minisign key signs both. The public half is in
  `tauri.conf.json` and `src-tauri/src/content.rs`. Make the secrets with
  `npx tauri signer generate -w ~/.tauri/4knights.key`, then set
  `TAURI_SIGNING_PRIVATE_KEY` (the key file's text) and, if you gave it one,
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Without them builds and releases
  still work, but nothing is signed, so apps cannot update. Losing the key
  strands installed apps on their version.

The bundle identifier is still `com.sixtyfoursquares.desktop` on every
platform. Change it, to a reverse domain name you own, before the first
store upload, as stores do not allow changing it later. Changing it also
moves where the desktop app keeps its data, and the Android package
(`src-tauri/gen/android/app/src/main/java/...`) has to move with it.

### Databases: names, kinds and icons

`shell/databases.ts` keeps the list of known databases in local storage (`sq.databases`) with what the
user chose for each: a name (`label`, shown in place of the folder's name; the folder is not renamed)
and a `kind` (games, favourites, repertoire, tactics, Lichess, masters, reference, study, endgames,
engine games), which sets its icon in the Databases screen, its tab and the Save to dialog. The open
database is shown under its label (`named()`), so every screen reads `shell.db.name` as before.
*Save to database* asks which database when there are several; one of kind tactics takes the
position on the board and the moves after it, written as a game with a FEN tag (`shell/tactic.ts`).
`import_pgn_text_into {path, name, text}` adds games to any database folder without making it the main one.

### Opening books, repertoire and Lichess

- **Broadcasts** (`modules/Broadcasts.tsx`, `shell/broadcasts.ts`) read the public Lichess broadcast API without a sign-in: `/api/broadcast/top` for the list (`active`, `upcoming`, and `past` with `nextPage`), `/api/broadcast/<tour>` for the rounds, and `/api/broadcast/round/<round>.pgn` for the games (moves so far, clocks and engine marks in the comments). The list's `active` part also holds tournaments whose next round has not started, so `groupCurrent()` splits them into Live and Soon by `roundStatus()` (a tournament between rounds is Soon) and the screen shows one of Live, Soon and Finished at a time (`firstView()` picks the first). The search box uses `/api/broadcast/search?q=` (24 to a page, at least two letters), which also finds finished broadcasts. `splitGames()` cuts a round's PGN at each `[Event` and reads the tags the list shows and the players' last clock times; `fetchGames()` adds the position, clocks and thinking time from `/api/broadcast/-/-/<round>`, so that the clock of the player to move runs (`timeLeft()`) and resting the pointer on a game shows its board. A live game opens at its last move, a finished one at its start. The position is often a move ahead of the PGN: `shell/roundGame.ts` adds that move. While a live game is in front, its round is read every 15 s and new moves are put on the board (`followGame()` in `shell/gametree.ts`), leaving what the user tried as variations; adding a round uses `import_pgn_text`. A live round is fetched again every 15 s while the screen is in front, and the lists of tournaments and rounds every minute, so that a round that begins is noticed. Both use `every()` (`shell/every.ts`), which lets a slow answer arrive before asking again and catches up at once when the window comes back into view; `cache: 'no-store'` keeps the web view from answering with an older copy. A game opened from the screen is a tab with a `round` (`RoundList` in `shell/tabs.ts`): the games of the round (kept in memory only), the tournament's rounds, the key of the game shown (its `GameURL`, so it is found again when the round is read again) and its place. `App.tsx` `moveInRound` steps, jumps to a game or moves to another round (reading the round again when it is over 20 s old); a tab restored after a restart reads its round when it is shown. Only the round's id, the game's key and place are saved. The images in the API are not used because the desktop web view's content security policy allows no remote images.

- **Books** (`src/books.ts`) are `4knights-book` JSON: positions by the first four FEN fields, each with its moves, game counts and weights. The Masters book is `src/data/masters-book.json`, built from the Masters Chess Database with `scripts/make-book.mjs` (point `sq serve --db` at the database, then `node scripts/make-book.mjs "Masters" apps/client/src/data/masters-book.json 20 4 40`). It is registered in `src/data/builtinBooks.ts` and read the first time a screen asks for books, so it costs nothing at start-up. Books a user makes or loads are kept in local storage; the built-in one is not.
- **The trainer** (`modules/Trainer.tsx`, `modules/BookTrainer.tsx`) either drills the lines of the repertoire or plays against a book: `pickBookMove` chooses the other side's reply in proportion to games played, and any book move is right.
- **The repertoire** (`modules/Repertoire.tsx`, `components/LineBuilder.tsx`, `openingLines.ts`) adds named openings written in SAN (`shell/sanLine.ts` turns them into moves with the rules engine, so a typo is an error, not a silent wrong line) or builds a line beside a book.
- **Lichess play** (`modules/Lichess.tsx`, `shell/lichessPlay.ts`, `shell/lichessGame.ts`) uses the Board API with a token the person gets by signing in (`shell/lichessAuth.ts`; a pasted personal token is the fallback). The token is kept in local storage and sent only to lichess.org. The event stream announces games and challenges, each game has its own stream (`gameFull`, then `gameState`), moves are POSTed as UCI. Clocks are counted down from the time a state arrived. 
  *Sign in* is OAuth with PKCE, which lichess.org needs no registration for (the client id is just `4knights`). The app makes a secret and sends its SHA-256; the person approves in their own browser; lichess.org sends the browser to `http://127.0.0.1:<port>/callback?code=…&state=…`, where `crates/app/src/oauth.rs` is listening (`oauth_begin`, `oauth_wait`, `oauth_cancel`; loopback only, and only a request with the right `state` ends the wait); the page then trades the code and the secret for a token at `/api/token`. Signing out revokes the token. A phone that suspends the app while the browser is in front can lose the way back; the pasted token still works there.
  *Time controls*: the Board API only lets other programs pair rapid and classical games (the spec's Board restrictions; bullet and blitz seeks are refused with "invalid time control"). `pairable()` in `shell/lichessPlay.ts` keeps the lobby to those, and `speedOf` uses Lichess's rule (time + 40 × increment, in seconds: under 180 bullet, 480 blitz, 1500 rapid). A challenge to a named person may be blitz, not bullet.
  *Starting a game* does not depend on the event stream being up: `GET /api/account/playing` is asked every few seconds in the lobby, so a game that began while the stream was down is opened (and a game left running is offered). The seek request stays open until an opponent is found; cancelling aborts it.
  *Lichess sync* (`shell/lichessSync.ts`, Settings > Lichess, on by default): a game of yours that ends is fetched with `/game/export/<id>` (clock times and opening included) and added to the database of kind Lichess with `import_pgn_text_into`; opening the Lichess screen adds the account's games played since the last sync (the first sync takes the latest 300). The database is made in the app's own folder (`own_database_path`) the first time. With sync off nothing is saved.
  The desktop web view's content security policy (`src-tauri/tauri.conf.json`) must list every host the page fetches from.

### Releasing

Push a tag `v*` (after writing its release notes, below). The release appears
as soon as the Windows, Linux and macOS builds are done, with `latest.json`;
the Android and iOS builds are added to it when they finish, and one that
fails does not hold the release back.

### Release notes

Every release has notes, written before the tag: `apps/client/release-notes/<version>.md`
(for the tag `v0.8.0`, `0.8.0.md`), in small Markdown: `## New` and `## Fixed`
headings, `- ` bullets, `**bold**`. A tag build fails in its first job when the
file is missing. The same text is the body of the GitHub release, the `notes`
of `latest.json` (the app shows it when it offers the update) and part of the
app (Settings > About lists every version's notes, offline).

Then run `node scripts/set-version.mjs <version>` and commit both: the version is
compiled into the app, and a test fails when it is not the one of the newest notes.

### Working in a browser

To work on the interface in an ordinary browser, run the API over HTTP
and the Vite dev server (it proxies `/api` to port 8164):

```bash
cargo run --release -p sq-cli -- serve --db my.sqdb
npm --prefix apps/client run dev    # then open http://localhost:5173
```

`sq serve` is for development. It listens on 127.0.0.1 only and refuses
requests from web pages on other sites (it checks `Host` and `Origin`),
but any program on the same computer can use it, and through it read and
write files as you: don't run it on a shared machine. It takes at most 64
connections at once, with time limits on slow requests and size limits
on bodies (128 MiB for a pasted PGN, 1 MiB otherwise). Paths given to the
API must be absolute (a leading `~` is expanded), a new database goes in
a missing or empty folder, and imports read regular files only.

While an import or a puzzle hunt holds the database, other database
commands answer that it is busy after 2 seconds rather than freeze the
interface; behind a search or a game being loaded they wait their turn
(up to a minute). Commands that do not use the database, such as moves
and analysis, never wait.

## How games end

Every ending is decided in one place, `crates/rules/src/ending.rs`, and
the app API, the online server and the interface all use it:

- `Game` follows a game move by move and ends it on the board: checkmate,
  then stalemate, insufficient material, threefold repetition and the
  fifty-move rule, in that order when one move brings several (so mate on
  the hundredth half-move wins). Draws are automatic, as on most online
  servers; nobody has to claim them. Repetition compares the positions
  themselves (pieces, side to move, castling rights, a usable en passant
  capture), not just their hashes, and ignores the move counters.
- `Ending::resignation`, `agreement`, `aborted` and `timeout` are the only
  ways to make any other ending. A flag falls as a draw when the other
  side has no way to mate (`can_checkmate`), by these rules: any pawn,
  rook or queen can mate; a knight with another minor piece can mate, and
  a lone knight can if the other side has a pawn, knight, bishop or rook
  to block with; bishops all on one colour can mate only if the other
  side has a pawn, a knight or a bishop on the other colour. These were
  checked by brute force over every placement of four and five pieces.
  Insufficient material (an automatic draw) is the case where neither
  side can mate.
- Positions are read from FEN only if they could arise in a game (one
  king each, the side not to move not in check, no pawns on the back
  ranks, castling rights that match the pieces, no more promoted pieces
  than missing pawns), so no position can overflow the move generator.
- Results travel as `{ result, termination, winner }` with stable codes
  (`checkmate`, `stalemate`, `insufficient_material`,
  `threefold_repetition`, `fifty_moves`, `resignation`, `timeout`,
  `timeout_vs_insufficient_material`, `agreement`, `aborted`). Older
  spellings stored by earlier servers still read.
- Local games ask the app API: `game_state` returns the ending with each
  position, and `end_game` (`resign`, `flag`, `agree`, `abort`) turns
  anything else into a result. The interface writes no results itself;
  `apps/client/src/game/ending.ts` only puts them into words.
- Online, the server applies the clocks before acting on a resignation,
  abort or draw, so a message arriving after a flag fell cannot change the
  result, and a draw cannot be agreed before both sides have moved (abort
  instead).

## Accounts and cloud storage

One account serves online play and the cloud. The app works in full without one; the website needs one.

**What the server can see**: account names, how many files somebody has, their sizes and when they changed.
It never receives a password, a key, a file's name or anything that is in it.

- The password is stretched on the device with Argon2id (`crates/keys`). Two keys come from the result: one signs in
  (the server stores a hash of it), the other stays on the device and locks the *master key*, a random AES-256 key.
  The recovery code (160 random bits) does the same a second time, for when the password is forgotten.
- Every file has a key of its own, made from the master key with HKDF, and is encrypted with AES-256-GCM. Its name and
  version are checked on opening it, so the server cannot pass off one file, or an old version, as another.
- A database is cut into parts of whole games. Only changed parts are sent, and two devices that both changed a database
  are merged game by game (`crates/db/src/sync.rs`, `apps/client/src/shell/cloud/sync.ts`).
- A shared database (`apps/client/src/shell/cloud/share.ts`) is a copy locked with a random key of its own. The link is
  `<website>/#share=<id>.<key>`; what comes after the # is never sent, so the server hands out a file it cannot read, to
  whoever has the id. The share ends when its file is deleted.
- In a browser the master key is kept as a key that scripts can use but not read out.

The website's code comes from the server itself, so a browser trusts the server more than the installed app does.

**Invitations.** Anyone can make an account; keeping and sharing files takes an invitation, which the server checks on every
upload, download and share. An owner (`sq-server owner NAME`) makes them in the app under *Settings > Account*;
`sq-server invite`, `invitations` and `uninvite` do the same on the server. `--cloud-for-everyone` turns them off.

`deploy/check.mjs <address>` signs up, signs in and deletes the account again, as the app does. It runs after every
deployment.

**Correspondence games** are requests under `/api/mail` (`apps/server/src/mail.rs`), apart from live play. Nothing runs on
the server while nobody asks: a game whose time is up ends when one of its players looks at it.

**Friends and profiles** are requests under `/api/people` (`apps/server/src/people.rs`). Names go in the body of a
request, never in its address. A profile is counted from the finished games, so there is nothing to keep in step.

**Links** (`apps/client/src/shell/links.ts`): `#game=` and `#position=` hold what they are about, `#online=<id>` a game on
the server and `#broadcast=<tournament>.<round>.<game>` one of Lichess's. Somebody without an account gets
`src/web/SharedView.tsx`, which has no chess rules: it asks `GET /api/games/<id>` and `POST /api/line`
(`apps/server/src/show.rs`). These stop when the month's traffic is used up, and count towards what one address may
fetch in a day.

**Limits** (`sq-server --help`): 10 GB for each person, 30 GB for everybody together, 6 GB of the disk always left free,
4 TB sent in a month, all of it counted: files, the website and online play. Beyond them uploads, downloads and the website are refused (games go on); nothing grows by itself. From 70 % on, the log
and `/api/status` say so.

**The website** is the client built with `vite build --mode web`, with the Rust core as WebAssembly in a worker instead of
the desktop app's backend. `deploy/website.sh <folder>` builds it (it needs Docker), and `SQ_WEBSITE_DIR=<folder>` puts it
into the server program. Databases are in the memory of the page, and kept encrypted in the browser between visits.

```bash
deploy/website.sh /tmp/website
SQ_WEBSITE_DIR=/tmp/website cargo run --release -p sq-server -- --db online.sqlite --cloud cloud-files   # http://localhost:8165
```

## Online play server

`sq-server` runs online play. The app's Online screen connects to it.

```bash
cargo run --release -p sq-server -- --db online.sqlite          # ws://127.0.0.1:8165/ws
cargo run --release -p sq-server -- --bind 0.0.0.0 --port 8165  # accept other machines
```

- The server decides everything: it checks each move, runs the clocks
  (the increment is added on every move), ends games on checkmate,
  stalemate, repetition, the 50-move rule, insufficient material, time,
  resignation, agreement or abort, and rates games with Glicko-2.
- Accounts, ratings and finished games are kept in the SQLite file.
  Sign-ins last 60 days. Guests can play casual games without an account.
  Finished games are saved and rated on a thread of their own, so the
  database never holds up live games; the server finishes pending saves
  before it exits.
- A game where a side does not move within 30 seconds of the start is
  aborted, and so is a resignation before both sides have moved.
- Limits: 10,000 connections, and 50 from one address (an IPv4 address
  or an IPv6 /64; `--max-per-address` changes it); 10 new accounts per
  address an hour. Each client may send 8 messages a second (bursts of
  40; WebSocket pings count too), messages and frames are limited to
  64 KiB, and a client is disconnected if it floods or stops reading.
  Five wrong passwords pause sign-in to that account for 10 minutes.
- The lobby lists the newest 100 games and 200 seeks (a player whose own
  seeks are older sees those too; the server holds at most 1,000 open
  seeks). A client that connects to `/ws?lobby=changes` gets it whole once
  and then only what changed (`lobby_changes`: take out what is named as
  gone, put in what is new, by number), and whole again if it has missed
  changes; one that does not say so (the app up to 0.19) gets it whole each
  time. It goes to everyone signed in who is not at the board, at most
  twice a second, and less often with thousands connected: changes stay
  within 2.5 MiB/s in all and whole lobbies within 2 MiB/s, and once the
  month's traffic is used up it goes out every 30 seconds. If only the
  number of people online changed, that waits up to 10 seconds. It is sent
  at once to a client that signs in (unless it is in a
  game, when it goes back to the board), and to both players right after
  the result of their game (and to a player the server lets go after a
  result that never came, 60 to 90 seconds later). The cap of 1,000 open
  seeks is shared by everyone, so a few addresses holding many seeks can
  keep others from seeking until those players leave. A slow client never has more than its newest
  lobby waiting, behind its moves and results.
- Finished games stay in memory for 15 minutes (for rematches), guests
  who have gone for an hour (longer while a game of theirs is still in
  memory); a sweep every 30 seconds clears the rest, including seeks and
  challenges of players no longer online, so memory goes back down after
  a busy spell.
- Ctrl-C or SIGTERM (systemd, Docker) stops the server after the pending
  saves are written. Games still being played end without a result, and no
  rating changes.
- `sq-server restart-in <minutes>` announces a restart: the running server
  finds it in the database, tells every client (`restart`, and `restart_in` in
  `GET /api/server`), starts no game that could not be finished, and ends the
  rest at the hour. `restart-wait` returns when that is done (`src/restart.rs`).
- `GET /games/<id>` returns a game's PGN; `GET /health` answers `ok`.

**Protocol.** JSON text messages over the WebSocket at `/ws`, each with a
`t` field naming its kind (for example `{"t":"move","game":"…","uci":"e2e4","ply":0}`).
The full list is in `apps/server/src/protocol.rs`. The server sends
`welcome` first; the client signs in with `register`, `login`, `guest` or
`resume` (with the token from an earlier `session`). `ply` on a move is
the number of moves already played, so a repeated or late move is
refused rather than played twice.

**Connecting the app.** The app connects to `ws://localhost:8165/ws`
unless built with `VITE_ONLINE_SERVER` set (CI passes the repository
variable `ONLINE_SERVER`). With a built-in server the Online screen connects by
itself and nobody types an address; *Use another server* is there for clubs and
schools that run their own. Sign-ins are kept per server address, so switching
servers never sends one server's session to another. From the Android
emulator the computer is `ws://10.0.2.2:8165/ws`; from the iOS simulator
it is `localhost`. Release builds for phones need `wss://`: Android
release builds refuse plain `ws://`, and iOS allows it only for
localhost and IP addresses.

**Deploying.** [DEPLOYING.md](DEPLOYING.md) sets it up on an Ubuntu server, with
releases installed by GitHub. By hand: the server speaks plain `ws://`. On the internet put it
behind a reverse proxy that terminates TLS (Caddy, nginx) and forwards
WebSocket upgrades to `127.0.0.1:8165`, and point the app at the
`wss://` address. Start the server with `--trust-proxy` so the limits per
address use the address the proxy reports (`X-Forwarded-For` or
`X-Real-IP`); without it every player looks like the proxy. Do not use
`--trust-proxy` without a proxy, as clients could then claim any address.
Run one server process per database file.

## Command line

```bash
sq gen games.pgn --games 100000          # random legal games for testing
sq import my.sqdb games.pgn              # create/append; skips duplicates
sq import my.sqdb games.pgn.zst          # .zst and .gz files work too (see below)
sq stats my.sqdb
sq tree my.sqdb --moves "e4 c5 Nf3"      # opening tree from the index
sq search my.sqdb --player Carlsen --min-elo 2600 --from 2020
sq search my.sqdb --fen "<FEN>"          # exact position, at any ply (index)
sq search my.sqdb --material "RPvR"      # material balance (scan)
sq show my.sqdb 42                       # one game as PGN
sq export my.sqdb out.pgn --result 1-0
sq reindex my.sqdb
sq perft 6
sq bench --games 1000000
sq serve --db my.sqdb --port 8164        # application API for the interface
```

Only `import` creates a database; the other commands stop with an error
if the path is not one, rather than making an empty database at a typo.
PGN files may be UTF-8 or Latin-1 (Windows-1252), with any line endings.
Loosely written moves (`nf3`, figurines such as `♘f3`, `exd6 e.p.`,
`0-0`) are read; a game with an illegal move is kept up to that move, and
`show` and `export` give back its whole original text. Searches for
players and events ignore case, accents included, and treat `%` and `_`
as ordinary characters.

Compressed PGN files (`.zst` and `.gz`, the usual way large collections are
shared) import like plain ones, in the command line and in the desktop app's
Import button. The format is recognised from the first bytes of the file, not
its name. The file is first unpacked to a temporary file in the database
folder (`.unpacking-<pid>.pgn.tmp`), which is deleted when the import ends,
failed or not, so that folder needs room for the whole PGN: usually 4 to 8
times the size of the compressed file. A 2 GB `.pgn.zst` of 12.8 million games
unpacks to 9.4 GB in under a minute. `.parquet`, `.duckdb` and other
databases' own formats are not read; export them as PGN first.

Phones, tablets and the browser read the file in the interface and pass it to
the app as text, which holds it about five times over at once. They check the
size before reading and refuse a file over a limit set from the memory the
device reports (`navigator.deviceMemory`): 32 MB for each GB, from 32 MB to
256 MB. Devices that do not report it, such as iPhones, get 64 MB (roughly
100,000 games). Compressed files are refused there; import big collections on
a computer.


## Database format

A database is a directory:

- `games.sqlite` — `games` (headers, `moves` blob, flags, duplicate key),
  `players` / `events` / `sites` name tables, `annotations` (original PGN
  of games with comments or variations), `info` (format versions).
- `meta2.bin` — 10 bytes per game (result, both Elos, year, ECO code),
  loaded into memory for tree statistics and header searches. A cache:
  rebuilt from SQLite if it is out of step. Databases from earlier versions
  have 8-byte records in `meta.bin`; opening one builds `meta2.bin` once
  (about a minute for 12 million games) and deletes the old file.
- Header searches read no game rows: names go through the `white`,
  `black`, `event` and `site` indexes alone, and result, rating, year and
  ECO filters through the records in memory. An ECO prefix that is not a
  letter A–E and up to two digits, and a database another program has just
  added games to, fall back to SQL over the rows. The `site` index was
  added later; an older database builds it once when next opened (12
  seconds and about 100 MB for 12 million games); it makes imports about
  4% slower.
- `positions/NNNNNN.idx` — immutable, memory-mapped index segments mapping
  the Zobrist hash of each position in a game's first 40 plies to the games
  reaching it and the move played next. Later positions are keyed by their
  pawns and material only (a key that changes only when a pawn moves or a
  piece is taken); a search or tree replays the games under a position's
  key to find the position itself. So every position of every game is
  found through the index, for about a third of the space an entry per
  late position would take. Single-game keys are stored inline; others as
  delta-encoded posting lists. Segments from versions that indexed only
  the first 40 plies are not loaded: their games are indexed again when
  the database is opened (33 s for 12 million games). The index can always be
  rebuilt from the games, so on opening, segments that are damaged or
  missing are dropped and their games indexed again; a crash between
  writing games and writing a segment is repaired the same way.
- `positions/current` lists the current segments. It is replaced whole
  (written beside it and renamed) after each change and before any old
  segment is deleted, so a crash at any point leaves a whole index, and a
  segment file not on the list (left by a crash, or one Windows would not
  delete while another program had it open) is never loaded. `sq reindex`
  builds the new index before the old one stops being current.
- Each import adds a segment. When four or more small segments pile up at
  the end they are merged into one (up to 24 million postings, about
  450,000 games of real data), so many
  small imports leave a handful of segments rather than one each.
- Imports look up duplicates and player names through SQLite's indexes
  instead of loading them, so adding 100 games to a database of a million
  usually takes about 10 ms (now and then a few seconds, when the import
  also merges small segments).
- `positions/lock` lets programs share a database (the app and `sq`, say):
  each takes it in turn to read or change `meta2.bin` and the segments, so
  none sees another's change half done. Searches need no lock. A program
  that finds the index changed by another takes it as it is and indexes
  what it lacks. Opening or catching up waits up to 10 seconds for
  another program's import or rebuild, then answers that the database is
  busy. Two imports cannot add games at the same time: whichever finds the
  other's games first stops, saying how many games it had stored (they
  stay), and importing the file again adds the rest (with duplicates
  skipped, as by default). On a drive that cannot lock files (some network
  drives) there is no lock, and only one program at a time should use the
  database.

Moves are stored as their index in a canonical list of pseudo-legal moves
(pieces in square order, then destinations in square order), so replaying a
game needs no legality checks or sorting. Escapes cover the theoretical
case of more than 254 pseudo-legal moves. Castling and escaped moves are
checked in full when replayed, so damaged move data stops the replay
instead of producing an impossible position.

## Benchmarks

`sq bench --games 1000000` on an Apple M4 Pro (12 threads), synthetic games
averaging 83 plies:

| Measure | Result | Plan target (10M games) |
| --- | --- | --- |
| Move generation (perft, 1 thread) | 230-390 M nodes/s | — |
| Import | 80k games/s | ≥ 50k games/s |
| Header search | 7 ms | < 200 ms |
| Opening tree, start position (1M games) | 10 ms (~100 ms at 10M) | < 100 ms |
| Exact position search | < 1 ms | < 200 ms |
| Material scan, every ply of every game | 0.76 s (~7.6 s at 10M) | < 10 s |
| Storage | ~200 bytes/game + ~420 bytes/game index | — |

**At scale** (release builds on the same Mac while other work was
running, 1 million synthetic games, 618 MB on disk; 2 million, 1.2 GB):

| Measure | 1M games | 2M games |
| --- | --- | --- |
| Import into an empty database | 17 s (59k games/s), 1.4 GB peak | — |
| Import a second million on top | — | 30 s, 1.3 GB peak |
| Open and `stats` | 0.01 s, 17 MB | 0.01 s, 32 MB |
| Position search through the index | 1.2 ms | 2.2 ms |
| Full scan (deep position, material) | 1.1 s, 29 MB | 2.1 s, 44 MB |
| Header search on Elo and years | 3 ms | — |
| Header search on a name nearly everyone matches | 0.2 s | — |
| Export every game | 44 s | — |
| Reindex | 1.6 s, 0.9 GB peak | 3.9 s, 0.9 GB peak |

**Real data**: 12.2 million games (`chessdb`, OTB and correspondence,
average 79 plies) on an Apple M4 Pro, with the file cache warm:

| Measure | Result |
| --- | --- |
| Rebuild the whole index | 33 s, 4.0 GB peak |
| Index size | 5.8 GB (3.9 GB for the first 40 plies alone) |
| Exact position, any ply (a 2026 world championship game at ply 60) | 0.5 ms |
| Common endgame (bare kings: thousands of games share the key) | 53 ms (1.5 s cold) |
| Opening tree, start position | 137 ms |
| Header search: ECO and rating | 10 ms |
| Header search: a player, a site | 30-160 ms |
| Material search (still a full scan) | 17-21 s |

Indexing the late plies makes imports about 15-25% slower than indexing
the first 40 alone (2.25 million games, alternating runs).

An open database keeps 10 bytes per game in memory; import and reindex
memory depend on the segment size, not on the size of the database. Games
of 65,000+ plies and comments of several megabytes import and export
exactly.

`apps/server/examples/loadtest.rs` drives `sq-server` with simulated
players (`cargo run --release -p sq-server --example loadtest -- --help`;
the top of the file shows a full run). With 6,500 connections (measured before the latest lobby changes; 5,000 idle guests in the lobby, 500 games
with watchers and chat, 40 password sign-ins at once) every game finished
and every move arrived: move delay 0.16 ms typical, 39 ms at the 99th
percentile; sign-in 98 ms typical; 584 MB peak memory.

`apps/server/examples/crowd.rs` finds how many people a server can take:
a mix of people syncing, in the lobby, watching, playing and visiting the
website, through HTTPS and the proxy, growing in steps until it is too slow
(the top of the file shows how). Run it against a server in a container as
small as the real one: `--cpuset-cpus 0`, as programs start a thread for each
processor they see, and `--cpu-quota` for a slower one.

Synthetic games diverge from move two, so the index holds more distinct
positions than real collections do; numbers on real data (for example the
Lichess database) still need measuring.
