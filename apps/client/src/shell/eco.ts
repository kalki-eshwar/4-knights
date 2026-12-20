// Naming openings from a table of ECO codes (for example the free
// lichess-org/chess-openings files): the longest listed line that the game
// starts with gives its code and name.

export interface EcoEntry {
  eco: string;
  name: string;
  /** Moves in SAN, without numbers or check marks. */
  moves: string[];
}

const clean = (san: string) => san.replace(/[+#!?]/g, '');

/** "1. e4 e5 2. Nf3" to ["e4", "e5", "Nf3"]. */
export function sanTokens(pgn: string): string[] {
  return pgn
    .replace(/\{[^}]*\}/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !/^\d+\.+$/.test(t) && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t))
    .map((t) => clean(t.replace(/^\d+\.+/, '')))
    .filter(Boolean);
}

/** The rows of a TSV file with the columns eco, name and pgn. */
export function parseTsv(text: string): EcoEntry[] {
  const out: EcoEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [eco, name, pgn] = line.split('\t');
    if (!eco || !name || !pgn || eco === 'eco' || !/^[A-E]\d\d$/.test(eco)) continue;
    out.push({ eco, name, moves: sanTokens(pgn) });
  }
  return out;
}

export interface EcoMatch {
  entry: EcoEntry;
  /** How many of the game's moves the opening covers. */
  plies: number;
}

export function makeClassifier(table: EcoEntry[]): (san: string[]) => EcoMatch | null {
  const byLine = new Map<string, EcoEntry>();
  for (const e of table) byLine.set(e.moves.join(' '), e);
  return (san) => {
    const moves = san.map(clean);
    for (let k = Math.min(moves.length, 40); k >= 1; k--) {
      const hit = byLine.get(moves.slice(0, k).join(' '));
      if (hit) return { entry: hit, plies: k };
    }
    return null;
  };
}

/** The shortest name listed for a code: the family of openings it names. */
export function nameOfCode(table: EcoEntry[], code: string): string | null {
  let best: EcoEntry | null = null;
  for (const e of table) if (e.eco === code && (!best || e.name.length < best.name.length)) best = e;
  return best?.name ?? null;
}
