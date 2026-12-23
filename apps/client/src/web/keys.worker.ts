// Stretches a password (Argon2id), which takes a second: in a worker, so that
// the page does not stand still.

interface Keys {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  sq_room: (n: number) => number;
  sq_stretch: (at: number, n: number) => number;
}

self.onmessage = async (e: MessageEvent<{ password: string; salt: string }>) => {
  const send = (m: { key: string } | { error: string }) => (self as unknown as { postMessage: (m: unknown) => void }).postMessage(m);
  try {
    const r = await fetch('/keys.wasm');
    if (!r.ok) throw new Error();
    const module = await WebAssembly.compile(await r.arrayBuffer());
    const none = Object.fromEntries(WebAssembly.Module.imports(module).map((i) => [i.name, () => 52]));
    const keys = (await WebAssembly.instantiate(module, { wasi_snapshot_preview1: none })).exports as unknown as Keys;
    keys._initialize?.();
    const salt = Uint8Array.from(e.data.salt.match(/../g)!, (x) => parseInt(x, 16));
    const password = new TextEncoder().encode(e.data.password);
    const n = salt.length + password.length;
    const at = keys.sq_room(n);
    const room = new Uint8Array(keys.memory.buffer, at, n);
    room.set(salt);
    room.set(password, salt.length);
    const key = keys.sq_stretch(at, n);
    if (!key) throw new Error('This browser has too little memory to open the account.');
    send({ key: Array.from(new Uint8Array(keys.memory.buffer, key, 32), (b) => b.toString(16).padStart(2, '0')).join('') });
  } catch (err) {
    send({ error: (err as Error).message || 'Part of the website could not be loaded. Try again.' });
  }
};
