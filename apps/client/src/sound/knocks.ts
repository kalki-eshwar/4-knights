// The sounds of the board: recordings of real chess pieces being put down (see
// NOTICE.md). Each set is one file with five knocks, all different, and the
// clack of one piece against another, a slot of equal length for each.

export type SoundSet = 'wood' | 'club' | 'soft';
export const SOUND_SETS: SoundSet[] = ['wood', 'club', 'soft'];
export type SoundName = 'move' | 'capture' | 'castle' | 'promote';

export const KNOCKS = 5;
export const CLACK = 5;
export const CLIPS = KNOCKS + 1;

export interface Hit {
  clip: number;
  /** Seconds after the first. */
  at: number;
  /** How hard, 0 to 1. */
  loud: number;
}

/** Picks a knock that is not the one before: the same twice in a row sounds like a machine. */
export function knocker(chance: () => number = Math.random): () => number {
  let last = -1;
  return () => {
    const n = Math.floor(chance() * (last < 0 ? KNOCKS : KNOCKS - 1));
    last = last >= 0 && n >= last ? n + 1 : n;
    return last;
  };
}

/**
 * When a sound comes, `now` or a little after the one before it: a reply that
 * comes at once is still heard as a move of its own. Null for one too many,
 * as when stepping through a game quickly.
 */
export function inTurn(now: number, last: number): number | null {
  const at = Math.max(now, last + 0.22);
  return at - now > 0.225 ? null : at;
}

/** What is struck, and when. */
export function hitsOf(name: SoundName, knock: () => number, chance: () => number = Math.random): Hit[] {
  const about = (x: number) => x * (0.92 + chance() * 0.16);
  switch (name) {
    case 'move':
      return [{ clip: knock(), at: 0, loud: about(0.7) }];
    case 'capture':
      // The two pieces touch, then the new one stands.
      return [{ clip: CLACK, at: 0, loud: about(0.5) }, { clip: knock(), at: about(0.07), loud: 0.95 }];
    case 'castle':
      // The king, then the rook.
      return [{ clip: knock(), at: 0, loud: about(0.75) }, { clip: knock(), at: about(0.17), loud: about(0.62) }];
    case 'promote':
      // The pawn arrives, and the queen takes its place.
      return [{ clip: knock(), at: 0, loud: about(0.55) }, { clip: knock(), at: about(0.2), loud: about(0.85) }];
  }
}

/** The samples of a WAV file as it is stored here: one channel, 16 bits. */
export function readWav(file: ArrayBuffer): { rate: number; samples: Float32Array } {
  const v = new DataView(file);
  const bytes = v.byteLength >= 44 && v.getUint32(0) === 0x52494646 && v.getUint16(22, true) === 1 && v.getUint16(34, true) === 16 ? v.getUint32(40, true) : 0;
  if (!bytes || 44 + bytes > v.byteLength) throw new Error('This is not a sound file.');
  const samples = new Float32Array(bytes / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = v.getInt16(44 + 2 * i, true) / 32768;
  return { rate: v.getUint32(24, true), samples };
}
