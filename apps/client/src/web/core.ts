// The website's stand-in for the app's Rust side: hands commands to the core
// in its workers.

import { CoreWorker, spareCore, startDatabases } from './coreWorker';
import { STOCKFISH_LITE, STOCKFISH_PATH, Stockfish, type AskArgs } from './stockfish';
import { stockfishWorker } from './stockfishWorker';

export const FILES = 'sq-files';

/**
 * The small engine: a core of its own without databases. It has one thread, so it
 * hears nothing while it thinks. To stop it, its worker is ended, and what
 * it had reported by then is the answer.
 */
export class Thinker {
  private core: CoreWorker | null = null;
  private now: { fen: string; started: number; found: object | null; stop: boolean; resolve: (v: unknown) => void; done: Promise<unknown> } | null = null;

  constructor(private readonly make: () => CoreWorker) {}

  private fresh(): CoreWorker {
    if (!this.core || this.core.broken) {
      this.core?.end();
      this.core = this.make();
      this.core.onReport = (r) => {
        if (!this.now) return;
        this.now.found = r.found as object;
        if (this.now.stop) this.stop();
      };
    }
    return this.core;
  }

  async analyse(args: { fen: string }): Promise<unknown> {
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
  const start = (store: string | null) => new CoreWorker(new Worker(new URL('./core.worker.ts', import.meta.url), { type: 'module' }), module, store);
  const databases = await startDatabases(() => start(FILES));
  const without = () => start(null);
  const engine = new Thinker(without);
  /** Plays the computer's moves, so that a game goes on while something is analysed. */
  const player = spareCore(without);
  /** Puts what Stockfish says into words, also while the databases are at work. */
  const clerk = spareCore(without);
  const stockfish = new Stockfish(stockfishWorker, (cmd, args) => clerk.call(cmd, args));
  const run = async (cmd: string, args: object): Promise<unknown> => {
    // Which engine is meant; none (undefined) is the small one, or all of them where one is to stop.
    const which = (args as { engine?: string | null }).engine?.trim();
    switch (cmd) {
      case 'info':
        return { ...((await databases.call(cmd, args)) as object), stockfish: STOCKFISH_LITE };
      case 'analyse':
        if (which === STOCKFISH_PATH) return stockfish.analyse(args as AskArgs);
        if (which) throw new Error('The website has its own engines only; the app can use others.');
        return engine.analyse(args as { fen: string });
      case 'analysis_progress':
        return which === STOCKFISH_PATH ? stockfish.progress(args as { fen: string }) : engine.progress(args as { fen: string });
      case 'stop_analysis': {
        const small = which === undefined || which === '' ? engine.stop() : false;
        const large = which === undefined || which === STOCKFISH_PATH ? stockfish.stop() : false;
        return small || large;
      }
      case 'engine_options':
        return stockfish.options();
      case 'bot_move':
        return player.call(cmd, args);
      default:
        return databases.call(cmd, args);
    }
  };
  return {
    call: run as <T>(cmd: string, args: object) => Promise<T>,
    end: () => {
      databases.end();
      engine.end();
      player.end();
      stockfish.close();
      clerk.end();
    },
  };
}
