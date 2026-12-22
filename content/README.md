# Content published to the apps

Everything the apps download after they are installed (game collections,
opening books, engines) is listed in `packs.json`. The **Content** workflow
turns it into `content.json`, signs it with the update key and publishes it to
the release tagged `content`. Installed apps read it from there.

A pack looks like this:

```json
{
  "id": "starter-openings",
  "name": "Starter opening book",
  "description": "Main lines from master games.",
  "kind": "book",
  "version": "2026.12.1",
  "files": [
    { "name": "starter.json", "url": "https://github.com/OWNER/REPO/releases/download/content/starter.json" }
  ]
}
```

- `kind` is `games` (PGN, optionally `.zst` or `.gz`), `book` (a 4knights-book
  JSON file) or `engine` (a UCI program, desktop only).
- Give each file a `url`, or a `path` inside `content/files/` to have the
  workflow upload it to the `content` release for you.
- An engine has one file per platform: add `"platform"` as `darwin-aarch64`,
  `darwin-x86_64`, `windows-x86_64`, `linux-x86_64` or `linux-aarch64`. A file
  without `platform` is for every device.
- Change `version` whenever the files change: apps offer an update when it
  differs from what they installed.
- The workflow works out each file's `sha256` and `size`; apps refuse a
  download that does not match.
- Only add programs and files you are allowed to redistribute.

## The Open Chess Database

A `games` pack with `"database": "ocd"` is added to the Open Chess Database
instead of to the user's own database. The app lists these packs on the
Database screen with a checkbox and a size for each, so people choose what to
download. Files can sit in any HTTPS object storage: give each file a `url`.
`scripts/databases/make-packs.py` splits a big PGN into such packs (by source
and era) and writes their `packs.json` entries.

## Puzzles

The apps get their puzzles from here too, as ready-made sets of several sizes,
and ask lichess.org only when the user chooses to fetch from the source. The
**Puzzles** workflow makes the sets: it reads the free Lichess collection (CC0)
once, keeps the puzzles that are well rated and liked (`sq puzzle-sets`), puts
the files in the release tagged `puzzles`, and starts the Content workflow,
which adds them to `content.json`. Run it by hand when newer puzzles are wanted.
Sets of earlier runs stay in the release until someone deletes them.
