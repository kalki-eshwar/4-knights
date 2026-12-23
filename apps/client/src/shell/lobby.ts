// The lobby of the play server. It comes whole once and then as changes.

type Seek = { id: number; by: string };
type Game = { id: string };

export type LobbyOf<S extends Seek, G extends Game> = { seeks: S[]; games: G[]; online: number };

/** What changed in the lobby since the last message about it. */
export type LobbyChanges<S extends Seek, G extends Game> = {
  seeks?: S[];
  /** Taken or withdrawn; may name some that were never listed. */
  seeks_gone?: number[];
  /** Still open, but too many newer ones to list them to everybody. */
  seeks_unlisted?: number[];
  games?: G[];
  games_gone?: string[];
  online: number;
};

/** The lobby after `c`, for the player called `me` (who keeps seeing their
 *  own seeks when they are no longer listed). */
export function changedLobby<S extends Seek, G extends Game>(l: LobbyOf<S, G>, c: LobbyChanges<S, G>, me: string | undefined): LobbyOf<S, G> {
  const update = <T extends Seek | Game>(was: T[], more: T[] = [], out: (x: T) => boolean) => {
    const fresh = new Set(more.map((x) => x.id));
    return [...was.filter((x) => !fresh.has(x.id) && !out(x)), ...more].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  };
  const gone = new Set(c.seeks_gone);
  const unlisted = new Set(c.seeks_unlisted);
  const over = new Set(c.games_gone);
  return {
    seeks: update(l.seeks, c.seeks, (s) => gone.has(s.id) || (unlisted.has(s.id) && s.by !== me)),
    games: update(l.games, c.games, (g) => over.has(g.id)),
    online: c.online,
  };
}

/** Asks the server at `url` for changes to the lobby rather than all of it
 *  each time. Servers that cannot do that send it whole. */
export function withChanges(url: string): string {
  return url + (url.includes('?') ? '&' : '?') + 'lobby=changes';
}
