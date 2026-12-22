#!/usr/bin/env python3
"""Makes the opening books that come with 4Knights.

The words are in openings.json, next to this file: what each opening is about,
the plans of both sides, and its chapters. The moves, how often they were
played and how they scored come from a database (the Masters Chess Database),
the evaluations from Stockfish, which is part of `sq`, and the model games are the
strongest ones of the database that go through a chapter.

  cargo build --release -p sq-cli
  python3 scripts/books/make-openings.py --sq target/release/sq --db mcd.sqdb \
      --out apps/client/src/data/openings

`--check` only looks whether every line is legal and how often it was played.
"""

import argparse
import heapq
import json
import pathlib
import queue
import re
import subprocess
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
HERE = pathlib.Path(__file__).resolve().parent
POSITIONS = 240  # in one book, not counting the lines of its chapters
MAX_PLY = 32
ENGINE_MS = 200
# Fast games make poor examples. Titles before a name mean an online event.
FAST = re.compile(r"SCC|blitz|rapid|bullet|speed|online|titled|armageddon|tie-?break|play-?off|freestyle|960|Day \d|\b[GI]M ", re.I)


def call(port, command, **args):
    r = urllib.request.Request(
        f"http://127.0.0.1:{port}/api/{command}",
        json.dumps(args).encode(),
        {"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(r, timeout=120) as f:
        return json.load(f)


def key(fen):
    return " ".join(fen.split(" ")[:4])


def bare(san):
    return re.sub(r"[+#!?]", "", san)


class Maker:
    def __init__(self, port, engines):
        self.port = port
        self.engines = queue.Queue()
        for e in engines:
            self.engines.put(e)
        self.trees, self.plays, self.evals = {}, {}, {}
        self.lock = threading.Lock()

    def tree(self, fen):
        k = key(fen)
        if k not in self.trees:
            self.trees[k] = call(self.port, "tree", fen=fen)["moves"]
        return self.trees[k]

    def play(self, fen, uci):
        k = (key(fen), uci)
        if k not in self.plays:
            self.plays[k] = call(self.port, "play", fen=fen, uci=uci)["position"]["fen"]
        return self.plays[k]

    def line(self, fen, sans, where):
        """The moves of a written line, as [(fen before, uci, san)] and the fen after it."""
        out = []
        for s in sans.split():
            legal = call(self.port, "position", fen=fen)["legal"]
            m = next((m for m in legal if bare(m["san"]) == bare(s)), None)
            if not m:
                raise SystemExit(f"{where}: {s} is not possible after {' '.join(x[2] for x in out)}")
            out.append((fen, m["uci"], m["san"]))
            fen = self.play(fen, m["uci"])
        return out, fen

    def evaluate(self, fen):
        """The engine's score in centipawns, from White's side."""
        k = key(fen)
        with self.lock:
            if k in self.evals:
                return self.evals[k]
        e = self.engines.get()
        try:
            a = call(e, "analyse", fen=fen, ms=ENGINE_MS, engine="builtin:stockfish", options={"Threads": "1"})
        finally:
            self.engines.put(e)
        # Both are from White's side already.
        cp = (3000 if a["mate"] > 0 else -3000) if a.get("mate") else a.get("cp")
        with self.lock:
            self.evals[k] = cp
        return cp

    def models(self, fen):
        """One good win for each side, by strong players, through this position."""
        out = []
        for result in ("1-0", "0-1"):
            found = call(self.port, "search_games", fen=fen, result=result, sort="elo", descending=True, limit=150)["games"]
            slow = [
                g
                for g in found
                if g["date"][:4].isdigit()
                and max(g.get("white_elo") or 0, g.get("black_elo") or 0) < 2890
                and not FAST.search(f"{g['event']} {g['site']} {g['white']} {g['black']}")
            ]
            for g in (slow or found)[:1]:
                full = call(self.port, "load_game", id=g["id"])
                h = full["header"]
                out.append(
                    {
                        "white": h["white"],
                        "black": h["black"],
                        "whiteElo": h.get("white_elo"),
                        "blackElo": h.get("black_elo"),
                        "event": "" if h["white"].split(",")[0] in h.get("event", "") else h.get("event", "").replace("_", " "),
                        "date": h.get("date", ""),
                        "result": result,
                        "moves": " ".join(m["san"] for m in full["moves"]),
                    }
                )
        return out


def score(m):
    """White's share of the points, in percent."""
    n = m["white_wins"] + m["draws"] + m["black_wins"]
    return round(100 * (m["white_wins"] + m["draws"] / 2) / n) if n else None


def parting(c, chapters, before):
    """The move, counted from 0, that makes a chapter what it is; its games are counted there.

    It is where the chapter leaves all the others, or the last move its name gives
    with a number, such as 4...Bb4. `before` moves come ahead of the chapters."""
    ucis = [m["uci"] for m in c["moves"]]
    at = 0
    for o in chapters:
        if o is not c:
            same = 0
            for x, y in zip(ucis, (m["uci"] for m in o["moves"])):
                if x != y:
                    break
                same += 1
            at = max(at, same)
    name, last = bare(c["name"]) + " ", ""
    for i, m in enumerate(c["moves"]):
        number, white, san = (before + i) // 2 + 1, (before + i) % 2 == 0, bare(m["san"])
        forms = [f"{number}.{san} "] if white else [f"{number}...{san} ", f"{number}.{last} {san} "]
        if any(x in name for x in forms):
            at = max(at, i)
        last = san
    return min(at, len(ucis) - 1)


def make(maker, b, check):
    root, at = maker.line(START, b["root"], b["name"])
    chapters, must = [], {}
    for fen, uci, _ in root:
        must.setdefault(key(fen), (fen, []))[1].append(uci)
    for c in b["chapters"]:
        line, end = maker.line(at, c["line"], f"{b['name']}, {c['name']}")
        for fen, uci, _ in line:
            must.setdefault(key(fen), (fen, []))[1].append(uci)
        # The last position of the line that enough games reached: where the chapter is.
        reached = [(f, sum(m["games"] for m in maker.tree(f))) for f in [x[0] for x in line][1:] + [end]]
        chapters.append({**c, "moves": [{"uci": u, "san": s} for _, u, s in line], "end": end, "reached": reached})
    if check:
        for c in chapters:
            print(f"{b['id']:14} {c['name'][:34]:34} games after each move: {' '.join(str(n) for _, n in c['reached'])}")
        return None

    side = b["side"]
    chosen = {}
    heap = [(0, 0, at, len(root))]
    order = 0

    def pick(fen, extra=()):
        moves = maker.tree(fen)
        total = sum(m["games"] for m in moves) or 1
        own = fen.split(" ")[1] == side
        top = [m for m in moves if m["games"] >= 3 and m["games"] / total >= 0.04][: 3 if own else 5]
        top += [m for m in moves if m["uci"] in extra and m not in top]
        known = {m["uci"] for m in top}
        rows = [
            {"uci": m["uci"], "san": m["san"], "games": m["games"], "weight": round(100 * m["games"] / total, 1), "score": score(m)}
            for m in top
        ]
        # A line of a chapter that nobody in the database played.
        for u in extra:
            if u not in known:
                san = next(m["san"] for m in call(maker.port, "position", fen=fen)["legal"] if m["uci"] == u)
                rows.append({"uci": u, "san": san, "games": 0, "weight": 0, "score": None})
                known.add(u)
        return rows

    for k, (fen, extra) in must.items():
        chosen[k] = (fen, pick(fen, extra))
    while heap and len(chosen) < POSITIONS + len(must):
        _, _, fen, ply = heapq.heappop(heap)
        k = key(fen)
        rows = chosen[k][1] if k in chosen else pick(fen)
        if not rows:
            continue
        chosen[k] = (fen, rows)
        if ply >= MAX_PLY:
            continue
        for m in rows:
            after = maker.play(fen, m["uci"])
            order += 1
            if m["games"] and not (key(after) in chosen and key(after) not in must):
                heapq.heappush(heap, (-m["games"], order, after, ply + 1))
            if key(after) in must:
                must.pop(key(after))

    jobs = [(fen, m) for fen, rows in chosen.values() for m in rows]
    ends = {(key(f), m["uci"]): maker.play(f, m["uci"]) for f, m in jobs}
    with ThreadPoolExecutor(maker.engines.qsize()) as pool:
        for (f, m), cp in zip(jobs, pool.map(lambda j: maker.evaluate(ends[(key(j[0]), j[1]["uci"])]), jobs)):
            if cp is not None:
                m["eval"] = cp

    out = []
    for c in chapters:
        deep = [f for f, n in c["reached"] if n >= 4] or [c["reached"][0][0]]
        out.append(
            {
                "name": c["name"],
                "note": c["note"],
                "moves": c["moves"],
                "games": c["reached"][parting(c, chapters, len(root))][1],
                "eval": maker.evaluate(c["end"]),
                "models": maker.models(deep[-1]),
            }
        )
    return {
        "format": "4knights-book",
        "version": 1,
        "name": b["name"],
        "positions": {k: rows for k, (_, rows) in chosen.items()},
        "guide": {
            "id": b["id"],
            "side": side,
            "about": b["about"],
            "root": [{"uci": u, "san": s} for _, u, s in root],
            "white": b["white"],
            "black": b["black"],
            "chapters": out,
        },
    }


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--sq", required=True)
    p.add_argument("--db", required=True)
    p.add_argument("--out")
    p.add_argument("--jobs", type=int, default=6)
    p.add_argument("--only", help="ids of the books to make, with commas")
    p.add_argument("--check", action="store_true")
    a = p.parse_args()
    books = json.loads((HERE / "openings.json").read_text())
    first = 8291
    ports = [first + i for i in range(1 if a.check else 1 + a.jobs)]
    servers = [
        subprocess.Popen([a.sq, "serve", "--port", str(q), *(["--db", a.db] if q == first else [])], stdout=subprocess.DEVNULL)
        for q in ports
    ]
    try:
        for q in ports:
            for _ in range(100):
                try:
                    call(q, "position", fen=START)
                    break
                except OSError:
                    time.sleep(0.1)
        maker = Maker(first, ports[1:])
        index = []
        for b in books:
            if a.only and b["id"] not in a.only.split(","):
                continue
            t = time.time()
            made = make(maker, b, a.check)
            if not made:
                continue
            out = pathlib.Path(a.out)
            out.mkdir(parents=True, exist_ok=True)
            text = json.dumps(made, ensure_ascii=False, separators=(",", ":"))
            (out / f"{b['id']}.json").write_text(text + "\n")
            index.append(
                {
                    **{k: b[k] for k in ("id", "name", "side", "group", "eco", "about")},
                    "root": " ".join(x["san"] for x in made["guide"]["root"]),
                    "positions": len(made["positions"]),
                    "chapters": len(made["guide"]["chapters"]),
                }
            )
            print(f"{b['id']:14} {len(made['positions'])} positions, {len(text) // 1024} KB, {time.time() - t:.0f} s", flush=True)
        if index and not a.only:
            (pathlib.Path(a.out) / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n")
    finally:
        for s in servers:
            s.terminate()


if __name__ == "__main__":
    main()
