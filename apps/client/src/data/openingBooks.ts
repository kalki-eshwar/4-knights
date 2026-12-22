// The books about single openings, made with scripts/books/make-openings.py.
// Each is only read when it is opened.

import { isBook, registerBuiltinBook, type Book, type Guide } from '../books';
import type { Color } from '../types';
import index from './openings/index.json';

export interface OpeningBook {
  id: string;
  name: string;
  /** The side it is for. */
  side: Color;
  group: string;
  eco: string;
  about: string;
  /** The moves that lead to it, in SAN. */
  root: string;
  positions: number;
  chapters: number;
}

export const OPENING_BOOKS = index as OpeningBook[];

const files = import.meta.glob<{ default: unknown }>(['./openings/*.json', '!./openings/index.json']);

export async function loadOpening(id: string): Promise<Book & { guide: Guide }> {
  const book = (await files[`./openings/${id}.json`]()).default;
  if (!isBook(book) || !book.guide) throw new Error('This book could not be read.');
  return book as Book & { guide: Guide };
}

for (const o of OPENING_BOOKS) registerBuiltinBook(o.name, () => loadOpening(o.id), true);
