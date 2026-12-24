// One worker of the website with the core in it, and how to start one.

import type { FromCore, ToCore } from './core.worker';

type Waiting = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class CoreWorker {
  private readonly waiting = new Map<number, Waiting>();
  private last = 0;
  readonly ready: Promise<void>;
  /** Why it never got going; it answers nothing then. */
  broken: Error | null = null;
  /** Its script did not load, as when the computer went to sleep at that moment: another try may do. */
  unloaded = false;
  onReport: (r: { fen: string; found: unknown }) => void = () => {};

  constructor(
    private readonly worker: Worker,
    module: WebAssembly.Module,
    store: string | null,
  ) {
    this.ready = new Promise((resolve, reject) => {
      let going = false;
      const fail = (e: Error) => {
        if (!going) this.broken = e;
        reject(e);
        for (const w of this.waiting.values()) w.reject(e);
        this.waiting.clear();
      };
      this.worker.onmessage = (e: MessageEvent<FromCore>) => {
        const m = e.data;
        if ('ready' in m) {
          going = true;
          resolve();
        } else if ('failed' in m) fail(new Error(m.failed));
        else if ('report' in m) this.onReport(m.report);
        else {
          const w = this.waiting.get(m.id);
          this.waiting.delete(m.id);
          if ('ok' in m.answer) w?.resolve(m.answer.ok);
          else w?.reject(new Error(m.answer.error));
        }
      };
      this.worker.onerror = () => {
        this.unloaded = !going;
        fail(new Error(going ? 'The chess core ran into an error.' : 'The chess core could not start in this browser.'));
      };
    });
    this.ready.catch(() => undefined);
    this.post({ start: module, store });
  }

  private post(m: ToCore) {
    this.worker.postMessage(m);
  }

  call(cmd: string, args: unknown): Promise<unknown> {
    if (this.broken) return Promise.reject(this.broken);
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

/** The core with the databases. A script that did not load gets two more tries. */
export async function startDatabases(make: () => CoreWorker, wait = 500): Promise<CoreWorker> {
  for (let left = 2; ; left--) {
    const core = make();
    try {
      await core.ready;
      return core;
    } catch (e) {
      core.end();
      if (!core.unloaded || !left) throw e;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** A core that is started when it is first needed, and anew if it did not get going. */
export function spareCore(make: () => CoreWorker) {
  let core: CoreWorker | null = null;
  return {
    call(cmd: string, args: unknown): Promise<unknown> {
      if (core?.broken) core.end();
      if (!core || core.broken) core = make();
      return core.call(cmd, args);
    },
    end: () => core?.end(),
  };
}
