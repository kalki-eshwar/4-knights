// The position editor's state and its FEN. Only the shape of a FEN is dealt
// with here (pieces, side to move, castling, en passant): whether the
// position is a legal one is the rules engine's to say.

import { FILES, START_FEN } from './chess';
import type { Color } from './types';

/** One square: a FEN letter (`P` white pawn, `n` black knight, ...) or empty. */
export type Cell = string;

export interface Castling {
  K: boolean;
  Q: boolean;
  k: boolean;
  q: boolean;
}

export interface EditorState {
  /** 64 squares, a8 first (reading order). */
  board: Cell[];
  turn: Color;
  castling: Castling;
  /** The file letter of a pawn that has just moved two squares, or ''. */
  ep: string;
}

export const NO_CASTLING: Castling = { K: false, Q: false, k: false, q: false };

const PIECES = 'KQRBNPkqrbnp';

/** The squares of a board in reading order: index 0 is a8, 63 is h1. */
const at = (file: number, rank: number) => (8 - rank) * 8 + file;

export function emptyState(): EditorState {
  return { board: Array<Cell>(64).fill(''), turn: 'w', castling: { ...NO_CASTLING }, ep: '' };
}

/** Reads the first four fields of a FEN (the counters may be missing). Null when it is not a FEN. */
export function parseEditorFen(text: string): EditorState | null {
  const fields = text.trim().split(/\s+/);
  const rows = (fields[0] ?? '').split('/');
  if (rows.length !== 8) return null;
  const board: Cell[] = [];
  for (const row of rows) {
    let width = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') {
        for (let i = 0; i < Number(ch); i++) board.push('');
        width += Number(ch);
      } else if (PIECES.includes(ch)) {
        board.push(ch);
        width++;
      } else {
        return null;
      }
    }
    if (width !== 8) return null;
  }
  const side = (fields[1] ?? 'w').toLowerCase();
  if (side !== 'w' && side !== 'b') return null;
  const castleText = fields[2] ?? '-';
  if (!/^(-|[KQkqA-Ha-h]+)$/.test(castleText)) return null;
  const epText = fields[3] ?? '-';
  if (!/^(-|[a-h][36])$/.test(epText)) return null;
  const state: EditorState = {
    board,
    turn: side,
    castling: { K: castleText.includes('K'), Q: castleText.includes('Q'), k: castleText.includes('k'), q: castleText.includes('q') },
    ep: epText === '-' ? '' : epText[0],
  };
  return tidy(state);
}

/** The castling rights the pieces allow: a king and a rook on their home squares. */
export function castlingPossible(board: Cell[]): Castling {
  return {
    K: board[at(4, 1)] === 'K' && board[at(7, 1)] === 'R',
    Q: board[at(4, 1)] === 'K' && board[at(0, 1)] === 'R',
    k: board[at(4, 8)] === 'k' && board[at(7, 8)] === 'r',
    q: board[at(4, 8)] === 'k' && board[at(0, 8)] === 'r',
  };
}

/**
 * The files on which a pawn could just have moved two squares, so that the
 * side to move may capture it en passant: the square it passed over and the
 * one it came from must be empty.
 */
export function epFiles(board: Cell[], turn: Color): string[] {
  const files: string[] = [];
  for (let f = 0; f < 8; f++) {
    // White to move: a black pawn on rank 5 that came from rank 7; and the
    // other way round.
    const [pawnRank, passed, from, pawn, mine] = turn === 'w' ? [5, 6, 7, 'p', 'P'] : [4, 3, 2, 'P', 'p'];
    if (board[at(f, pawnRank)] !== pawn || board[at(f, passed)] !== '' || board[at(f, from)] !== '') continue;
    // It only counts when a pawn of the side to move stands beside it.
    const beside = [f - 1, f + 1].some((g) => g >= 0 && g < 8 && board[at(g, pawnRank)] === mine);
    if (beside) files.push(FILES[f]);
  }
  return files;
}

/** Drops castling rights and an en passant file that the pieces do not allow. */
export function tidy(state: EditorState): EditorState {
  const possible = castlingPossible(state.board);
  const castling: Castling = {
    K: state.castling.K && possible.K,
    Q: state.castling.Q && possible.Q,
    k: state.castling.k && possible.k,
    q: state.castling.q && possible.q,
  };
  const ep = epFiles(state.board, state.turn).includes(state.ep) ? state.ep : '';
  return { ...state, castling, ep };
}

export function boardPart(board: Cell[]): string {
  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let row = '';
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const c = board[r * 8 + f];
      if (!c) {
        empty++;
        continue;
      }
      if (empty) row += empty;
      empty = 0;
      row += c;
    }
    rows.push(row + (empty || ''));
  }
  return rows.join('/');
}

/** The FEN of the editor, with counters that do not matter to a search. */
export function editorFen(state: EditorState): string {
  const s = tidy(state);
  const rights = (['K', 'Q', 'k', 'q'] as const).filter((k) => s.castling[k]).join('') || '-';
  const ep = s.ep ? s.ep + (s.turn === 'w' ? '6' : '3') : '-';
  return `${boardPart(s.board)} ${s.turn} ${rights} ${ep} 0 1`;
}

export const startState = (): EditorState => parseEditorFen(START_FEN) ?? emptyState();

/** The colour of a piece letter. */
export const colorOf = (cell: Cell): Color => (cell === cell.toUpperCase() ? 'w' : 'b');
