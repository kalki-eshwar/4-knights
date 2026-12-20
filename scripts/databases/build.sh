#!/bin/sh
# Builds the two reference databases from the merged PGN of the Open Chess
# Database (OCD), in the folder this runs from:
#
#   sh scripts/databases/build.sh openchessdb/chessdb.pgn.zst openchessdb
#
# Writes, in the output folder:
#   mcd.pgn.zst          the Masters Chess Database (MCD) as compressed PGN
#   native/mcd.sqdb/     the MCD as a 4Knights database
#   native/ocd.sqdb/     the whole OCD as a 4Knights database
#
# MCD is picked by scripts/databases/make-mcd.py (read its header for the rule).
# Needs `zstd` and python3; `sq` is built with `cargo build --release -p sq-cli`.
set -eu

ocd_pgn="${1:?usage: build.sh <ocd.pgn.zst> <output folder>}"
out="${2:?usage: build.sh <ocd.pgn.zst> <output folder>}"
sq="${SQ:-target/release/sq}"
here="$(dirname "$0")"

mkdir -p "$out/native"
zstd -dc "$ocd_pgn" | python3 "$here/make-mcd.py" | zstd -T0 -10 -q -f -o "$out/mcd.pgn.zst"
"$sq" import "$out/native/mcd.sqdb" "$out/mcd.pgn.zst"
"$sq" import "$out/native/ocd.sqdb" "$ocd_pgn"
