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
