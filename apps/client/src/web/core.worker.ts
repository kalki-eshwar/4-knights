// The core in a worker of the website. Two run: one has the databases, one
// thinks about positions (and is ended when it should stop).

import { Files } from './files';
import { startCore, type Answer } from './instance';

export type ToCore = { start: WebAssembly.Module; store: string | null } | { id: number; cmd: string; args: unknown };
export type FromCore = { ready: true } | { failed: string } | { id: number; answer: Answer } | { report: { fen: string; found: unknown } };

const send = (m: FromCore) => (self as unknown as { postMessage: (m: FromCore) => void }).postMessage(m);

let run: ((cmd: string, args: unknown) => Answer) | null = null;
let begin: (() => Promise<void>) | null = null;
let files: Files | null = null;
/** The database that is open, to open it again when the core had to be started anew. */
let main: unknown = null;

/** Runs a command of our own after starting anew. */
const again = (cmd: string, args: unknown) => void (args && run?.(cmd, args));

async function answer(cmd: string, args: unknown): Promise<Answer> {
  if (!run) return { error: 'The chess core is not running.' };
  let a: Answer;
  try {
    a = run(cmd, args);
  } catch (e) {
    // It gave up in the middle: everything goes back to how it was before.
    console.error(e);
    run = null;
    await files!.load();
    await begin!();
    again('open_database', main);
    return { error: 'That was too much for the website. The app may be able to do it.' };
  }
  try {
    await files!.save();
  } catch (e) {
    return { error: (e as Error).message };
  }
  if ('ok' in a && cmd === 'open_database') main = { ...(args as object), create: false };
  if ('ok' in a && cmd === 'close_database') main = null;
  return a;
}

let queue: Promise<unknown> = Promise.resolve();
self.onmessage = (e: MessageEvent<ToCore>) => {
  const m = e.data;
  // One after the other: the next one starts when what this one did is saved.
  queue = queue.then(async () => {
    if ('start' in m) {
      try {
        files = m.store ? await Files.open(m.store) : new Files(null);
        begin = async () => {
          run = await startCore(m.start, files!, (report) => send({ report }));
        };
        await begin();
        await files.save();
        send({ ready: true });
      } catch (err) {
        send({ failed: (err as Error).message });
      }
    } else {
      const a = await answer(m.cmd, m.args).catch((err: Error): Answer => ({ error: err.message }));
      send({ id: m.id, answer: a });
    }
  });
};
