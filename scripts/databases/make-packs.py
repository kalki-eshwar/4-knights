#!/usr/bin/env python3
"""Splits a big PGN (stdin) into packs for the Open Chess Database.

  zstd -dc openchessdb/chessdb.pgn.zst | python3 scripts/databases/make-packs.py OUT_DIR BASE_URL VERSION

Games are grouped by their Source tag and by era, and each group is written
as OUT_DIR/ocd-<source>-<era>.pgn.zst. A packs.json with one entry per file
(kind "games", database "ocd") is written next to them. Upload the .pgn.zst
files to any HTTPS storage under BASE_URL, then merge packs.json into
content/packs.json: the Content workflow downloads each file to hash it,
signs the list and the apps offer the packs for the user to choose from.

Only publish games you are allowed to redistribute.
"""
import json
import subprocess
import sys
from pathlib import Path

ERAS = [(1949, "to-1949"), (1979, "1950-1979"), (1999, "1980-1999"), (2009, "2000-2009"), (2019, "2010-2019")]


def era(year):
    if year is None:
        return "undated"
    for last, name in ERAS:
        if year <= last:
            return name
    return f"{year}" if year >= 2020 else "2020s"


def main():
    out, base, version = Path(sys.argv[1]), sys.argv[2].rstrip("/"), sys.argv[3]
    out.mkdir(parents=True, exist_ok=True)
    procs, counts = {}, {}

    def sink(key):
        if key not in procs:
            f = open(out / f"ocd-{key}.pgn.zst", "wb")
            procs[key] = (subprocess.Popen(["zstd", "-19", "-T0", "-q", "-c"], stdin=subprocess.PIPE, stdout=f), f)
            counts[key] = 0
        return procs[key][0].stdin

    game, tags, in_tags = [], {}, False

    def flush():
        nonlocal game, tags
        if game and tags:
            y = tags.get("Date", "")[:4]
            key = f"{tags.get('Source', 'other').lower().replace('_', '-')}-{era(int(y)) if y.isdigit() else era(None)}"
            sink(key).write("".join(game).encode())
            counts[key] += 1
        game, tags = [], {}

    for line in sys.stdin:
        is_tag = line.startswith("[") and line.rstrip().endswith("]")
        if is_tag and not in_tags:
            flush()
        in_tags = is_tag
        if is_tag:
            name, _, rest = line[1:].partition(" ")
            tags[name] = rest.strip().rstrip("]").strip('"')
        game.append(line)
    flush()
    for p, f in procs.values():
        p.stdin.close()
        p.wait()
        f.close()
    packs = []
    for key in sorted(procs):
        name = f"ocd-{key}.pgn.zst"
        packs.append({
            "id": f"ocd-{key}",
            "name": f"{key.replace('-', ' ').title()}",
            "description": f"{counts[key]:,} games.",
            "kind": "games",
            "database": "ocd",
            "version": version,
            "files": [{"name": name, "url": f"{base}/{name}"}],
        })
    (out / "packs.json").write_text(json.dumps({"packs": packs}, indent=2))
    print(f"{len(packs)} packs, {sum(counts.values()):,} games -> {out}", file=sys.stderr)


main()
