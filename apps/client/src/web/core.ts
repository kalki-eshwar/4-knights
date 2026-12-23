// The website's stand-in for the app's Rust side: hands commands to the core
// in its workers.

import type { FromCore, ToCore } from './core.worker';

export const FILES = 'sq-files';

type Waiting = { resolve: (v: unknown) => void; reject: (e: Error) => void };

class CoreWorker {
  private readonly worker = new Worker(new URL('./core.worker.ts', import.meta.url), { type: 'module' });
  private readonly waiting = new Map<number, Waiting>();
  private last = 0;
  readonly ready: Promise<void>;
  onReport: (r: { fen: string; found: unknown }) => void = () => {};

  constructor(module: WebAssembly.Module, store: string | null) {
    this.ready = new Promise((resolve, reject) => {
      this.worker.onmessage = (e: MessageEvent<FromCore>) => {
        const m = e.data;
        if ('ready' in m) resolve();
        else if ('failed' in m) reject(new Error(m.failed));
        else if ('report' in m) this.onReport(m.report);
        else {
          const w = this.waiting.get(m.id);
          this.waiting.delete(m.id);
          if ('ok' in m.answer) w?.resolve(m.answer.ok);
          else w?.reject(new Error(m.answer.error));
        }
      };
      this.worker.onerror = () => reject(new Error('The chess core could not start in this browser.'));
    });
    this.ready.catch(() => undefined);
    this.post({ start: module, store });
  }

  private post(m: ToCore) {
    this.worker.postMessage(m);
  }

  call(cmd: string, args: unknown): Promise<unknown> {
    const id = ++this.last;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.post({ id, cmd, args });
    });
  }

  end() {
    this.worker.terminate();
    for (const w of this.waiting.values()) w.reject(new Error('The chess core was stopped.'));
    this.waiting.clear();
  }
}

/**
 * The engine: a core of its own without databases. It has one thread, so it
 * hears nothing while it thinks. To stop it, its worker is ended, and what
 * it had reported by then is the answer.
 */
export class Thinker {
  private core: CoreWorker | null = null;
  private now: { fen: string; started: number; found: object | null; stop: boolean; resolve: (v: unknown) => void; done: Promise<unknown> } | null = null;

  constructor(private readonly make: () => CoreWorker) {}

  private fresh(): CoreWorker {
    if (!this.core) {
      this.core = this.make();
      this.core.onReport = (r) => {
        if (!this.now) return;
        this.now.found = r.found as object;
        if (this.now.stop) this.stop();
      };
    }
    return this.core;
  }

  async analyse(args: { fen: string; engine?: string | null }): Promise<unknown> {
    if (args.engine?.trim()) throw new Error('The website has the built-in engine only; the app has more.');
    // The one before gets to say what it found first.
    while (this.now) {
      const { done } = this.now;
      this.stop();
      await done.catch(() => undefined);
    }
    const core = this.fresh();
    let resolve: (v: unknown) => void = () => {};
    const over = new Promise<unknown>((r) => (resolve = r));
    const mine = { fen: args.fen, started: performance.now(), found: null, stop: false, resolve, done: over };
    mine.done = Promise.race([over, core.call('analyse', args)]).finally(() => {
      if (this.now === mine) this.now = null;
    });
    this.now = mine;
    return mine.done;
  }

  progress(a: { fen: string }): unknown {
    const n = this.now;
    return n?.found && n.fen === a.fen ? { ...n.found, ms: performance.now() - n.started } : null;
  }

  /** Ends what it is thinking about. Without `atOnce` it first gets to say something. */
  stop(atOnce = false): boolean {
    const n = this.now;
    if (!n) return false;
    if (!n.found && !atOnce) {
      n.stop = true;
      return true;
    }
    this.now = null;
    if (n.found) n.resolve(n.found);
    this.core?.end();
    this.core = null;
    return true;
  }

  end() {
    this.stop(true);
    this.core?.end();
    this.core = null;
  }
}

/** Starts the core and returns how to call it, and how to end it. */
export async function startCores(bytes: ArrayBuffer): Promise<{ call: <T>(cmd: string, args: object) => Promise<T>; end: () => void }> {
  const module = await WebAssembly.compile(bytes);
  const databases = new CoreWorker(module, FILES);
  await databases.ready;
  const engine = new Thinker(() => new CoreWorker(module, null));
  /** Plays the computer's moves, so that a game goes on while something is analysed. */
  let player: CoreWorker | null = null;
  const run = (cmd: string, args: object): Promise<unknown> => {
    switch (cmd) {
      case 'analyse':
        return engine.analyse(args as { fen: string });
      case 'analysis_progress':
        return Promise.resolve(engine.progress(args as { fen: string }));
      case 'stop_analysis':
        return Promise.resolve(engine.stop());
      case 'bot_move':
        return (player ??= new CoreWorker(module, null)).call(cmd, args);
      default:
        return databases.call(cmd, args);
    }
  };
  return {
    call: run as <T>(cmd: string, args: object) => Promise<T>,
    end: () => {
      databases.end();
      engine.end();
      player?.end();
    },
  };
}
