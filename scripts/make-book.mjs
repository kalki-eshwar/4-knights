// Builds an opening book from the opening tree of the database that
// `sq serve` has open, the same way the app's "Build a book" does:
//
//   target/debug/sq serve --db <masters database folder>
//   node scripts/make-book.mjs "Masters" apps/client/src/data/masters-book.json [depth] [breadth] [minGames] [maxPositions]
//
// The book lists, for each position reached, the most played moves and the
// share of the position's games each had.

import { writeFileSync } from 'node:fs';

const [name, out, depthArg, breadthArg, minArg, maxArg] = process.argv.slice(2);
if (!name || !out) {
  console.error('usage: node scripts/make-book.mjs <name> <out.json> [depth] [breadth] [minGames] [maxPositions]');
  process.exit(2);
}
const depth = Number(depthArg ?? 20);
const breadth = Number(breadthArg ?? 4);
const minGames = Number(minArg ?? 25);
const maxPositions = Number(maxArg ?? 6000);
const base = process.env.SQ_URL ?? 'http://127.0.0.1:8164';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

async function call(cmd, args) {
  const r = await fetch(`${base}/api/${cmd}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${cmd}: ${r.status} ${await r.text()}`);
  return r.json();
}

const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
const book = { format: '4knights-book', version: 1, name, positions: {} };
const queue = [{ fen: START, ply: 0 }];
const seen = new Set();
let done = 0;
while (queue.length && done < maxPositions) {
  const { fen, ply } = queue.shift();
  const k = key(fen);
  if (seen.has(k) || ply >= depth) continue;
  seen.add(k);
  const tree = await call('tree', { fen });
  const total = tree.moves.reduce((s, m) => s + m.games, 0) || 1;
  const picked = tree.moves
    .filter((m) => m.games >= minGames)
    .sort((a, b) => b.games - a.games)
    .slice(0, breadth);
  done++;
  if (!picked.length) continue;
  book.positions[k] = picked.map((m) => ({ uci: m.uci, san: m.san, games: m.games, weight: Math.round((m.games / total) * 1000) / 10 }));
  for (const m of picked) {
    const r = await call('play', { fen, uci: m.uci });
    queue.push({ fen: r.position.fen, ply: ply + 1 });
  }
  if (done % 500 === 0) console.error(`${done} positions read, ${queue.length} waiting`);
}
writeFileSync(out, JSON.stringify(book));
console.error(`${Object.keys(book.positions).length} positions written to ${out}`);
