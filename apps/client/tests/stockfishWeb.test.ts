import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { goFor, Lines, readOption, Stockfish, STOCKFISH_LITE, type Speaker } from '../src/web/stockfish';
import { inBackup } from '../src/shell/backup';

const folder = join(process.cwd(), 'src', 'web', 'stockfish');

test('the engine files are the ones that were published', () => {
  const said = readFileSync(join(folder, 'README.md'), 'utf8');
  for (const name of ['stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm']) {
    const sum = createHash('sha256').update(readFileSync(join(folder, name))).digest('hex');
    assert.ok(said.includes(`${sum}  ${name}`), name);
  }
});

test('options, lines and limits are read as UCI has them', () => {
  assert.deepEqual(readOption('option name Hash type spin default 16 min 1 max 33554432'), { name: 'Hash', kind: 'spin', default: '16', min: 1, max: 33554432, vars: [] });
  assert.deepEqual(readOption('option name Skill Level type spin default 20 min 0 max 20')?.name, 'Skill Level');
  assert.deepEqual(readOption('option name Style type combo default Solid Play var Solid Play var Risky')?.default, 'Solid Play');
  assert.equal(readOption('option name Clear Hash type button')?.default, '');
  assert.equal(readOption('id name Stockfish'), null);

  const l = new Lines();
  assert.ok(l.hear('info depth 9 multipv 2 score cp 1 pv d2d4'));
  assert.ok(l.hear('info depth 9 multipv 1 score cp 3 pv e2e4'));
  assert.ok(!l.hear('info depth 10 multipv 1 score cp 9 lowerbound nodes 1 pv e2e4'));
  assert.ok(!l.hear('info depth 8 multipv 1 score cp 0 pv a2a3'));
  assert.ok(!l.hear('info depth 9 currmove e2e4 currmovenumber 1'));
  assert.deepEqual(l.all().map((x) => x.slice(-4)), ['e2e4', 'd2d4']);

  assert.deepEqual(goFor({ fen: '', infinite: true, ms: 5 }), { go: 'go infinite', ms: null });
  assert.deepEqual(goFor({ fen: '', depth: 20 }), { go: 'go depth 20', ms: null });
  assert.deepEqual(goFor({ fen: '', depth: 20, ms: 1000 }), { go: 'go depth 20 movetime 1000', ms: 1000 });
  assert.deepEqual(goFor({ fen: '' }), { go: 'go movetime 700', ms: 700 });
});

/** An engine that thinks until it is told to stop, unless it was given a time. */
class Pretend implements Speaker {
  static all: Pretend[] = [];
  onmessage: ((e: MessageEvent<string>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  heard: string[] = [];
  thinking = false;
  gone = false;
  constructor() {
    Pretend.all.push(this);
  }
  say(...lines: string[]) {
    setTimeout(() => !this.gone && lines.forEach((data) => this.onmessage?.({ data } as MessageEvent<string>)), 1);
  }
  postMessage(l: string) {
    this.heard.push(l);
    if (l === 'uci') this.say('id name x', 'option name Hash type spin default 16 min 1 max 33554432', 'option name Threads type spin default 1 min 1 max 1', 'option name MultiPV type spin default 1 min 1 max 256', 'uciok');
    if (l === 'isready') this.say('readyok');
    if (l.startsWith('go')) {
      assert.ok(!this.thinking, 'one search at a time');
      this.thinking = true;
      this.say('info depth 1 multipv 1 score cp 5 pv e2e4');
    }
    if (l === 'stop' || /^go .*movetime/.test(l)) {
      if (!this.thinking) return;
      this.thinking = false;
      this.say('bestmove e2e4');
    }
  }
  terminate() {
    this.gone = true;
  }
}

const engine = () => {
  Pretend.all = [];
  return new Stockfish(
    () => new Pretend(),
    (cmd, args) => Promise.resolve(cmd === 'engine_position' ? `fen ${(args as { fen: string }).fen}` : args),
  );
};
type Said = { fen: string; infos: string[]; best: string | null; engine: string };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('a new position ends the search before it, and each gets its own answer', async () => {
  const s = engine();
  const first = s.analyse({ fen: 'A', infinite: true });
  // However busy the computer is.
  const thinksAbout = async (fen: string) => {
    for (let i = 0; i < 500 && !(await s.progress({ fen })); i++) await pause(10);
  };
  await thinksAbout('A');
  assert.deepEqual(((await s.progress({ fen: 'A' })) as Said).best, null);
  assert.equal(await s.progress({ fen: 'B' }), null);
  // Three in a row, as when somebody steps through a game quickly.
  const more = ['B', 'C', 'D'].map((fen) => s.analyse({ fen, infinite: true, lines: 3 }));
  await thinksAbout('D');
  assert.ok(s.stop());
  const got = (await Promise.all([first, ...more])) as Said[];
  assert.deepEqual(got.map((g) => [g.fen, g.best, g.engine]), ['A', 'B', 'C', 'D'].map((f) => [f, 'e2e4', STOCKFISH_LITE]));
  assert.equal(Pretend.all.length, 1);
  // The table is set once, and the number of lines when it changes.
  assert.equal(Pretend.all[0].heard.filter((l) => l.includes('Hash')).join(), 'setoption name Hash value 64');
  assert.equal(Pretend.all[0].heard.filter((l) => l.includes('MultiPV')).join(), 'setoption name MultiPV value 3');
  assert.equal(s.stop(), false);
});

test('an engine that breaks down says so, and the next search has a new one', async () => {
  const s = engine();
  const lost = s.analyse({ fen: 'A', infinite: true });
  await pause(20);
  Pretend.all[0].onerror!({} as ErrorEvent);
  await assert.rejects(lost, /stopped/);
  assert.equal(((await s.analyse({ fen: 'B', ms: 50 })) as Said).fen, 'B');
  assert.equal(Pretend.all.length, 2);
  s.close();
  await assert.rejects(s.analyse({ fen: 'C' }), /stopped/);
});

test('settings are kept in bounds, and those without a use here are not offered', async () => {
  const s = engine();
  assert.deepEqual((await s.options()).options.map((o) => [o.name, o.default, o.max]), [['Hash', '64', 512], ['MultiPV', '1', 256]]);
  await s.analyse({ fen: 'A', ms: 50, options: { Hash: '99999', Threads: '8', Nonsense: 'x\nquit' } });
  await s.analyse({ fen: 'A', ms: 50 });
  assert.deepEqual(Pretend.all[0].heard.filter((l) => l.startsWith('setoption')), ['setoption name Hash value 512', 'setoption name Hash value 64']);
});

test('which engines think is a matter of each device', () => {
  // Or a backup would switch on engines that the other computer does not have.
  assert.equal(inBackup('sq.engine.shown'), false);
  assert.equal(inBackup('sq.engine.lines'), true);
});
