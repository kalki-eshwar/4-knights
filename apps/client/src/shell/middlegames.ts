// Middlegame training: positions that come up again and again, what each
// side is after, and how a try at one is judged. The positions are taken from
// the games of the open database where the structure arises; without one, or
// when it has none, from the opening line given here.

import type { Color } from '../types';
import { STRUCTURES, withPreset, NOTHING, type PatternSpec } from './pattern';
import { winPercent } from './review';

export interface Theme {
  id: string;
  name: string;
  about: string;
  /** What each side is trying to do. */
  white: string[];
  black: string[];
  /** Finds it in a database. */
  spec: PatternSpec;
  /** An opening line that leads to it. */
  line: string;
}

/** Queens on the board, so that it is a middlegame. */
const Q: Record<string, [number, number]> = { Q: [1, 9], q: [1, 9] };
const structure = (name: string): PatternSpec => ({ ...withPreset(STRUCTURES.find((s) => s.name === name)!), material: Q });

export const THEMES: Theme[] = [
  {
    id: 'iqp',
    name: 'Isolated queen’s pawn',
    about: 'One side has a d-pawn with no neighbours: strong while the pieces are on, weak once they are gone.',
    white: ['With the pawn: use e5 and the open lines, and aim at the king before pieces are exchanged.', 'With the pawn: look for the push d4–d5 that opens everything.', 'Against it: put a knight in front of the pawn, trade minor pieces, then attack it.'],
    black: ['Against it: block the pawn on d5, exchange pieces, and win it in the ending.', 'With the pawn: active pieces first. A passive isolated pawn is only a weakness.'],
    // On d4, or Black's on d5: further back it is only a backward pawn.
    spec: { ...structure('Isolated queen’s pawn'), squares: { d4: 'P', c4: '.', e4: '.' }, either_color: true },
    line: '1. d4 d5 2. c4 e6 3. Nc3 c5 4. cxd5 exd5 5. Nf3 Nc6 6. g3 Nf6 7. Bg2 Be7 8. O-O O-O 9. Bg5 cxd4 10. Nxd4 h6 11. Be3 Re8',
  },
  {
    id: 'hanging',
    name: 'Hanging pawns',
    about: 'Two pawns side by side on the c- and d-files, with nothing to support them.',
    white: ['Attack them from the front with rooks on the c- and d-files, so that one has to step forward.', 'Once one has advanced, the square beside it belongs to a knight.'],
    black: ['Keep them level: together they guard the centre.', 'Choose the moment for ...d5–d4, when it opens lines for your pieces.'],
    spec: structure('Hanging pawns'),
    line: '1. d4 d5 2. c4 e6 3. Nc3 Be7 4. Nf3 Nf6 5. Bg5 h6 6. Bh4 O-O 7. e3 b6 8. cxd5 Nxd5 9. Bxe7 Qxe7 10. Nxd5 exd5 11. Rc1 Be6 12. Qa4 c5 13. Qa3 Rc8 14. Bb5 a6 15. dxc5 bxc5',
  },
  {
    id: 'carlsbad',
    name: 'Carlsbad: the minority attack',
    about: 'White has a half-open c-file, Black a half-open e-file. Each side plays where its file is.',
    white: ['Push the b-pawn to b5 and take on c6: the pawn left there is weak for the rest of the game.', 'Or play e3–e4 with f3 behind it, and attack in the centre.'],
    black: ['Put a knight on e4 or d6 and turn to the king’s side.', 'Meet b4–b5 with a knight on c4, or with ...c6–c5 at the right moment.'],
    spec: structure('Carlsbad'),
    line: '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. cxd5 exd5 5. Bg5 Be7 6. e3 c6 7. Bd3 O-O 8. Qc2 Nbd7 9. Nf3 Re8 10. O-O Nf8',
  },
  {
    id: 'maroczy',
    name: 'Maroczy Bind',
    about: 'White’s pawns on c4 and e4 take the square d5 away from Black.',
    white: ['Keep pieces on: with little room, Black would like to exchange them.', 'Stop ...b5 and ...d5, and settle a knight on d5 when it cannot be traded.'],
    black: ['Exchange a pair of minor pieces to get room.', 'Work towards ...b7–b5 or ...f7–f5, the two moves that break the bind.'],
    spec: structure('Maroczy Bind'),
    line: '1. e4 c5 2. Nf3 Nc6 3. d4 cxd4 4. Nxd4 g6 5. c4 Bg7 6. Be3 Nf6 7. Nc3 O-O 8. Be2 d6 9. O-O Bd7',
  },
  {
    id: 'hedgehog',
    name: 'Hedgehog',
    about: 'Black waits behind a row of pawns on the sixth rank, ready to strike in the centre.',
    white: ['You have more room: improve every piece before you open the game.', 'Watch ...b5 and ...d5 on every move.'],
    black: ['Be patient. Rooks on c8 and e8, queen on c7 or b8, and wait.', 'Strike with ...d6–d5 or ...b6–b5 when White’s pieces are not ready for it.'],
    spec: structure('Hedgehog'),
    line: '1. c4 c5 2. Nf3 Nf6 3. Nc3 e6 4. g3 b6 5. Bg2 Bb7 6. O-O Be7 7. d4 cxd4 8. Qxd4 d6 9. e4 a6 10. Qe3 O-O',
  },
  {
    id: 'french',
    name: 'French pawn chain',
    about: 'White’s chain on d4 and e5 points at the king’s side; Black attacks its base.',
    white: ['Play on the king’s side: f4–f5, or pieces towards h7.', 'Hold d4. If it falls, the pawn on e5 falls too.'],
    black: ['Hit the chain at its base with ...c5, and later at its head with ...f6.', 'Find work for the bishop on c8: ...b6 and ...Ba6 trades it.'],
    spec: structure('French chain'),
    line: '1. e4 e6 2. d4 d5 3. Nc3 Nf6 4. e5 Nfd7 5. f4 c5 6. Nf3 Nc6 7. Be3 a6 8. Qd2 b5',
  },
  {
    id: 'kid',
    name: 'King’s Indian: opposite wings',
    about: 'The centre is closed, so it is a race: White on the queen’s side, Black at the king.',
    white: ['Break with c4–c5 and bring the rook to the c-file.', 'A knight that reaches e6 or c7 usually decides.'],
    black: ['Push the king’s side pawns: ...f5–f4, then ...g5–g4.', 'Keep the bishop on c8. It is needed for the attack.'],
    spec: structure('King’s Indian chain'),
    line: '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 5. Nf3 O-O 6. Be2 e5 7. O-O Nc6 8. d5 Ne7 9. Ne1 Nd7 10. Be3 f5 11. f3 f4 12. Bf2 g5',
  },
  {
    id: 'benoni',
    name: 'Modern Benoni',
    about: 'White has the centre, Black three pawns against two on the queen’s side.',
    white: ['Prepare e4–e5: it opens the centre where you are stronger.', 'Put a knight on c4 to press on d6, and stop ...b5 with a4.'],
    black: ['Advance on the queen’s side with ...a6 and ...b5.', 'The bishop on g7 and the open e-file make up for the space.'],
    spec: structure('Modern Benoni'),
    line: '1. d4 Nf6 2. c4 c5 3. d5 e6 4. Nc3 exd5 5. cxd5 d6 6. e4 g6 7. Nf3 Bg7 8. Be2 O-O 9. O-O Re8 10. Nd2 Nbd7',
  },
  {
    id: 'stonewall',
    name: 'Stonewall',
    about: 'A wall of pawns holds one strong square and gives up another.',
    white: ['Against it: exchange the dark-squared bishops and put a knight on e5.', 'With it: a knight on e5 and a rook lift make a quick attack.'],
    black: ['With it: a knight on e4, then the king’s side.', 'Bring the bad bishop out by d7 and e8 to h5.'],
    spec: structure('Stonewall'),
    line: '1. d4 f5 2. g3 Nf6 3. Bg2 e6 4. Nf3 d5 5. O-O Bd6 6. c4 c6 7. b3 Qe7 8. Ne5 O-O',
  },
  {
    id: 'castling',
    name: 'Kings on opposite sides',
    about: 'Both sides attack a king, and speed is worth more than pawns.',
    white: ['Open a file against the king: a pawn is a fair price for it.', 'Do not push the pawns in front of your own king.'],
    black: ['Count the moves on both sides. If you are slower, trade the attackers.', 'An exchange sacrifice in front of the king is often right.'],
    spec: { ...NOTHING, features: ['opposite_castling'], material: Q, lasting: 8 },
    line: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 g6 6. Be3 Bg7 7. f3 O-O 8. Qd2 Nc6 9. Bc4 Bd7 10. O-O-O Rc8 11. Bb3 Ne5',
  },
  {
    id: 'bishops',
    name: 'The bishop pair',
    about: 'Two bishops against bishop and knight, or two knights.',
    white: ['With the bishops: open the game, little by little, and take squares from the knights with pawns.', 'Against them: keep it closed and find a square no pawn can attack.'],
    black: ['The same holds the other way round: open lines favour whoever has the bishops.', 'A bishop can be traded at the right moment. The threat to do so is part of the advantage.'],
    spec: { ...NOTHING, features: ['bishop_pair'], material: Q, lasting: 10 },
    line: '1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 4. Qc2 O-O 5. a3 Bxc3+ 6. Qxc3 b6 7. Bg5 Bb7 8. e3 d6 9. Ne2 Nbd7',
  },
  {
    id: 'doubled',
    name: 'Doubled pawns',
    about: 'They are weak at the front and strong in what they guard.',
    white: ['With them: keep the bishops and look for play on the open file beside them.', 'Do not advance them without a reason: that leaves the front one alone.'],
    black: ['Against them: stop them with a pawn on c5, then attack them with knights.', 'Close the position. The weakness will still be there later.'],
    spec: { ...NOTHING, features: ['doubled_pawns'], material: Q, lasting: 10 },
    line: '1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 4. e3 c5 5. Bd3 Nc6 6. Nf3 Bxc3+ 7. bxc3 d6 8. e4 e5 9. d5 Ne7',
  },
];

