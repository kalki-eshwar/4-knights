// Sorts the triangles of a scene for the ray tracer, away from the screen, so
// that the app does not stand still meanwhile (it takes up to half a second).

import * as THREE from 'three';
import { MeshBVH, SAH, type SerializedBVH } from 'three-mesh-bvh';

const here = self as unknown as { onmessage: ((e: MessageEvent<{ position: Float32Array; index: Uint32Array | null }>) => void) | null; postMessage: (m: SerializedBVH, give: Transferable[]) => void };

here.onmessage = (e) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(e.data.position, 3));
  if (e.data.index) g.setIndex(new THREE.BufferAttribute(e.data.index, 1));
  const sorted = MeshBVH.serialize(new MeshBVH(g, { strategy: SAH }), { cloneBuffers: false });
  here.postMessage(sorted, [...sorted.roots, sorted.index!.buffer as ArrayBuffer]);
};
