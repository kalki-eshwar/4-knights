// Stockfish on the website: a small build of it in a worker of its own, which
// speaks UCI in messages. The core puts what it says into the form of every
// other analysis (the commands `engine_position` and `engine_said`).

/** What the app calls it, and how it is chosen (as the one inside the app is). */
export const STOCKFISH_LITE = 'Stockfish 19 Lite';
export const STOCKFISH_PATH = 'builtin:stockfish';

/** As much of a `Worker` as is needed here. */
export interface Speaker {
  postMessage(line: string): void;
  onmessage: ((e: MessageEvent<string>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface EngineOption {
  name: string;
  kind: string;
  default: string;
  min: number | null;
  max: number | null;
  vars: string[];
}

export interface AskArgs {
  fen: string;
  ms?: number | null;
  infinite?: boolean;
  depth?: number | null;
  start_fen?: string | null;
  moves?: string[];
  lines?: number | null;
  options?: Record<string, string>;
}

/** Reads `option name Hash type spin default 16 min 1 max 1024`. */
export function readOption(line: string): EngineOption | null {
  const m = /^option name (.+?) type (\S+)\s*(.*)$/.exec(line.trim());
  if (!m) return null;
  const rest = m[3];
  const number = (word: string) => {
    const n = new RegExp(`(?:^| )${word} (-?\\d+)`).exec(rest);
    return n ? Number(n[1]) : null;
  };
  return {
    name: m[1],
    kind: m[2],
    default: /(?:^| )default ?(.*?)(?= (?:min|max|var) |$)/.exec(` ${rest}`)?.[1] ?? '',
    min: number('min'),
    max: number('max'),
    vars: [...rest.matchAll(/(?:^| )var (\S+)/g)].map((v) => v[1]),
  };
}

/** The last word on each candidate move, best first. */
export class Lines {
  private readonly best = new Map<number, { depth: number; line: string }>();

  /** True if `line` had something new. A bound is a guess, and a shallower line is old news. */
  hear(line: string): boolean {
    if (!line.startsWith('info ') || !/ pv \S/.test(line) || / (?:lower|upper)bound/.test(line)) return false;
    const n = (word: string) => Number(new RegExp(` ${word} (\\d+)`).exec(line)?.[1] ?? 0);
    const [slot, depth] = [n('multipv') || 1, n('depth')];
    if ((this.best.get(slot)?.depth ?? -1) > depth) return false;
    this.best.set(slot, { depth, line });
    return true;
  }

  all(): string[] {
    return [...this.best].sort((a, b) => a[0] - b[0]).map(([, l]) => l.line);
  }
}

/** The `go` command, and how long it may take (null: until it is told to stop). */
export function goFor(a: AskArgs): { go: string; ms: number | null } {
  if (a.infinite) return { go: 'go infinite', ms: null };
  const depth = a.depth ? ` depth ${Math.max(1, Math.round(a.depth))}` : '';
  if (a.depth && a.ms == null) return { go: `go${depth}`, ms: null };
  const ms = Math.min(600_000, Math.max(50, Math.round(a.ms ?? 700)));
  return { go: `go${depth} movetime ${ms}`, ms };
}

interface Search {
  fen: string;
  started: number;
  lines: Lines;
  stop: boolean;
  going: boolean;
}

/** Settings that make no sense in a browser: one thread, and one network. */
const HIDDEN = new Set(['Threads', 'EvalFile', 'Debug Log File', 'SyzygyPath']);
const START_WAIT = 60_000;
const STOP_WAIT = 4_000;
/** The memory for its table, unless chosen, in MB; and the most a page is given. */
const HASH = '64';
const MOST_HASH = 512;

export class Stockfish {
  private worker: Speaker | null = null;
  private listen: (line: string) => void = () => {};
  private fail: (e: Error) => void = () => {};
  private declared: EngineOption[] = [];
  private sent = new Map<string, string>();
  private now: Search | null = null;
  /** The one that came last; the ones before it end at once. */
  private newest: Search | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly make: () => Speaker,
    private readonly core: (cmd: string, args: object) => Promise<unknown>,
  ) {}

  /** Sends some lines and waits for the one that answers them. */
  private ask(lines: string[], answer: (line: string) => boolean, ms: number | null, what: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const over = (then: () => void) => {
        clearTimeout(timer);
        this.listen = () => {};
        this.fail = () => {};
        then();
      };
      this.fail = (e) => over(() => reject(e));
      this.listen = (line) => answer(line) && over(resolve);
      if (ms !== null) timer = setTimeout(() => this.lose(new Error(what)), ms);
      for (const l of lines) this.worker!.postMessage(l);
    });
  }

