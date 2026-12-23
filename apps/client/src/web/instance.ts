// One running core: the WebAssembly module with its files.

import type { Files } from './files';
import { ROOT_NAME, wasi } from './wasi';

interface Core {
  memory: WebAssembly.Memory;
  _initialize: () => void;
  sq_room: (n: number) => number;
  sq_start: (at: number, n: number) => void;
  sq_call: (at: number, n: number) => number;
  sq_answer: () => number;
}

export type Answer = { ok: unknown } | { error: string };

export async function startCore(module: WebAssembly.Module, files: Files, report: (r: { fen: string; found: unknown }) => void): Promise<(cmd: string, args: unknown) => Answer> {
  const words = new TextDecoder();
  // eslint-disable-next-line prefer-const
  let core: Core;
  const system = wasi(files, () => core.memory, (t) => console.info(t));
  const names = WebAssembly.Module.imports(module).filter((i) => i.module === 'wasi_snapshot_preview1');
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: Object.fromEntries(names.map((i) => [i.name, system[i.name]])) as WebAssembly.ModuleImports,
    page: { report: (at: number, n: number) => report(JSON.parse(words.decode(new Uint8Array(core.memory.buffer, at, n).slice()))) },
  });
  core = instance.exports as unknown as Core;
  core._initialize();
  const give = (t: string): [number, number] => {
    const b = new TextEncoder().encode(t);
    const at = core.sq_room(b.length);
    new Uint8Array(core.memory.buffer, at, b.length).set(b);
    return [at, b.length];
  };
  if (!files.nodes.has('app')) files.make('app', true);
  core.sq_start(...give(`${ROOT_NAME}/app`));
  return (cmd, args) => {
    const n = core.sq_call(...give(JSON.stringify({ cmd, args: args ?? {} })));
    return JSON.parse(words.decode(new Uint8Array(core.memory.buffer, core.sq_answer(), n).slice())) as Answer;
  };
}
