// The keys of an account and what they lock. Everything here happens on this
// device; the server only sees the results.
//
//   password --Argon2id--> stretched --HKDF--> sign-in key   (sent, instead of the password)
//                                    \-HKDF--> lock          (stays here) --AES-GCM--> master key, locked
//   recovery code ------------HKDF--> the same two, for when the password is forgotten
//   master key ---HKDF--> one key for each file, and one that makes the files' names
//
// The server has the locked copies of the master key and nothing that opens
// them, so it cannot read a file, and nobody can bring back a lost password
// without the recovery code. What is tied to a file's contents (its name and
// version) is checked on opening it: the server cannot pass one file off as
// another, or an old version as a new one.

const text = new TextEncoder();


type Bytes = Uint8Array;

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(s: string): Bytes {
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('This account’s keys could not be read.');
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
}
export const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));

const material = (secret: Bytes, uses: KeyUsage[]) => crypto.subtle.importKey('raw', secret, 'HKDF', false, uses);
const hkdf = (salt: Bytes, use: string) => ({ name: 'HKDF', hash: 'SHA-256', salt, info: text.encode(`4knights ${use} v1`) });

/** The two keys made from a stretched password or a recovery code. */
export interface Proof {
  /** What signs in, as hex. */
  auth: string;
  /** What unlocks the master key. */
  lock: CryptoKey;
}

async function proofOf(secret: Bytes, salt: Bytes, kind: 'password' | 'recovery'): Promise<Proof> {
  const base = await material(secret, ['deriveBits', 'deriveKey']);
  return {
    auth: toHex(new Uint8Array(await crypto.subtle.deriveBits(hkdf(salt, `${kind} sign-in`), base, 256))),
    lock: await crypto.subtle.deriveKey(hkdf(salt, `${kind} lock`), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}

/** Argon2id of a password with the account's salt, both and the answer as hex (`sq_keys::stretch`). */
export type Stretch = (password: string, saltHex: string) => Promise<string>;

export async function passwordProof(password: string, saltHex: string, stretch: Stretch): Promise<Proof> {
  if (!/^[0-9a-f]{32}$/.test(saltHex)) throw new Error('This account’s keys could not be read.');
  // The same letters can be typed as different characters on another keyboard.
  const stretched = await stretch(password.normalize('NFKC'), saltHex);
  return proofOf(fromHex(stretched), fromHex(saltHex), 'password');
}

// ---- The recovery code: 160 random bits, in letters that are not mistaken
// for one another (no I, L, O or U). ----

const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function newRecoveryCode(): string {
  const bytes = random(20);
  let out = '';
  for (let i = 0; i < 32; i++) {
    const bit = i * 5;
    const pair = (bytes[bit >> 3] << 8) | (bytes[(bit >> 3) + 1] ?? 0);
    out += LETTERS[(pair >> (11 - (bit & 7))) & 31];
  }
  return out.match(/.{4}/g)!.join('-');
}

/** A typed code made regular; null when it cannot be one. */
export function readRecoveryCode(typed: string): string | null {
  const t = typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return t.length === 32 && [...t].every((c) => LETTERS.includes(c)) ? t : null;
}

export async function recoveryProof(code: string): Promise<Proof> {
  const plain = readRecoveryCode(code);
  if (!plain) throw new Error('That is not a recovery code: it has 32 letters and digits.');
  return proofOf(text.encode(plain), new Uint8Array(16), 'recovery');
}

// ---- The master key ----

const MASTER = text.encode('4knights master key v1');

export async function lockMaster(master: Bytes, proof: Proof): Promise<string> {
  const iv = random(12);
  const locked = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: MASTER }, proof.lock, master);
  return toHex(iv) + toHex(new Uint8Array(locked));
}

export async function unlockMaster(locked: string, proof: Proof): Promise<Bytes> {
  const all = fromHex(locked);
  try {
    const master = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: MASTER }, proof.lock, all.slice(12));
    if (master.byteLength === 32) return new Uint8Array(master);
  } catch {
    // Not this key, or not what this key locked.
  }
  throw new Error('This account’s keys could not be opened.');
}

/** What an account sends the server when it is made or its password changes. */
export interface NewKeys {
  salt: string;
  auth: string;
  wrapped: string;
  recovery_auth: string;
  recovery_wrapped: string;
}

