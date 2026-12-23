// The shapes of the people, each made once and kept.

import * as THREE from 'three';
import { sculpt, type PersonId } from './people';

const made = new Map<string, Promise<THREE.BufferGeometry>>();

/** The shape of a person; `coarse` over 1 makes it of fewer, larger triangles. */
export function sculpted(id: PersonId, coarse: number): Promise<THREE.BufferGeometry> {
  const key = `${id} ${coarse}`;
  let p = made.get(key);
  if (!p) {
    p = elsewhere(id, coarse).catch(() => sculpt(id, coarse));
    // One that failed is tried again the next time.
    p.catch(() => made.delete(key));
    made.set(key, p);
  }
  return p;
}

function elsewhere(id: PersonId, coarse: number): Promise<THREE.BufferGeometry> {
  return new Promise((done, fail) => {
    const w = new Worker(new URL('./sculptor.ts', import.meta.url), { type: 'module' });
    const stop = window.setTimeout(() => {
      w.terminate();
      fail(new Error('too slow'));
    }, 12_000);
    w.onerror = () => {
      window.clearTimeout(stop);
      w.terminate();
      fail(new Error('no worker'));
    };
    w.onmessage = (e: MessageEvent<{ parts: { name: string; size: number; array: Float32Array | Uint16Array }[]; index: Uint32Array }>) => {
      window.clearTimeout(stop);
      w.terminate();
      const g = new THREE.BufferGeometry();
      for (const a of e.data.parts) g.setAttribute(a.name, new THREE.BufferAttribute(a.array, a.size));
      g.setIndex(new THREE.BufferAttribute(e.data.index, 1));
      done(g);
    };
    w.postMessage({ id, coarse });
  });
}
