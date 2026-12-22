// Playing a line of the repertoire from memory: the user plays one side, the
// other side's moves are played for them.

export interface Drill {
  /** Half-moves played so far, by both sides. */
  step: number;
  /** Wrong moves in the whole line; looking at the move counts as one. */
  mistakes: number;
  /** The last try, at the move that is due now, was wrong. */
  wrong: boolean;
  /** The move that is due now is being shown. */
  shown: boolean;
}

export const newDrill = (): Drill => ({ step: 0, mistakes: 0, wrong: false, shown: false });

/** A move was made, by either side. What was said about the one before it no longer holds. */
const onward = (d: Drill): Drill => ({ ...d, step: d.step + 1, wrong: false, shown: false });

/** The other side's move, played for the user: it is never judged. */
export const reply = onward;

/** The user's own move, against the one the line has. */
export const attempt = (d: Drill, uci: string, expected: string): Drill =>
  uci === expected ? onward(d) : { ...d, mistakes: d.mistakes + 1, wrong: true };

/** The user asks to see the move. */
export const reveal = (d: Drill): Drill => ({ ...d, shown: true, wrong: false, mistakes: Math.max(1, d.mistakes) });

/** What to say while the line is being played. */
export const prompt = (d: Drill, userToMove: boolean): string => (!userToMove ? '…' : d.wrong ? 'Not that one. Try again.' : 'Your move.');
