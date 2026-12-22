// The endgames to train, and how far the user has got with them. The result of
// each position was checked against the tablebases (the breakthrough, which
// has eight pieces, with an engine).

import { storageGet, storageSet } from '../chess';
import type { Color } from '../types';

export interface Drill {
  id: string;
  name: string;
  group: string;
  /** The user plays the side to move. */
  fen: string;
  goal: 'win' | 'draw';
  hint: string;
}

export const DRILLS: Drill[] = [
  { id: 'kqk', name: 'King and queen against king', group: 'Mates', fen: '8/8/8/4k3/8/8/8/3QK3 w - - 0 1', goal: 'win', hint: 'Keep the queen a knight’s move from the king until it stands on the edge, then bring your own king. Beware of stalemate.' },
  { id: 'krk', name: 'King and rook against king', group: 'Mates', fen: '8/8/8/4k3/8/8/8/R3K3 w - - 0 1', goal: 'win', hint: 'Cut the king off with the rook, and take rank after rank with your king opposite his.' },
  { id: 'k2r', name: 'Two rooks against king', group: 'Mates', fen: '8/8/8/4k3/8/8/8/R3K2R w - - 0 1', goal: 'win', hint: 'The rooks take turns: one holds a rank, the other checks on the next. When the king comes near, swing to the far side.' },
  { id: 'k2b', name: 'Two bishops against king', group: 'Mates', fen: '8/8/8/4k3/8/8/8/2B1KB2 w - - 0 1', goal: 'win', hint: 'Bishops side by side make a wall. Shrink the space, with your king helping, and mate in a corner.' },
  { id: 'kbnk', name: 'Bishop and knight against king', group: 'Mates', fen: '8/8/8/4k3/8/8/8/3BKN2 w - - 0 1', goal: 'win', hint: 'Mate is only possible in a corner of the bishop’s colour. Drive him to the other corner first, then along the edge with the knight’s W.' },
  { id: 'qvr', name: 'Queen against rook', group: 'Mates', fen: '8/8/8/3k4/3r4/8/8/3QK3 w - - 0 1', goal: 'win', hint: 'Win the rook with a double check on king and rook, or force the king to the edge first.' },
  { id: 'opp', name: 'Key squares', group: 'Pawn endings', fen: '8/8/4k3/8/8/4K3/4P3/8 w - - 0 1', goal: 'win', hint: 'Do not hurry the pawn: the king goes first. Take the opposition two squares in front of the pawn.' },
  { id: 'kpk-draw', name: 'Hold with the opposition', group: 'Pawn endings', fen: '8/4k3/8/8/4K3/4P3/8/8 b - - 0 1', goal: 'draw', hint: 'Take the opposition: step so that the kings face each other with one square between them.' },
  { id: 'square', name: 'The square of the pawn', group: 'Pawn endings', fen: '8/8/8/5k2/P7/8/8/K7 b - - 0 1', goal: 'draw', hint: 'Draw a square from the pawn to its last rank. If your king can step into it, he catches the pawn.' },
  { id: 'square-win', name: 'Outrun the king', group: 'Pawn endings', fen: '8/8/8/5k2/P7/8/8/K7 w - - 0 1', goal: 'win', hint: 'The same position, but it is your move. Push, and the king is one step too late.' },
  { id: 'reti', name: 'Réti’s idea', group: 'Pawn endings', fen: '7K/8/k1P5/7p/8/8/8/8 w - - 0 1', goal: 'draw', hint: 'A king on the diagonal does two things at once: he goes after one pawn and towards the other.' },
  { id: 'outside', name: 'Outside passed pawn', group: 'Pawn endings', fen: '8/8/3k4/1p1p4/1P1K3P/8/8/8 w - - 0 1', goal: 'win', hint: 'Send the far pawn to pull the king away, and eat the others.' },
  { id: 'break', name: 'The breakthrough', group: 'Pawn endings', fen: '8/ppp5/8/PPP5/6k1/8/8/6K1 w - - 0 1', goal: 'win', hint: 'Three against three, and one of them gets through. Offer the middle one first.' },
  { id: 'triang', name: 'Triangulation', group: 'Pawn endings', fen: '8/2k5/2P5/3K4/p7/P7/8/8 w - - 0 1', goal: 'win', hint: 'Black would like not to move. Take three moves for what he must do in two.' },
  { id: 'rookpawn', name: 'The wrong corner', group: 'Pawn endings', fen: '8/8/8/8/k7/8/P7/1K6 b - - 0 1', goal: 'draw', hint: 'Against a rook’s pawn the corner is enough: go to a8, or lock the other king in front of his pawn.' },
  { id: 'lucena', name: 'Build a bridge (Lucena)', group: 'Rook endings', fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1', goal: 'win', hint: 'Give a check to drive the king off, then put your rook on the fourth rank to block the checks to come.' },
  { id: 'philidor', name: 'Hold the third rank (Philidor)', group: 'Rook endings', fen: '4k3/8/8/3KP3/R7/7r/8/8 b - - 0 1', goal: 'draw', hint: 'Keep your rook on the sixth rank so that the king cannot come forward. Once the pawn steps there, go behind and give checks.' },
  { id: 'vancura', name: 'Vancura’s defence', group: 'Rook endings', fen: 'R7/6k1/P7/8/8/5r2/8/6K1 b - - 0 1', goal: 'draw', hint: 'Attack the pawn from the side, so the rook in front of it can never leave.' },
  { id: 'short', name: 'The short side', group: 'Rook endings', fen: '4k3/R7/8/4PK2/8/8/8/4r3 b - - 0 1', goal: 'draw', hint: 'The king goes to the short side of the pawn, the rook checks from the long one.' },
  { id: 'cutoff', name: 'The king cut off', group: 'Rook endings', fen: '3r4/8/8/1k6/4P3/4K3/8/2R5 w - - 0 1', goal: 'win', hint: 'Black’s king cannot cross the c-file. Bring your king up beside the pawn, and use the rook only when the checks begin.' },
  { id: 'rvp', name: 'Rook against pawn', group: 'Rook endings', fen: '8/8/8/8/2k5/2p5/8/4K2R w - - 0 1', goal: 'win', hint: 'Your king and rook must stop the pawn together. Where does the rook do most?' },
  { id: 'rpp', name: 'Two pawns against a rook', group: 'Rook endings', fen: '8/1PP5/8/8/8/k7/6r1/3K4 w - - 0 1', goal: 'win', hint: 'Side by side on the seventh, the pawns are worth more than the rook.' },
  { id: 'qvp', name: 'Queen against a pawn on the seventh', group: 'Queen endings', fen: '3Q4/8/8/8/8/1K6/4pk2/8 w - - 0 1', goal: 'win', hint: 'Check until the king must stand in front of his pawn, then bring your king one step nearer. And again.' },
  { id: 'qvcp', name: 'The bishop’s pawn holds', group: 'Queen endings', fen: '8/8/8/4K3/1Q6/8/1kp5/8 b - - 0 1', goal: 'draw', hint: 'Do not block your own pawn. In the corner, taking it would be stalemate.' },
  { id: 'qvap', name: 'The rook’s pawn holds', group: 'Queen endings', fen: '8/8/8/8/5K2/1Q6/p7/1k6 b - - 0 1', goal: 'draw', hint: 'The white king is too far away. Go to the corner: if the queen comes nearer, it is stalemate.' },
  { id: 'wrongb', name: 'The wrong bishop', group: 'Bishops and knights', fen: '7k/8/6KP/8/8/8/4B3/8 b - - 0 1', goal: 'draw', hint: 'The bishop does not control the corner where the pawn promotes. Stay there.' },
  { id: 'rightb', name: 'The right bishop', group: 'Bishops and knights', fen: '7k/8/6KP/8/8/8/3B4/8 w - - 0 1', goal: 'win', hint: 'This bishop does control the corner. Mind the stalemate.' },
  { id: 'opb', name: 'Opposite-coloured bishops', group: 'Bishops and knights', fen: '8/4b3/4k3/8/3PP3/3K4/8/3B4 b - - 0 1', goal: 'draw', hint: 'Two pawns down can be a draw: make a wall on the colour that his bishop cannot reach.' },
  { id: 'knightp', name: 'Knight and pawn', group: 'Bishops and knights', fen: '8/8/1k6/8/P7/1N6/8/2K5 w - - 0 1', goal: 'win', hint: 'Guard the pawn with the knight from behind: if the king takes the knight, the pawn runs.' },
  { id: 'nvp', name: 'Knight against a rook’s pawn', group: 'Bishops and knights', fen: '8/8/8/8/8/p1k5/8/1K1N4 b - - 0 1', goal: 'draw', hint: 'The knight stops the pawn from its corner by itself.' },
  { id: 'rvb', name: 'Rook against bishop', group: 'Bishops and knights', fen: '7k/8/5K2/8/8/8/6b1/R7 b - - 0 1', goal: 'draw', hint: 'Run to the corner that the bishop does not control. There the rook has no mate.' },
  { id: 'rvn', name: 'Rook against knight', group: 'Bishops and knights', fen: '3k4/3n4/3K4/8/8/8/8/7R b - - 0 1', goal: 'draw', hint: 'Keep the knight close to the king, and the king away from the corner.' },
];

export const GROUPS: string[] = [...new Set(DRILLS.map((d) => d.group))];

/** A draw is held once the engine has not won for this many of the user's moves. */
export const HOLD_MOVES = 25;

export type Outcome = 'done' | 'failed';

/** How a drill ended, or null while it goes on. */
export function outcomeOf(d: Pick<Drill, 'goal'>, player: Color, ending: { winner: Color | null } | null, ownMoves: number): Outcome | null {
  if (ending) return ending.winner === player || (d.goal === 'draw' && ending.winner === null) ? 'done' : 'failed';
  return d.goal === 'draw' && ownMoves >= HOLD_MOVES ? 'done' : null;
}

const KEY = 'sq.endgames';
/** The drills done without help. */
export function doneDrills(): Set<string> {
  const raw = storageGet<unknown>(KEY, []);
  return new Set(Array.isArray(raw) ? raw.filter((x): x is string => DRILLS.some((d) => d.id === x)) : []);
}
export function markDone(id: string): Set<string> {
  const next = doneDrills().add(id);
  storageSet(KEY, [...next]);
  return next;
}

/** The next drill after `id` that is not done; the one after it when all are. */
export function nextDrill(id: string, done: Set<string>): Drill {
  const at = DRILLS.findIndex((d) => d.id === id);
  const after = [...DRILLS.slice(at + 1), ...DRILLS.slice(0, at)];
  return after.find((d) => !done.has(d.id)) ?? after[0];
}