  /** Gives this one up; the next question starts another. */
  private lose(e: Error) {
    this.worker?.terminate();
    this.worker = null;
    this.sent.clear();
    this.fail(e);
  }

  private async ready(): Promise<void> {
    if (this.closed) throw new Error('Stockfish was stopped.');
    if (this.worker) return;
    const w = (this.worker = this.make());
    w.onmessage = (e) => {
      if (typeof e.data === 'string') for (const l of e.data.split('\n')) this.listen(l);
    };
    w.onerror = () => this.lose(new Error('Stockfish stopped. It starts again with the next position.'));
    const options: EngineOption[] = [];
    await this.ask(
      ['uci'],
      (l) => {
        const o = readOption(l);
        if (o) options.push(o);
        return l.trim() === 'uciok';
      },
      START_WAIT,
      'Stockfish did not load. Is the internet there?',
    );
    this.declared = options
      .filter((o) => !HIDDEN.has(o.name))
      .map((o) => (o.name === 'Hash' ? { ...o, default: HASH, max: Math.min(o.max ?? MOST_HASH, MOST_HASH) } : o));
  }

  /** Tells it what was chosen, where that is news. What is no longer chosen goes back to how it was. */
  private async set(chosen: Record<string, string>) {
    const changed: string[] = [];
    for (const o of this.declared) {
      if (o.kind === 'button') continue;
      let value = String(chosen[o.name] ?? o.default);
      if (o.kind === 'spin') value = String(Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, Math.round(Number(value)) || 0)));
      if (/[\r\n]/.test(value) || (this.sent.get(o.name) ?? (o.name === 'Hash' ? '' : o.default)) === value) continue;
      this.sent.set(o.name, value);
      changed.push(`setoption name ${o.name} value ${value || '<empty>'}`);
    }
    if (changed.length) await this.ask([...changed, 'isready'], (l) => l.trim() === 'readyok', START_WAIT, 'Stockfish did not get ready.');
  }

  analyse(a: AskArgs): Promise<unknown> {
    const mine: Search = { fen: a.fen, started: performance.now(), lines: new Lines(), stop: false, going: false };
    if (this.newest) this.end(this.newest);
    this.newest = mine;
    const done = this.queue.then(() => this.search(mine, a));
    this.queue = done.catch(() => undefined);
    return done;
  }

  private async search(mine: Search, a: AskArgs): Promise<unknown> {
    const position = await this.core('engine_position', a);
    await this.ready();
    await this.set({ ...a.options, MultiPV: String(Math.min(8, Math.max(1, a.lines ?? 1))) });
    const { go, ms } = goFor(a);
    let best = '';
    mine.started = performance.now();
    mine.going = true;
    this.now = mine;
    try {
      const over = this.ask(
        [`position ${String(position)}`, go],
        (l) => {
          if (!l.startsWith('bestmove')) return void mine.lines.hear(l), false;
          best = l.split(' ')[1] ?? '';
          return true;
        },
        ms === null ? null : ms + STOP_WAIT,
        'Stockfish did not finish its search.',
      );
      // Told to stop before it began: a moment's thought is an answer too.
      if (mine.stop) this.worker?.postMessage('stop');
      await over;
    } finally {
      this.now = null;
      mine.going = false;
    }
    return this.said(mine, best);
  }

  private said(s: Search, best: string | null): Promise<unknown> {
    return this.core('engine_said', { fen: s.fen, engine: STOCKFISH_LITE, infos: s.lines.all(), best, ms: performance.now() - s.started });
  }

  /** What it has found so far, if it is looking at that position. */
  async progress(a: { fen: string }): Promise<unknown> {
    const s = this.now;
    return s && s.fen === a.fen && s.lines.all().length ? this.said(s, null) : null;
  }

  private end(s: Search) {
    if (s.stop) return;
    s.stop = true;
    if (s.going) this.worker?.postMessage('stop');
  }

  stop(): boolean {
    const s = this.newest;
    if (!s || s.stop) return false;
    this.end(s);
    return s.going;
  }

  /** Its name and settings, for the engine settings screen. */
  options(): Promise<{ name: string; options: EngineOption[] }> {
    // Asked in its turn, or a search without an end would never let it answer.
    const done = this.declared.length ? Promise.resolve() : this.queue.then(() => this.ready());
    if (!this.declared.length) this.queue = done.catch(() => undefined);
    return done.then(() => ({ name: STOCKFISH_LITE, options: this.declared }));
  }

  close() {
    this.closed = true;
    this.lose(new Error('Stockfish was stopped.'));
  }
}