/** Locks a master key with a password and with a new recovery code. */
export async function makeKeys(master: Bytes, password: string, stretch: Stretch): Promise<{ keys: NewKeys; code: string }> {
  const salt = toHex(random(16));
  const code = newRecoveryCode();
  const [pass, recovery] = [await passwordProof(password, salt, stretch), await recoveryProof(code)];
  return {
    code,
    keys: { salt, auth: pass.auth, wrapped: await lockMaster(master, pass), recovery_auth: recovery.auth, recovery_wrapped: await lockMaster(master, recovery) },
  };
}

// ---- Files ----

/** What a master key is used through. The key itself cannot be read back from it. */
export const importMaster = (master: Bytes): Promise<CryptoKey> => material(master, ['deriveKey', 'deriveBits']);

const HEAD = 5;
const canSqueeze = () => typeof CompressionStream !== 'undefined';

/** `most` stops what would become larger than that: a small file can be made to unpack to any size. */
export async function through(bytes: Bytes, by: CompressionStream | DecompressionStream, most = Infinity): Promise<Bytes> {
  const reader = new Blob([bytes]).stream().pipeThrough(by as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > most) {
      await reader.cancel().catch(() => undefined);
      throw new Error('This is too large to open.');
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Lengths are rounded up, by a sixteenth at most (1 KB at least), so that a file's size says less about what is in it. */
export function paddedLength(n: number): number {
  const step = Math.max(1024, 2 ** Math.max(0, Math.floor(Math.log2(Math.max(1, n))) - 4));
  return Math.ceil(n / step) * step;
}

/** Locks a value with a key of its own; `bound` must be the same when it is opened. */
export async function sealWith(key: CryptoKey, bound: string, value: unknown): Promise<Bytes> {
  const plain = text.encode(JSON.stringify(value));
  const squeezed = canSqueeze();
  const data = squeezed ? await through(plain, new CompressionStream('gzip')) : plain;
  const padded = new Uint8Array(paddedLength(HEAD + data.length));
  padded[0] = squeezed ? 1 : 0;
  new DataView(padded.buffer).setUint32(1, data.length);
  padded.set(data, HEAD);
  const iv = random(12);
  const locked = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text.encode(bound) }, key, padded);
  const out = new Uint8Array(12 + locked.byteLength);
  out.set(iv);
  out.set(new Uint8Array(locked), 12);
  return out;
}

/** Opens what `sealWith` locked; `damaged` is said when it was not locked with this key, or was changed. */
export async function unsealWith<T>(key: CryptoKey, bound: string, sealed: Bytes, damaged: string, most?: number): Promise<T> {
  let padded: Bytes;
  try {
    padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12), additionalData: text.encode(bound) }, key, sealed.slice(12)));
  } catch {
    throw new Error(damaged);
  }
  const length = new DataView(padded.buffer).getUint32(1);
  let data = padded.slice(HEAD, HEAD + length);
  if (padded[0] === 1) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This device’s system is too old to open files from the cloud.');
    data = await through(data, new DecompressionStream('gzip'), most);
  } else if (padded[0] !== 0) throw new Error('This was stored by a newer version of 4Knights. Update the app first.');
  return JSON.parse(new TextDecoder().decode(data)) as T;
}

export class Vault {
  private constructor(
    private readonly master: CryptoKey,
    private readonly names: CryptoKey,
  ) {}

  static async open(master: CryptoKey): Promise<Vault> {
    const names = await crypto.subtle.deriveKey(hkdf(new Uint8Array(16), 'file names'), master, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
    return new Vault(master, names);
  }

  /** What a file is called on the server, which cannot tell the name from it. */
  async nameOf(name: string): Promise<string> {
    return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', this.names, text.encode(name))).slice(0, 16));
  }

  private keyOf(id: string): Promise<CryptoKey> {
    return crypto.subtle.deriveKey(hkdf(fromHex(id), 'file'), this.master, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  private static bound = (id: string, version: number): string => `4knights file v1|${id}|${version}`;

  /** Locks what will be version `version` of file `id`. */
  async seal(id: string, version: number, value: unknown): Promise<Bytes> {
    return sealWith(await this.keyOf(id), Vault.bound(id, version), value);
  }

  async unseal<T>(id: string, version: number, sealed: Bytes): Promise<T> {
    return unsealWith(await this.keyOf(id), Vault.bound(id, version), sealed, 'A file in the cloud is damaged or was changed there. It was not used.');
  }
}
