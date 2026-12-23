// The part of WASI (preview 1) that the core uses, over `Files`: enough of a
// system for Rust's standard library and SQLite.

import type { FileNode, Files } from './files';

const OK = 0;
const BADF = 8;
const EXIST = 20;
const INVAL = 28;
const ISDIR = 31;
const NOENT = 44;
const NOSYS = 52;
const NOTDIR = 54;
const NOTEMPTY = 55;

const DIR = 3;
const FILE = 4;
const CHARS = 2;

/** The file descriptor of the one folder there is, `/data`. */
const ROOT = 3;
export const ROOT_NAME = '/data';

interface Open {
  path: string;
  node: FileNode;
  at: number;
  append: boolean;
}

export class Exit extends Error {}

/** What the core imports as `wasi_snapshot_preview1`. `memory` is asked each time: it moves when it grows. */
export function wasi(files: Files, memory: () => WebAssembly.Memory, log: (text: string) => void): Record<string, (...a: never[]) => number> {
  const open = new Map<number, Open>();
  const view = () => new DataView(memory().buffer);
  const bytes = (at: number, n: number) => new Uint8Array(memory().buffer, at >>> 0, n >>> 0);
  const said = new TextDecoder();
  const text = (at: number, n: number) => said.decode(bytes(at, n).slice());

  const nodeAt = (fd: number): Open | null => (fd === ROOT ? { path: '', node: files.nodes.get('')!, at: 0, append: false } : (open.get(fd) ?? null));
  /** A path as the core gives it, from the root; null when it leads out of it. */
  const pathAt = (fd: number, at: number, n: number): string | null => {
    const from = nodeAt(fd);
    if (!from) return null;
    const parts = from.path ? from.path.split('/') : [];
    for (const p of text(at, n).split('/')) {
      if (p === '' || p === '.') continue;
      if (p !== '..') parts.push(p);
      else if (parts.pop() === undefined) return null;
    }
    return parts.join('/');
  };
  const parent = (path: string) => files.nodes.get(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  const stat = (at: number, node: FileNode) => {
    const v = view();
    bytes(at, 64).fill(0);
    v.setBigUint64(at + 8, BigInt(node.id), true);
    v.setUint8(at + 16, node.dir ? DIR : FILE);
    v.setBigUint64(at + 24, 1n, true);
    v.setBigUint64(at + 32, BigInt(node.size), true);
    for (const o of [40, 48, 56]) v.setBigUint64(at + o, BigInt(node.changed) * 1_000_000n, true);
    return OK;
  };
  const pieces = (iovs: number, n: number): [number, number][] => {
    const v = view();
    return Array.from({ length: n }, (_, i) => [v.getUint32(iovs + i * 8, true), v.getUint32(iovs + i * 8 + 4, true)]);
  };
  const readAt = (f: Open, at: number, iovs: number, n: number, out: number): number => {
    let done = 0;
    for (const [to, len] of pieces(iovs, n)) {
      const some = f.node.data.subarray(Math.min(at + done, f.node.size), Math.min(at + done + len, f.node.size));
      bytes(to, some.length).set(some);
      done += some.length;
      if (some.length < len) break;
    }
    view().setUint32(out, done, true);
    return done;
  };
  const writeAt = (f: Open, at: number, iovs: number, n: number, out: number): number => {
    let done = 0;
    for (const [from, len] of pieces(iovs, n)) {
      files.write(f.node, at + done, bytes(from, len));
      done += len;
    }
    view().setUint32(out, done, true);
    return done;
  };
  const file = (fd: number, use: (f: Open) => number): number => {
    const f = open.get(fd);
    return !f ? BADF : f.node.dir ? ISDIR : use(f);
  };
  let line = '';

  const calls = {
    args_get: () => OK,
    args_sizes_get: (n: number, size: number) => (view().setUint32(n, 0, true), view().setUint32(size, 0, true), OK),
    environ_get: () => OK,
    environ_sizes_get: (n: number, size: number) => (view().setUint32(n, 0, true), view().setUint32(size, 0, true), OK),
    clock_res_get: (_: number, out: number) => (view().setBigUint64(out, 1_000_000n, true), OK),
    clock_time_get: (id: number, _: bigint, out: number) => {
      const ms = id === 0 ? Date.now() : performance.now();
      view().setBigUint64(out, BigInt(Math.round(ms * 1000)) * 1000n, true);
      return OK;
    },
    random_get: (at: number, n: number) => {
      // The browser gives 64 KB at most at a time.
      for (let i = 0; i < n; i += 65536) {
        const some = new Uint8Array(Math.min(65536, n - i));
        crypto.getRandomValues(some);
        bytes(at + i, some.length).set(some);
      }
      return OK;
    },
    sched_yield: () => OK,
    proc_exit: (code: number) => {
      throw new Exit(`The core ended (${code}).`);
    },
    // Waiting would hold up everything else in the worker: the time is over at once.
    poll_oneoff: (subs: number, events: number, n: number, out: number) => {
      const v = view();
      for (let i = 0; i < n; i++) {
        bytes(events + i * 32, 32).fill(0);
        v.setBigUint64(events + i * 32, v.getBigUint64(subs + i * 48, true), true);
        v.setUint8(events + i * 32 + 10, v.getUint8(subs + i * 48 + 8));
      }
      v.setUint32(out, n, true);
      return OK;
    },

    fd_prestat_get: (fd: number, out: number) => {
      if (fd !== ROOT) return BADF;
      view().setUint32(out, 0, true);
      view().setUint32(out + 4, ROOT_NAME.length, true);
      return OK;
    },
    fd_prestat_dir_name: (fd: number, at: number, n: number) => {
      if (fd !== ROOT) return BADF;
      bytes(at, n).set(new TextEncoder().encode(ROOT_NAME).subarray(0, n));
      return OK;
    },
    fd_fdstat_get: (fd: number, out: number) => {
      const f = nodeAt(fd);
      if (!f && fd > 2) return BADF;
      const v = view();
      bytes(out, 24).fill(0);
      v.setUint8(out, !f ? CHARS : f.node.dir ? DIR : FILE);
      v.setUint16(out + 2, f?.append ? 1 : 0, true);
      v.setBigUint64(out + 8, 0xffff_ffff_ffff_ffffn, true);
      v.setBigUint64(out + 16, 0xffff_ffff_ffff_ffffn, true);
      return OK;
    },
    fd_fdstat_set_flags: (fd: number, flags: number) => file(fd, (f) => ((f.append = (flags & 1) !== 0), OK)),
    fd_filestat_get: (fd: number, out: number) => {
      const f = nodeAt(fd);
      return f ? stat(out, f.node) : BADF;
    },
    fd_filestat_set_size: (fd: number, size: bigint) => file(fd, (f) => (files.resize(f.node, Number(size)), OK)),
    fd_filestat_set_times: () => OK,
    fd_advise: () => OK,
    fd_allocate: (fd: number, at: bigint, n: bigint) => file(fd, (f) => (Number(at + n) > f.node.size && files.resize(f.node, Number(at + n)), OK)),
    fd_datasync: () => OK,
    fd_sync: () => OK,
    fd_close: (fd: number) => (open.delete(fd) ? OK : BADF),
    fd_renumber: (from: number, to: number) => {
      const f = open.get(from);
      if (!f) return BADF;
      open.set(to, f);
      open.delete(from);
      return OK;
    },
    fd_read: (fd: number, iovs: number, n: number, out: number) => (fd === 0 ? (view().setUint32(out, 0, true), OK) : file(fd, (f) => ((f.at += readAt(f, f.at, iovs, n, out)), OK))),
    fd_pread: (fd: number, iovs: number, n: number, at: bigint, out: number) => file(fd, (f) => (readAt(f, Number(at), iovs, n, out), OK)),
    fd_write: (fd: number, iovs: number, n: number, out: number) => {
      if (fd === 1 || fd === 2) {
        let done = 0;
        for (const [from, len] of pieces(iovs, n)) {
          line += text(from, len);
          done += len;
        }
        view().setUint32(out, done, true);
        const lines = line.split('\n');
        line = lines.pop()!;
        for (const l of lines) log(l);
        return OK;
      }
      return file(fd, (f) => {
        if (f.append) f.at = f.node.size;
        f.at += writeAt(f, f.at, iovs, n, out);
        return OK;
      });
    },
    fd_pwrite: (fd: number, iovs: number, n: number, at: bigint, out: number) => file(fd, (f) => (writeAt(f, Number(at), iovs, n, out), OK)),
    fd_seek: (fd: number, by: bigint, whence: number, out: number) =>
      file(fd, (f) => {
        const to = Number(by) + (whence === 0 ? 0 : whence === 1 ? f.at : f.node.size);
        if (to < 0) return INVAL;
        f.at = to;
        view().setBigUint64(out, BigInt(to), true);
        return OK;
      }),
    fd_tell: (fd: number, out: number) => file(fd, (f) => (view().setBigUint64(out, BigInt(f.at), true), OK)),
    fd_readdir: (fd: number, at: number, n: number, cookie: bigint, out: number) => {
      const f = nodeAt(fd);
      if (!f) return BADF;
      if (!f.node.dir) return NOTDIR;
      const all = files.list(f.path);
      const room = bytes(at, n);
      let used = 0;
      for (let i = Number(cookie); i < all.length && used < n; i++) {
        const [name, node] = all[i];
        const called = new TextEncoder().encode(name);
        const entry = new Uint8Array(24 + called.length);
        const v = new DataView(entry.buffer);
        v.setBigUint64(0, BigInt(i + 1), true);
        v.setBigUint64(8, BigInt(node.id), true);
        v.setUint32(16, called.length, true);
        v.setUint8(20, node.dir ? DIR : FILE);
        entry.set(called, 24);
        const part = entry.subarray(0, n - used);
        room.set(part, used);
        used += part.length;
      }
      view().setUint32(out, used, true);
      return OK;
    },

    path_open: (dir: number, _: number, at: number, n: number, how: number, _r: bigint, _i: bigint, flags: number, out: number) => {
      const path = pathAt(dir, at, n);
      if (path === null) return NOENT;
      let node = files.nodes.get(path);
      if (node && how & 1 && how & 4) return EXIST;
      if (!node) {
        if (!(how & 1)) return NOENT;
        const above = parent(path);
        if (!above) return NOENT;
        if (!above.dir) return NOTDIR;
        node = files.make(path, false);
      }
      if (how & 2 && !node.dir) return NOTDIR;
      if (how & 8 && !node.dir) files.resize(node, 0);
      let fd = ROOT + 1;
      while (open.has(fd)) fd++;
      open.set(fd, { path, node, at: 0, append: (flags & 1) !== 0 });
      view().setUint32(out, fd, true);
      return OK;
    },
    path_create_directory: (dir: number, at: number, n: number) => {
      const path = pathAt(dir, at, n);
      if (path === null) return NOENT;
      if (files.nodes.has(path)) return EXIST;
      const above = parent(path);
      if (!above) return NOENT;
      if (!above.dir) return NOTDIR;
      files.make(path, true);
      return OK;
    },
    path_filestat_get: (dir: number, _: number, at: number, n: number, out: number) => {
      const path = pathAt(dir, at, n);
      const node = path === null ? undefined : files.nodes.get(path);
      return node ? stat(out, node) : NOENT;
    },
    path_filestat_set_times: () => OK,
    path_remove_directory: (dir: number, at: number, n: number) => {
      const path = pathAt(dir, at, n);
      const node = path ? files.nodes.get(path) : undefined;
      if (!node) return NOENT;
      if (!node.dir) return NOTDIR;
      if (files.holds(path!)) return NOTEMPTY;
      files.remove(path!);
      return OK;
    },
    path_unlink_file: (dir: number, at: number, n: number) => {
      const path = pathAt(dir, at, n);
      const node = path ? files.nodes.get(path) : undefined;
      if (!node) return NOENT;
      if (node.dir) return ISDIR;
      files.remove(path!);
      return OK;
    },
    path_rename: (dir: number, at: number, n: number, dir2: number, at2: number, n2: number) => {
      const [from, to] = [pathAt(dir, at, n), pathAt(dir2, at2, n2)];
      const node = from ? files.nodes.get(from) : undefined;
      if (!node || !to || !parent(to)) return NOENT;
      const there = files.nodes.get(to);
      if (there && there !== node) {
        if (there.dir && !node.dir) return ISDIR;
        if (!there.dir && node.dir) return NOTDIR;
        if (there.dir && files.holds(to)) return NOTEMPTY;
      }
      if (node.dir && to.startsWith(`${from}/`)) return INVAL;
      files.rename(from!, to);
      return OK;
    },
  };
  return new Proxy(calls as unknown as Record<string, (...a: never[]) => number>, {
    // What the core never uses here (links, sockets) says that it is not there.
    get: (t, name: string) => t[name] ?? (() => NOSYS),
  });
}
