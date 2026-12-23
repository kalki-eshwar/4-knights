// The website's files: a small file system in memory, saved in the browser
// (IndexedDB) after every command that changed something. A command's changes
// are saved together or not at all, so a page closed in the middle leaves the
// databases as they were before it.

const PAGE = 64 * 1024;

export interface FileNode {
  id: number;
  dir: boolean;
  data: Uint8Array;
  size: number;
  /** Milliseconds since 1970. */
  changed: number;
}

interface Stored {
  id: number;
  dir: boolean;
  size: number;
  changed: number;
}

export class Files {
  /** By path from the root, without a slash at either end; '' is the root. */
  readonly nodes = new Map<string, FileNode>();
  private nextId = 1;
  private pages = new Map<FileNode, Set<number>>();
  /** Paths that were added, changed or removed. */
  private touched = new Set<string>();
  /** Files whose pages can go once the removal is saved. */
  private dropped = new Set<number>();

  constructor(private readonly db: IDBDatabase | null) {
    this.nodes.set('', { id: 0, dir: true, data: new Uint8Array(0), size: 0, changed: 0 });
  }

  static async open(name: string): Promise<Files> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('files');
        r.result.createObjectStore('pages');
      };
      r.onsuccess = () => {
        // Signing out in another tab deletes it.
        r.result.onversionchange = () => r.result.close();
        resolve(r.result);
      };
      r.onerror = () => reject(new Error('This browser does not let the website store anything. Private windows often do not.'));
    });
    const files = new Files(db);
    await files.load();
    return files;
  }

  /** Reads everything as it was last saved. */
  async load(): Promise<void> {
    this.nodes.clear();
    this.pages.clear();
    this.touched.clear();
    this.dropped.clear();
    this.nodes.set('', { id: 0, dir: true, data: new Uint8Array(0), size: 0, changed: 0 });
    if (!this.db) return;
    const tx = this.db.transaction(['files', 'pages'], 'readonly');
    const done = finished(tx);
    const [names, stored] = await Promise.all([asked<IDBValidKey[]>(tx.objectStore('files').getAllKeys()), asked<Stored[]>(tx.objectStore('files').getAll())]);
    const byId = new Map<number, FileNode>();
    stored.forEach((s, i) => {
      const node: FileNode = { ...s, data: new Uint8Array(s.size) };
      this.nodes.set(names[i] as string, node);
      byId.set(s.id, node);
      this.nextId = Math.max(this.nextId, s.id + 1);
    });
    await new Promise<void>((resolve, reject) => {
      const r = tx.objectStore('pages').openCursor();
      r.onerror = () => reject(r.error);
      r.onsuccess = () => {
        const c = r.result;
        if (!c) return resolve();
        const [id, n] = c.key as [number, number];
        const node = byId.get(id);
        const part = c.value as Uint8Array;
        if (node && n * PAGE < node.size) node.data.set(part.subarray(0, node.size - n * PAGE), n * PAGE);
        c.continue();
      };
    });
    await done;
  }

  make(path: string, dir: boolean): FileNode {
    const node: FileNode = { id: this.nextId++, dir, data: new Uint8Array(0), size: 0, changed: Date.now() };
    this.nodes.set(path, node);
    this.touched.add(path);
    return node;
  }

  remove(path: string): void {
    const node = this.nodes.get(path);
    if (!node) return;
    this.nodes.delete(path);
    this.touched.add(path);
    this.dropped.add(node.id);
    this.pages.delete(node);
  }

  /** Whether anything is inside the folder at `path`. */
  holds(path: string): boolean {
    const inside = path ? `${path}/` : '';
    for (const p of this.nodes.keys()) if (p && p.startsWith(inside) && p !== path) return true;
    return false;
  }

  /** What is directly in the folder at `path`. */
  list(path: string): [string, FileNode][] {
    const inside = path ? `${path}/` : '';
    const out: [string, FileNode][] = [];
    for (const [p, node] of this.nodes) if (p && p.startsWith(inside) && !p.includes('/', inside.length)) out.push([p.slice(inside.length), node]);
    return out;
  }

  rename(from: string, to: string): void {
    if (from === to) return;
    if (this.nodes.has(to)) this.remove(to);
    for (const [p, node] of [...this.nodes]) {
      if (p !== from && !p.startsWith(`${from}/`)) continue;
      const next = to + p.slice(from.length);
      this.nodes.delete(p);
      this.nodes.set(next, node);
      this.touched.add(p).add(next);
    }
  }

  resize(node: FileNode, size: number): void {
    if (size > node.data.length) {
      const room = new Uint8Array(Math.max(size, Math.min(node.data.length * 2, node.data.length + 32 * 1024 * 1024)));
      room.set(node.data.subarray(0, node.size));
      node.data = room;
    } else if (size < node.size) {
      node.data.fill(0, size, node.size);
      if (size % PAGE) this.dirty(node, size, 1);
    }
    node.size = size;
    this.changed(node);
  }

  write(node: FileNode, at: number, bytes: Uint8Array): void {
    if (!bytes.length) return;
    const end = at + bytes.length;
    if (end > node.size) {
      const before = node.size;
      this.resize(node, end);
      // A gap reads as zeros, which are saved too.
      if (at > before) this.dirty(node, before, at - before);
    }
    node.data.set(bytes, at);
    this.dirty(node, at, bytes.length);
    this.changed(node);
  }

  private dirty(node: FileNode, at: number, length: number) {
    let set = this.pages.get(node);
    if (!set) this.pages.set(node, (set = new Set()));
    for (let n = Math.floor(at / PAGE); n * PAGE < at + length; n++) set.add(n);
  }

  private resized = new Set<FileNode>();
  private changed(node: FileNode) {
    node.changed = Date.now();
    this.resized.add(node);
  }

  /** Saves what changed since the last time. */
  async save(): Promise<void> {
    if (!this.touched.size && !this.pages.size && !this.resized.size && !this.dropped.size) return;
    if (!this.db) {
      this.settled();
      return;
    }
    const tx = this.db.transaction(['files', 'pages'], 'readwrite');
    const done = finished(tx);
    const [files, pages] = [tx.objectStore('files'), tx.objectStore('pages')];
    for (const id of this.dropped) pages.delete(IDBKeyRange.bound([id], [id, Infinity]));
    const about = (node: FileNode): Stored => ({ id: node.id, dir: node.dir, size: node.size, changed: node.changed });
    const paths = new Set(this.touched);
    if (this.resized.size) for (const [p, node] of this.nodes) if (this.resized.has(node)) paths.add(p);
    const living = new Set(this.nodes.values());
    for (const p of paths) {
      const node = this.nodes.get(p);
      if (node) files.put(about(node), p);
      else files.delete(p);
    }
    for (const [node, set] of this.pages) {
      if (!living.has(node)) continue;
      for (const n of set) {
        if (n * PAGE < node.size) pages.put(node.data.slice(n * PAGE, Math.min(node.size, (n + 1) * PAGE)), [node.id, n]);
      }
    }
    try {
      await done;
    } catch {
      // Nothing of it was saved, and it is tried again with the next command.
      throw new Error('This browser has no room left for the website’s databases. Delete some, or use the app.');
    }
    this.settled();
  }

  private settled() {
    this.touched.clear();
    this.pages.clear();
    this.resized.clear();
    this.dropped.clear();
  }

  close() {
    this.db?.close();
  }
}

const asked = <T>(r: IDBRequest): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });

const finished = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
