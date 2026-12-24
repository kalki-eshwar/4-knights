// Writing a game as PGN.

import { START_FEN, turnOf } from '../chess';
import { shapeCommands, SYMBOLS, type Notes } from '../annotations';
import { fromMoves, notesByMove, type GTree } from './gametree';
import type { GameHeader } from '../types';

function tag(name: string, value: string): string {
  // A tag must stay on one line, or readers end it there and take the rest
  // for moves (or a new game): line breaks and other control characters
  // become spaces, as the Rust writer does.
  // eslint-disable-next-line no-control-regex
  const oneLine = value.replace(/[\u0000-\u001f\u007f]/g, ' ');
  return `[${name} "${oneLine.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
}

export function buildPgn(opts: {
  header?: Partial<GameHeader>;
  startFen: string;
  moves: { san: string }[];
}): string {
  // A plain line has no fens to write; the tree only needs the moves.
  const moves = opts.moves.map((m) => ({ san: m.san, uci: '', fen: '' }));
  return buildTreePgn({ header: opts.header, startFen: opts.startFen, tree: fromMoves(moves), notes: {} });
}

/** A game with its variations, comments, symbols and drawn shapes. */
export function buildTreePgn(opts: {
  header?: Partial<GameHeader>;
  startFen: string;
  tree: GTree;
  notes: Notes;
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
  const t = opts.tree;
  const firstNumber = Number(opts.startFen.split(' ')[5]) || 1;
  const startWhite = turnOf(opts.startFen) === 'w';
  const parts: string[] = [];
  const noteOf = notesByMove(t, opts.notes);

  /** The comment text for a node: shapes first, then the words. */
  const commentOf = (id: number): string => {
    const note = noteOf.get(id);
    const commands = `${note ? shapeCommands(note.shapes) : ''}${t.nodes[id].extra?.commands ?? ''}`;
    const words = note?.comment.trim().replace(/[{}]/g, '') ?? '';
    const text = `${commands}${commands && words ? ' ' : ''}${words}`;
    return text ? ` {${text}}` : '';
  };

  // `ply` counts moves from the start; `force` writes the number even for Black.
  const line = (parent: number, only: number | undefined, ply: number, force: boolean) => {
    let from = parent;
    let first = true;
    let forceNumber = force;
    while (t.nodes[from].children.length) {
      // What was tried after the game's last move: a variation stands beside a move, so that move is given again.
      if (t.nodes[from].over && from !== 0 && !(first && only !== undefined)) {
        for (const v of t.nodes[from].children) {
          const white = ((ply - 1) % 2 === 0) === startWhite;
          const number = firstNumber + Math.floor((ply - 1 + (startWhite ? 0 : 1)) / 2);
          parts.push('(', `${number}.${white ? '' : '..'} ${t.nodes[from].move!.san}`);
          line(from, v, ply, false);
          parts.push(')');
        }
        break;
      }
      const kids = t.nodes[from].children;
      const id = first && only !== undefined ? only : kids[0];
      const white = (ply % 2 === 0) === startWhite;
      const number = firstNumber + Math.floor((ply + (startWhite ? 0 : 1)) / 2);
      const note = noteOf.get(id);
      const sym = SYMBOLS.find((x) => x.id === note?.symbol);
      const san = t.nodes[id].move!.san + (sym && sym.nag <= 6 ? sym.id : '');
      const others = (t.nodes[id].extra?.nags ?? []).filter((n) => n !== sym?.nag);
      const nag = [...(sym && sym.nag > 6 ? [sym.nag] : []), ...others].map((n) => ` $${n}`).join('');
      const label = white ? `${number}. ` : forceNumber ? `${number}... ` : '';
      const comment = commentOf(id);
      parts.push(`${label}${san}${nag}${comment}`);
      forceNumber = comment !== '';
      // The variations of this move come before the next main move.
      if (!(first && only !== undefined)) {
        for (const v of kids.slice(1)) {
          parts.push('(');
          line(from, v, ply, true);
          parts.push(')');
          forceNumber = true;
        }
      }
      from = id;
      ply++;
      first = false;
    }
  };
  // What is said about the starting position comes before the first move.
  const intro = commentOf(0).trim();
  if (intro) parts.push(intro);
  line(0, undefined, 0, !startWhite);
  parts.push(result);
  // The opening and closing brackets stick to their neighbours.
  const text = parts.join(' ').replace(/\( /g, '(').replace(/ \)/g, ')');
  // Wrapped at 80 columns, as PGN readers expect.
  const lines: string[] = [];
  let cur = '';
  for (const p of text.split(' ')) {
    if (cur && cur.length + 1 + p.length > 80) {
      lines.push(cur);
      cur = p;
    } else cur = cur ? `${cur} ${p}` : p;
  }
  if (cur) lines.push(cur);
  return `${tags.join('\n')}\n\n${lines.join('\n')}\n`;
}