/**
 * Where to start in a game whose structure arises at `at` and stays for
 * `lasting` half-moves: past the opening, nothing just taken or about to be,
 * and nobody in check. Null when there is no such place with enough of the
 * game to come.
 */
export function quietPly(sans: string[], at: number, lasting: number): number | null {
  for (let ply = Math.max(at, 20); ply <= Math.min(at + lasting, 60) && ply + 12 <= sans.length; ply++) {
    if (!/[x+#]/.test(sans[ply - 1]) && !/x/.test(sans[ply])) return ply;
  }
  return null;
}

/** How many of the user's own moves a try has. */
export const TRY_MOVES = 8;

export type Verdict = 'better' | 'kept' | 'slipped' | 'lost';
export const VERDICTS: Record<Verdict, string> = {
  better: 'You came out better than you went in.',
  kept: 'You held your own.',
  slipped: 'A little slipped away.',
  lost: 'The position got away from you.',
};

/** What a try was worth, from the scores before and after it (centipawns from White's side). */
export function verdictOf(before: number, after: number, side: Color): Verdict {
  const sign = side === 'w' ? 1 : -1;
  const gain = winPercent(sign * after) - winPercent(sign * before);
  return gain >= 5 ? 'better' : gain >= -5 ? 'kept' : gain >= -18 ? 'slipped' : 'lost';
}
