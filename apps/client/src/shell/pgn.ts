// Writing a game as PGN.

import { START_FEN, turnOf } from '../chess';
import { SYMBOLS, type Note } from '../annotations';
import type { GameHeader } from '../types';

function tag(name: string, value: string): string {
  return `[${name} "${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
}

export function buildPgn(opts: {
  header?: Partial<GameHeader>;
  startFen: string;
  moves: { san: string }[];
  notes?: Record<number, Note>;
}): string {
  const h = opts.header ?? {};
  const result = h.result && h.result !== '*' ? h.result : '*';
  const tags = [
    tag('Event', h.event || '?'),
    tag('Site', h.site || '?'),
    tag('Date', h.date || '????.??.??'),
    tag('Round', h.round || '?'),
    tag('White', h.white || '?'),
    tag('Black', h.black || '?'),
    tag('Result', result),
  ];
  if (h.white_elo) tags.push(tag('WhiteElo', String(h.white_elo)));
  if (h.black_elo) tags.push(tag('BlackElo', String(h.black_elo)));
  if (h.eco) tags.push(tag('ECO', h.eco));
  if (opts.startFen !== START_FEN) {
    tags.push(tag('SetUp', '1'), tag('FEN', opts.startFen));
  }
  let number = Number(opts.startFen.split(' ')[5]) || 1;
  let white = turnOf(opts.startFen) === 'w';
  const parts: string[] = [];
  opts.moves.forEach((m, i) => {
    const note = opts.notes?.[i];
    const sym = SYMBOLS.find((x) => x.id === note?.symbol);
    // The common marks are written after the move; the rest as numeric glyphs.
    const san = m.san + (sym && sym.nag <= 6 ? sym.id : '');
    const tail = (sym && sym.nag > 6 ? [` $${sym.nag}`] : []).join('') + (note?.comment.trim() ? ` {${note.comment.trim().replace(/[{}]/g, '')}}` : '');
    if (white) parts.push(`${number}. ${san}${tail}`);
    else {
      parts.push(i === 0 ? `${number}... ${san}${tail}` : `${san}${tail}`);
      number++;
    }
    white = !white;
  });
  parts.push(result);
  // Wrapped at 80 columns, as PGN readers expect.
  const lines: string[] = [];
  let line = '';
  for (const p of parts) {
    if (line && line.length + 1 + p.length > 80) {
      lines.push(line);
      line = p;
    } else line = line ? `${line} ${p}` : p;
  }
  if (line) lines.push(line);
  return `${tags.join('\n')}\n\n${lines.join('\n')}\n`;
}
