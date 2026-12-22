// The opening books that come with 4Knights. Built from the Masters Chess
// Database with scripts/make-book.mjs; the data is only read when a screen
// shows books, so it costs nothing at start-up.

import { registerBuiltinBook } from '../books';

export const MASTERS_BOOK = 'Masters (2300+)';

registerBuiltinBook(MASTERS_BOOK, () => import('./masters-book.json').then((m) => ({ ...(m.default as object), name: MASTERS_BOOK })));

import './openingBooks';
