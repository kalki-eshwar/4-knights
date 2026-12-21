// Well-known opening lines to add to a repertoire in one click. Each is the
// main line of an opening as it is usually played, with the side that plays it.

import type { Color } from './types';

export interface OpeningLine {
  name: string;
  /** The side the line is for. */
  side: Color;
  /** A short description for the card. */
  about: string;
  /** The moves in SAN, numbers optional. */
  moves: string;
}

export const OPENING_LINES: OpeningLine[] = [
  { name: 'Italian Game: Giuoco Pianissimo', side: 'w', about: 'Quiet build-up with c3 and d3.', moves: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O O-O 7. Re1 a6 8. Bb3 Ba7' },
  { name: 'Ruy Lopez: Closed, Breyer', side: 'w', about: 'The classical main line of 1.e4 e5.', moves: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7' },
  { name: 'Scotch Game: Mieses', side: 'w', about: 'Open the centre at once.', moves: '1. e4 e5 2. Nf3 Nc6 3. d4 exd4 4. Nxd4 Nf6 5. Nxc6 bxc6 6. e5 Qe7 7. Qe2 Nd5 8. c4 Ba6' },
  { name: 'Sicilian Najdorf: 6.Bg5', side: 'w', about: 'The sharpest way against the Najdorf.', moves: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Bg5 e6 7. f4 Be7 8. Qf3 Qc7 9. O-O-O Nbd7 10. g4 b5' },
  { name: 'Queen’s Gambit Declined', side: 'w', about: 'Pressure on d5 with the pin on f6.', moves: '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6' },
  { name: 'Queen’s Gambit Accepted', side: 'w', about: 'Win the pawn back and take the centre.', moves: '1. d4 d5 2. c4 dxc4 3. Nf3 Nf6 4. e3 e6 5. Bxc4 c5 6. O-O a6 7. Qe2 b5 8. Bb3 Nc6' },
  { name: 'London System', side: 'w', about: 'The same set-up against almost anything.', moves: '1. d4 d5 2. Bf4 Nf6 3. e3 e6 4. Nf3 c5 5. c3 Nc6 6. Nbd2 Bd6 7. Bg3 O-O 8. Bd3 b6' },
  { name: 'Catalan', side: 'w', about: 'A long-range bishop on g2.', moves: '1. d4 Nf6 2. c4 e6 3. g3 d5 4. Bg2 Be7 5. Nf3 O-O 6. O-O dxc4 7. Qc2 a6 8. a4 Bd7' },
  { name: 'English: Symmetrical', side: 'w', about: 'Flexible, with a fianchettoed bishop.', moves: '1. c4 c5 2. Nc3 Nc6 3. g3 g6 4. Bg2 Bg7 5. Nf3 e6 6. O-O Nge7 7. d3 O-O' },
  { name: 'Réti Opening', side: 'w', about: 'Hypermodern: control the centre from the wings.', moves: '1. Nf3 d5 2. c4 e6 3. g3 Nf6 4. Bg2 Be7 5. O-O O-O 6. b3 c5 7. Bb2 Nc6' },
  { name: 'Queen’s Gambit Declined', side: 'b', about: 'Solid and classical.', moves: '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6' },
  { name: 'Slav Defence', side: 'b', about: 'Keep the c8 bishop outside the pawn chain.', moves: '1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. Nc3 dxc4 5. a4 Bf5 6. e3 e6 7. Bxc4 Bb4 8. O-O Nbd7' },
  { name: 'Nimzo-Indian', side: 'b', about: 'Pin the knight and fight for e4.', moves: '1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 4. e3 O-O 5. Bd3 d5 6. Nf3 c5 7. O-O Nc6 8. a3 Bxc3 9. bxc3 dxc4 10. Bxc4 Qc7' },
  { name: 'King’s Indian Defence', side: 'b', about: 'Let White build a centre, then strike at it.', moves: '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 5. Nf3 O-O 6. Be2 e5 7. O-O Nc6 8. d5 Ne7 9. Ne1 Nd7 10. Nd3 f5' },
  { name: 'Grünfeld Defence', side: 'b', about: 'Give up the centre, then attack it.', moves: '1. d4 Nf6 2. c4 g6 3. Nc3 d5 4. cxd5 Nxd5 5. e4 Nxc3 6. bxc3 Bg7 7. Nf3 c5 8. Rb1 O-O 9. Be2 cxd4 10. cxd4 Qa5+' },
  { name: 'Sicilian Najdorf', side: 'b', about: 'The most combative reply to 1.e4.', moves: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 8. f3 Be7 9. Qd2 O-O 10. O-O-O Nbd7' },
  { name: 'French Defence: Winawer', side: 'b', about: 'Counter-attack White’s centre at once.', moves: '1. e4 e6 2. d4 d5 3. Nc3 Bb4 4. e5 c5 5. a3 Bxc3+ 6. bxc3 Ne7 7. Qg4 Qc7 8. Qxg7 Rg8 9. Qxh7 cxd4 10. Ne2 Nbc6' },
  { name: 'Caro-Kann: Classical', side: 'b', about: 'Solid, with the bishop out before ...e6.', moves: '1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6 7. Nf3 Nd7 8. h5 Bh7 9. Bd3 Bxd3 10. Qxd3 e6' },
  { name: 'Petroff Defence', side: 'b', about: 'Mirror White, with few risks.', moves: '1. e4 e5 2. Nf3 Nf6 3. Nxe5 d6 4. Nf3 Nxe4 5. d4 d5 6. Bd3 Nc6 7. O-O Be7 8. c4 Nb4 9. Be2 O-O 10. Nc3 Bf5' },
  { name: 'Berlin Defence', side: 'b', about: 'The “Berlin wall” endgame.', moves: '1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. O-O Nxe4 5. d4 Nd6 6. Bxc6 dxc6 7. dxe5 Nf5 8. Qxd8+ Kxd8' },
  { name: 'Scandinavian Defence', side: 'b', about: 'Bring the queen out and keep it safe.', moves: '1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. d4 Nf6 5. Nf3 c6 6. Bc4 Bf5 7. Bd2 e6' },
  { name: 'Pirc Defence', side: 'b', about: 'A flexible fianchetto against e4 and d4.', moves: '1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. Nf3 Bg7 5. Be2 O-O 6. O-O c6 7. a4 Nbd7' },
];

/** "1. e4 e5 2. Nf3" to ["e4", "e5", "Nf3"]. */
export function lineTokens(text: string): string[] {
  return text
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.+/, ''))
    .filter((t) => t && !/^\d+\.+$/.test(t));
}
