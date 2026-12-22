// Makes the shape of a person away from the screen, so that the app does not
// stand still meanwhile (it takes a second or two).

import { sculpt, type PersonId } from './people';

const here = self as unknown as { onmessage: ((e: MessageEvent<{ id: PersonId; coarse: number }>) => void) | null; postMessage: (m: unknown, give: Transferable[]) => void };

here.onmessage = (e) => {
  const g = sculpt(e.data.id, e.data.coarse);
  const parts = Object.entries(g.attributes).map(([name, a]) => ({ name, size: a.itemSize, array: a.array as Float32Array }));
  const index = new Uint32Array(g.index!.array);
  here.postMessage({ parts, index }, [index.buffer, ...parts.map((p) => p.array.buffer as ArrayBuffer)]);
};
