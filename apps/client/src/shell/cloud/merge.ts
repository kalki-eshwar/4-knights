// Bringing together what two devices did to the same data since they last
// agreed (`base`). A change made on one side only is taken over; where both
// changed the same thing, as much of both as possible is kept.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Dict = { [k: string]: Json };

const isDict = (x: unknown): x is Dict => typeof x === 'object' && x !== null && !Array.isArray(x);

export function same(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isDict(a) && isDict(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
  }
  return false;
}

/** What an entry of a list is known by; null when it has nothing of the kind. */
function nameIn(x: Json): string | null {
  if (typeof x !== 'object') return JSON.stringify(x);
  if (!isDict(x)) return null;
  for (const k of ['id', 'name', 'fen']) if (typeof x[k] === 'string') return `${k}:${x[k] as string}`;
  return null;
}

/** A list as entries by name; null when some have none, or share one. */
function named(list: Json[]): Map<string, Json> | null {
  const out = new Map<string, Json>();
  for (const x of list) {
    const n = nameIn(x);
    if (n === null || out.has(n)) return null;
    out.set(n, x);
  }
  return out;
}

function mergeLists(base: Json[] | null, mine: Json[], theirs: Json[]): Json[] {
  const [b, m, t] = [named(base ?? []), named(mine), named(theirs)];
  // A list whose order or repeats matter: one side's, whole.
  if (!b || !m || !t) return mine;
  const out: Json[] = [];
  const put = (n: string) => {
    const v = merge(b.get(n), m.get(n), t.get(n));
    if (v !== undefined) out.push(v);
  };
  for (const n of m.keys()) put(n);
  for (const n of t.keys()) if (!m.has(n)) put(n);
  return out;
}

/** `undefined` is something that is not there: never was, or was deleted. */
export function merge(base: Json | undefined, mine: Json | undefined, theirs: Json | undefined): Json | undefined {
  if (same(mine, theirs) || same(theirs, base)) return mine;
  if (same(mine, base)) return theirs;
  // Both changed it. Something changed on one side and deleted on the other stays.
  if (mine === undefined) return theirs;
  if (theirs === undefined) return mine;
  if (isDict(mine) && isDict(theirs)) {
    const b = isDict(base) ? base : {};
    const out: Dict = {};
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const own = (d: Dict) => (Object.prototype.hasOwnProperty.call(d, k) ? d[k] : undefined);
      const v = merge(own(b), own(mine), own(theirs));
      if (v !== undefined) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) return mergeLists(Array.isArray(base) ? base : null, mine, theirs);
  // Counts have gone up and dates are later on the side that did more.
  if (typeof mine === 'number' && typeof theirs === 'number') return Math.max(mine, theirs);
  return mine;
}

/** The same for stored texts by key: JSON where it is, else as plain text. */
export function mergeTexts(base: Record<string, string>, mine: Record<string, string>, theirs: Record<string, string>): Record<string, string> {
  const parse = (r: Record<string, string>, k: string): Json | undefined => {
    if (!Object.prototype.hasOwnProperty.call(r, k)) return undefined;
    try {
      return JSON.parse(r[k]) as Json;
    } catch {
      return r[k];
    }
  };
  const out: Record<string, string> = {};
  for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const v = merge(parse(base, k), parse(mine, k), parse(theirs, k));
    // Their spelling of the same value first, or two devices would go on correcting each other.
    if (v !== undefined) out[k] = same(v, parse(theirs, k)) ? theirs[k] : same(v, parse(mine, k)) ? mine[k] : JSON.stringify(v);
  }
  return out;
}

/** Whether two sets of stored texts mean the same, however they are spelled. */
export function sameData(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  const equal = (x: string, y: string) => {
    if (x === y) return true;
    try {
      return same(JSON.parse(x) as Json, JSON.parse(y) as Json);
    } catch {
      return false;
    }
  };
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && equal(a[k], b[k]));
}
