#!/usr/bin/env python3
"""Picks the masters' games out of the Open Chess Database (OCD).

Reads PGN on standard input and writes the games to keep on standard output:

  python3 scripts/databases/make-mcd.py < ocd.pgn > mcd.pgn
  python3 scripts/databases/make-mcd.py --free < ocd.pgn > mcd.pgn

With `--free`, only games whose License tag is a free licence that allows
sharing (CC-BY-SA-4.0, the Lichess broadcasts) are kept. That is the MCD that
ships with 4Knights; the full cut is for private use.

The Masters Chess Database (MCD) is every over-the-board game in which both
players were rated 2300 or more, plus the games from before ratings existed
(up to 1969) that carry no ratings at all, which in these collections are the
recorded games of the masters of their day. Correspondence games, and games
with a rating for only one side, are left out. The tags are kept as they are,
including Source and License.
"""
import sys

FREE_LICENSES = {"CC-BY-SA-4.0"}
MIN_ELO = 2300
LAST_UNRATED_YEAR = 1969


def number(tags, name):
    try:
        return int(tags.get(name, ""))
    except ValueError:
        return None


def keep(tags, free_only=False):
    if free_only and tags.get("License") not in FREE_LICENSES:
        return False
    if tags.get("Source") == "ajedrez_correspondence":
        return False
    white, black = number(tags, "WhiteElo"), number(tags, "BlackElo")
    if white is not None and black is not None:
        return min(white, black) >= MIN_ELO
    if white is not None or black is not None:
        return False
    year = tags.get("Date", "")[:4]
    return year.isdigit() and 1000 < int(year) <= LAST_UNRATED_YEAR


def main():
    free_only = "--free" in sys.argv[1:]
    out = sys.stdout
    seen = kept = 0
    tags, block = {}, []

    def finish():
        nonlocal seen, kept, tags, block
        if block:
            seen += 1
            if keep(tags, free_only):
                kept += 1
                out.write("".join(block))
            if seen % 500_000 == 0:
                print(f"{seen:,} games read, {kept:,} kept", file=sys.stderr, flush=True)
        tags, block = {}, []

    in_tags = False
    for line in sys.stdin:
        if line.startswith("[") and line.rstrip().endswith("]"):
            if not in_tags:
                finish()
                in_tags = True
            name, _, rest = line[1:].partition(" ")
            tags[name] = rest.strip().rstrip("]").strip('"')
        else:
            in_tags = False
        block.append(line)
    finish()
    print(f"Done: {seen:,} games read, {kept:,} kept.", file=sys.stderr)


if __name__ == "__main__":
    main()
