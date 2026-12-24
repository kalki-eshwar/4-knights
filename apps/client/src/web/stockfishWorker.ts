// Where the website's Stockfish is: two files beside the page's own, fetched
// when it is first asked something.

import script from './stockfish/stockfish-19-lite-single.js?url&no-inline';
import engine from './stockfish/stockfish-19-lite-single.wasm?url&no-inline';
import type { Speaker } from './stockfish';

/** The script reads where its other half is from its own address. */
export const stockfishWorker = (): Speaker => new Worker(`${script}#${encodeURIComponent(new URL(engine, location.href).href)}`) as Speaker;
