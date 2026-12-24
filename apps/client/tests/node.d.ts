// The little of Node's test API the unit tests use (@types/node is not a
// dependency of the app).

declare module 'node:zlib' {
  export function gzipSync(data: Uint8Array | string): Uint8Array;
}

declare module 'node:test' {
  type Fn = () => void | Promise<void>;
  export function describe(name: string, fn: Fn): void;
  export function test(name: string, fn: Fn): void;
  export function beforeEach(fn: Fn): void;
}

declare module 'node:assert/strict' {
  interface Assert {
    (value: unknown, message?: string): asserts value;
    equal(actual: unknown, expected: unknown, message?: string): void;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    notDeepEqual(actual: unknown, expected: unknown, message?: string): void;
    match(text: string, expected: RegExp, message?: string): void;
    ok(value: unknown, message?: string): asserts value;
    throws(fn: () => unknown, expected: RegExp): void;
    rejects(promise: Promise<unknown> | (() => Promise<unknown>), expected?: RegExp): Promise<void>;
  }
  const assert: Assert;
  export default assert;
}

declare module 'node:crypto' {
  export const webcrypto: Crypto;
  export function createHash(kind: 'sha256'): { update(data: Uint8Array): { digest(form: 'hex'): string } };
}

declare module 'node:fs' {
  export function readdirSync(dir: string): string[];
  export function readFileSync(file: string, encoding: 'utf8'): string;
  export function readFileSync(file: string): Uint8Array;
}

declare module 'node:path' {
  export function join(...parts: string[]): string;
}

declare const process: { cwd(): string };
