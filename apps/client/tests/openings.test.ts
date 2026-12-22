import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { bookKey, isBook, type Book } from '../src/books';

// The tests run from a temporary folder; the books stay in the project.
const dir = join(process.cwd(), 'src', 'data', 'openings');
const read = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown;
const index = read('index.json') as { id: string; name: string; side: string; root: string; positions: number; chapters: number }[];

describe('the opening books', () => {
  test('the list and the files agree', () => {
    assert.deepEqual(readdirSync(dir).filter((f) => f !== 'index.json').sort(), index.map((o) => `${o.id}.json`).sort());
    assert.ok(index.length >= 20);
  });

  for (const o of index) {
    test(o.name, () => {
      const b = read(`${o.id}.json`);
      assert.ok(isBook(b));
      const { guide, positions } = b as Book;
      assert.ok(guide && guide.id === o.id && guide.side === o.side && guide.chapters.length === o.chapters);
      assert.equal(guide.root.map((m) => m.san).join(' '), o.root);
      assert.equal(Object.keys(positions).length, o.positions);
      assert.ok(guide.white.length && guide.black.length && guide.about);
      // Every chapter starts with a move the book knows.
      const known = new Set(Object.values(positions).flatMap((l) => l.map((m) => m.uci)));
      for (const c of guide.chapters) {
        assert.ok(c.note && c.moves.length >= 3 && c.moves.every((m) => known.has(m.uci)), c.name);
        // A main line does not lose: an engine score far off means a wrong move or a wrong sign.
        assert.ok(c.eval !== null && Math.abs(c.eval) < 150, `${c.name}: ${c.eval}`);
      }
      // Each chapter counts its own games, not those of the position it shares with others.
      const start = positions[Object.keys(positions)[0]].reduce((n, m) => n + m.games, 0);
      const counts = guide.chapters.map((c) => c.games);
      // Two small ones can be equal by chance.
      assert.ok(new Set(counts).size >= counts.length - 1, `the same count again and again: ${counts.join(' ')}`);
      assert.ok(counts.every((n) => n > 0 && n < start), counts.join(' '));
      for (const [k, moves] of Object.entries(positions)) {
        assert.equal(bookKey(`${k} 0 1`), k);
        for (const m of moves) assert.ok(m.weight >= 0 && m.weight <= 100 && (m.score == null || (m.score >= 0 && m.score <= 100)));
      }
    });
  }
});
