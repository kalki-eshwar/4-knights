// Get ready for an opponent. Find the player, say which side you have, then
// walk through what they play on a board: how often, and how well they score.
// Beside it their weak spots, how your own repertoire meets their games, and
// your notes.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { bookKey } from '../books';
import { Board } from '../components/Board';
import { GetGames } from '../components/GetGames';
import { Icon } from '../components/Icon';
import { START_FEN } from '../chess';
import { useRepertoire, writeMoves, type RepLine } from '../repertoire';
import { nameOf } from '../shell/databases';
import { editOpponent, forgetOpponent, prepareFor, showOpponent, useOpponents, type Opponent as Who } from '../shell/opponents';
import { lineOfGame } from '../shell/storedGame';
import type { Color, GameJson, MoveJson, NameUse, PlayerLine, PlayerRecord, PlayerReport, PlayerTree, PlayResult, PositionJson } from '../types';

export function Opponent({ shell, active }: { shell: Shell; active: boolean }) {
  const { all, current } = useOpponents();
  const who = all.find((o) => o.id === current) ?? null;
  return who ? <Preparation key={who.id} shell={shell} who={who} active={active} /> : <Find shell={shell} active={active} />;
}

// ---- Finding the player ----

function Find({ shell, active }: { shell: Shell; active: boolean }) {
  const { all, asked } = useOpponents();
  const [text, setText] = useState(asked.text);
  const [path, setPath] = useState<string | null>(null);
  const [found, setFound] = useState<{ text: string; path: string; players: NameUse[][] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // The one chosen, else the main database, else any known one.
  const db = path ?? shell.db?.path ?? shell.known[0]?.path ?? null;

  useEffect(() => {
    if (asked.n > 0) setText(asked.text);
  }, [asked]);
  useEffect(() => {
    if (active) input.current?.focus();
  }, [active]);

  // Looks while the name is typed.
  useEffect(() => {
    const wanted = text.trim();
    setError(null);
    if (!db || wanted.length < 2) {
      setFound(null);
      setBusy(false);
      return;
    }
    let stale = false;
    setBusy(true);
    const timer = window.setTimeout(() => {
      call<NameUse[][]>('find_players', { path: db, text: wanted })
        .then((players) => !stale && setFound({ text: wanted, path: db, players }))
        .catch((e: Error) => {
          if (stale) return;
          setFound(null);
          setError(e.message);
        })
        .finally(() => !stale && setBusy(false));
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [text, db, shell.gamesVersion]);

  const dbName = (p: string) => {
    const k = shell.known.find((d) => d.path === p);
    return k ? nameOf(k) : (shell.db?.path === p && shell.db.name) || 'the database';
  };

  return (
    <div className="page opp-find">
      <h1>Who are you playing?</h1>
      {db ? (
        <>
          <form
            className="opp-search"
            onSubmit={(e) => {
              e.preventDefault();
              if (found?.players[0]) prepareFor(found.players[0], found.path);
            }}
          >
            <input ref={input} type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a name" aria-label="Your opponent’s name" />
            {shell.known.length > 1 && (
              <label>
                <span className="muted small">in</span>
                <select value={db} onChange={(e) => setPath(e.target.value)} aria-label="Database to look in">
                  {shell.known.map((k) => (
                    <option key={k.path} value={k.path}>
                      {nameOf(k)} ({k.games.toLocaleString()})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </form>

          <div className="opp-results" aria-busy={busy}>
            {error && <p className="settings-error">{error}</p>}
            {found?.players.map((p) => (
              <button key={p[0].name} className="opp-person" onClick={() => prepareFor(p, found.path)}>
                <strong>{p[0].name}</strong>
                <span className="muted small">{about(p)}</span>
                <Icon name="next" />
              </button>
            ))}
            {found && !busy && found.players.length === 0 && (
              <p>
                No one called “{found.text}” in {dbName(found.path)}.
              </p>
            )}
          </div>
        </>
      ) : (
        <p className="lead">Open a database to look players up, or fetch their games from the internet.</p>
      )}

      {(!text.trim() || (found && found.players.length === 0) || !db) && all.length > 0 && (
        <section>
          <h2>Looked at before</h2>
          <div className="opp-results">
            {all.map((o) => (
              <div key={o.id} className="opp-row">
                <button className="opp-person" onClick={() => showOpponent(o.id)}>
                  <strong>{o.name}</strong>
                  <span className="muted small">
                    {o.games.toLocaleString()} games · you have {o.me === 'w' ? 'White' : 'Black'}
                    {o.notes.trim() ? ' · has notes' : ''}
                  </span>
                  <Icon name="next" />
                </button>
                <button
                  className="icon-button"
                  aria-label={`Remove ${o.name} from the list`}
                  title="Remove from the list"
                  onClick={() => shell.notify(`${o.name} removed from the list`, 'info', { label: 'Undo', run: forgetOpponent(o.id) })}
                >
                  <Icon name="x" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="opp-online">
        {fetching ? (
          <GetGames
            shell={shell}
            to="opponents"
            button="Fetch their games"
            onDone={async (user, d) => {
              setPath(d.path);
              setText(user);
              const players = await call<NameUse[][]>('find_players', { path: d.path, text: user });
              const exact = players.find((p) => p.some((n) => n.name.toLowerCase() === user.toLowerCase()));
              if (exact) prepareFor(exact, d.path);
            }}
          />
        ) : (
          <>
            <p className="muted">Not in your databases? If they play online, their public games can be fetched.</p>
            <button className="button" onClick={() => setFetching(true)}>
              Get their games from Lichess or Chess.com
            </button>
          </>
        )}
      </section>
    </div>
  );
}

function about(p: NameUse[]): string {
  const games = p.reduce((n, x) => n + x.games, 0);
  const years = p.flatMap((x) => x.years ?? []);
  const rated = p.find((x) => x.avg_elo);
  const parts = [`${games.toLocaleString()} ${games === 1 ? 'game' : 'games'}`];
  if (years.length) parts.push(Math.min(...years) === Math.max(...years) ? `${years[0]}` : `${Math.min(...years)}–${Math.max(...years)}`);
  if (rated) parts.push(`about ${rated.avg_elo}`);
  if (p.length > 1) parts.push(`also written ${p.slice(1, 3).map((x) => x.name).join(', ')}`);
  return parts.join(' · ');
}

// ---- Preparing for them ----

type Pane = 'weak' | 'mine' | 'games' | 'notes';
const SINCE: [number | null, string][] = [
  [null, 'All years'],
  [10, 'Last 10 years'],
  [5, 'Last 5 years'],
  [2, 'Last 2 years'],
];

/** Moves listed for a position until all are asked for. */
const FEW_MOVES = 6;
const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');
const colour = (c: Color) => (c === 'w' ? 'White' : 'Black');
const pct = (n: number) => `${Math.round(n)}%`;
/** Enough games, and results far enough from usual, to speak of. */
const stands = (r: PlayerRecord, sign: number) => {
  const n = r.wins + r.draws + r.losses;
  // As sure as the report is: single results spread by about 42 points.
  return n >= 5 && (sign * r.versus_usual * Math.sqrt(n)) / 42 >= 1.5;
};
const isWeak = (r: PlayerRecord) => stands(r, -1);
const isStrong = (r: PlayerRecord) => stands(r, 1);

function Preparation({ shell, who, active }: { shell: Shell; who: Who; active: boolean }) {
  const rep = useRepertoire();
  const them = other(who.me);
  const [since, setSince] = useState<number | null>(null);
  const [moves, setMoves] = useState<MoveJson[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [tree, setTree] = useState<{ fen: string; tree: PlayerTree } | null>(null);
  const [report, setReport] = useState<PlayerReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>('weak');
  const [allMoves, setAllMoves] = useState(false);
  const busy = useRef(false);

  const fen = moves.length ? moves[moves.length - 1].fen : START_FEN;
  const theirTurn = (fen.split(' ')[1] === 'b' ? 'b' : 'w') === them;
  const last = moves[moves.length - 1];
  const mine = useMemo(() => rep.lines.filter((l) => l.color === who.me), [rep.lines, who.me]);
  const asked = {
    path: who.dbPath,
    names: who.names,
    side: them,
    year_from: since === null ? null : new Date().getFullYear() - since,
  };
  const about = `${them}|${since}|${shell.gamesVersion}`;

  useEffect(() => {
    let stale = false;
    call<PositionJson>('position', { fen })
      .then((p) => !stale && setPosition(p))
      .catch(() => undefined);
    call<PlayerTree>('player_tree', { ...asked, fen })
      .then((t) => {
        if (stale) return;
        setTree({ fen, tree: t });
        setError(null);
      })
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [fen, about]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let stale = false;
    setReport(null);
    call<PlayerReport>('player_report', { ...asked, lines: mine.map((l) => l.moves.map((m) => m.uci)) })
      .then((r) => !stale && setReport(r))
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [about, mine]); // eslint-disable-line react-hooks/exhaustive-deps

  async function play(uci: string) {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await call<PlayResult>('play', { fen, uci });
      setMoves((m) => [...m, { uci: r.uci, san: r.san, fen: r.position.fen }]);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      busy.current = false;
    }
  }

  /** Puts a line on the board. */
  async function show(ucis: string[]) {
    if (busy.current) return;
    busy.current = true;
    try {
      const line: MoveJson[] = [];
      let at = START_FEN;
      for (const uci of ucis) {
        const r = await call<PlayResult>('play', { fen: at, uci });
        at = r.position.fen;
        line.push({ uci: r.uci, san: r.san, fen: at });
      }
      setMoves(line);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      busy.current = false;
    }
  }

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' || e.altKey || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest?.('input, textarea, select, [role="tablist"], [role="radiogroup"]')) return;
      e.preventDefault();
      setMoves((m) => m.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);

  async function openGame(id: number) {
    try {
      if (shell.db?.path !== who.dbPath) await shell.switchDatabase(who.dbPath);
      const g = await call<GameJson>('load_game', { id });
      // At the position looked at, which other moves may have led to.
      shell.showMove({ ...lineOfGame(g), orientation: who.me }, moves.length ? g.moves.findIndex((m) => bookKey(m.fen) === bookKey(fen)) + 1 : 0);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  const here = tree?.fen === fen ? tree.tree : null;
  const shownTree = here ?? tree?.tree ?? null;
  const total = report?.record ?? null;
  const saved = mine.some((l) => l.moves.length === moves.length && l.moves.every((m, i) => m.uci === moves[i].uci));

  return (
    <div className="page opp">
      <div className="page-head">
        <div>
          <button className="link opp-back" onClick={() => showOpponent(null)}>
            ← Another opponent
          </button>
          <h1>{who.name}</h1>
          <p className="muted">
            {total
              ? total.games === 0
                ? `No games with ${colour(them)}${since ? ' in these years' : ''}.`
                : `${total.games.toLocaleString()} ${total.games === 1 ? 'game' : 'games'} with ${colour(them)}${total.score === null ? '' : ` · scores ${pct(total.score)}`} (${total.wins} won, ${total.draws} drawn, ${total.losses} lost)`
              : 'Reading their games…'}
          </p>
        </div>
        <div className="opp-choices">
          <div className="segmented" role="radiogroup" aria-label="You have">
            {(['w', 'b'] as const).map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={who.me === c}
                className={who.me === c ? 'active' : ''}
                onClick={() => {
                  if (who.me === c) return;
                  editOpponent(who.id, { me: c });
                  setMoves([]);
                }}
              >
                I have {colour(c)}
              </button>
            ))}
          </div>
          <select value={since ?? ''} onChange={(e) => setSince(e.target.value ? Number(e.target.value) : null)} aria-label="Which years">
            {SINCE.map(([n, label]) => (
              <option key={label} value={n ?? ''}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error && <p className="settings-error">{error}</p>}

      <div className="opp-main">
        <div className="opp-board">
          <Board
            fen={fen}
            orientation={who.me}
            legal={position?.fen === fen ? position.legal : []}
            onMove={(uci) => void play(uci)}
            lastMove={last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null}
            checkSquare={position?.fen === fen ? position.check_square : null}
          />
          <div className="opp-nav">
            <button className="icon-button" onClick={() => setMoves([])} disabled={!moves.length} aria-label="Back to the start" title="Back to the start">
              <Icon name="first" />
            </button>
            <button className="icon-button" onClick={() => setMoves((m) => m.slice(0, -1))} disabled={!moves.length} aria-label="Take a move back" title="Take a move back (←)">
              <Icon name="prev" />
            </button>
            <span className="notation">{moves.length ? writeMoves(moves) : <span className="muted">The start. Choose a move to follow it.</span>}</span>
          </div>
          <div className="opp-actions">
            <button
              className="button"
              disabled={!moves.length || saved}
              onClick={() => {
                rep.add(`Against ${who.name}: ${writeMoves(moves.slice(0, 4))}`, who.me, moves);
                shell.notify('Added to your repertoire', 'success');
              }}
            >
              {saved && moves.length > 0 ? 'In your repertoire' : 'Add to my repertoire'}
            </button>
            <button className="button ghost" disabled={!moves.length} onClick={() => shell.openInAnalysis({ startFen: START_FEN, moves, title: `Against ${who.name}`, orientation: who.me })}>
              Analyse
            </button>
          </div>
        </div>

        <div className="opp-side">
          <section className="opp-tree" aria-busy={!here}>
            <h2>{theirTurn ? 'What they play' : 'What they have faced'}</h2>
            {shownTree && shownTree.moves.length === 0 ? (
              <p className="muted small">{shownTree.record.games ? 'Their games end here.' : 'They have not had this position.'}</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Move</th>
                    <th>Games</th>
                    <th>They score</th>
                  </tr>
                </thead>
                <tbody>
                  {shownTree?.moves.slice(0, allMoves ? undefined : FEW_MOVES).map((m) => (
                    <tr key={m.uci}>
                      <td>
                        <button disabled={!here} onClick={() => void play(m.uci)}>
                          {m.san}
                        </button>
                      </td>
                      <td>
                        <span className="opp-share">
                          <i style={{ width: `${(m.record.games / shownTree.moves[0].record.games) * 100}%` }} />
                        </span>
                        {m.record.games.toLocaleString()}
                      </td>
                      <td>
                        {m.record.score === null ? '–' : pct(m.record.score)}
                        {isWeak(m.record) && <span className="tag good">weak spot</span>}
                        {isStrong(m.record) && <span className="tag">does well</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {shownTree && shownTree.moves.length > FEW_MOVES && (
              <button className="link small" onClick={() => setAllMoves((v) => !v)}>
                {allMoves ? 'Show fewer' : `Show ${shownTree.moves.length - FEW_MOVES} more`}
              </button>
            )}
          </section>

          <section>
            <div className="segmented" role="tablist" aria-label="About this opponent">
              {(
                [
                  ['weak', 'Weak spots'],
                  ['mine', 'My lines'],
                  ['games', 'Games'],
                  ['notes', who.notes.trim() ? 'Notes •' : 'Notes'],
                ] as [Pane, string][]
              ).map(([id, label]) => (
                <button key={id} role="tab" aria-selected={pane === id} className={pane === id ? 'active' : ''} onClick={() => setPane(id)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="opp-pane" role="tabpanel">
              {pane === 'weak' && (report ? <Spots report={report} onShow={show} /> : <p className="muted small">Comparing their openings…</p>)}
              {pane === 'mine' && <Mine lines={mine} report={report} me={who.me} onShow={show} onAdd={() => shell.go('repertoire', 'prepare')} />}
              {pane === 'games' && (
                <ul className="opp-games">
                  {shownTree?.games.map((g) => (
                    <li key={g.id}>
                      <button onClick={() => void openGame(g.id)}>
                        <span>
                          {g.white} – {g.black}
                        </span>
                        <span className="muted small">
                          {g.result} · {g.date.replace(/\.\?\?/g, '')}
                          {g.event && g.event !== '?' ? ` · ${g.event}` : ''}
                        </span>
                      </button>
                    </li>
                  ))}
                  {shownTree?.games.length === 0 && <li className="muted small">No games with this position.</li>}
                </ul>
              )}
              {pane === 'notes' && (
                <textarea
                  value={who.notes}
                  onChange={(e) => editOpponent(who.id, { notes: e.target.value })}
                  placeholder="Your plan for the game: what to play, what to avoid, how they handle time trouble…"
                  aria-label={`Notes about ${who.name}`}
                  rows={8}
                />
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/** The lines they do badly in, then those to stay away from. */
function Spots({ report, onShow }: { report: PlayerReport; onShow: (ucis: string[]) => void }) {
  const list = (title: string, lines: PlayerLine[], none: string) => (
    <>
      <h3>{title}</h3>
      {lines.length === 0 ? (
        <p className="muted small">{none}</p>
      ) : (
        <ul className="opp-lines">
          {lines.map((l) => (
            <li key={l.moves.join(' ')}>
              <button onClick={() => onShow(l.moves)}>
                <span className="notation">{writeMoves(l.sans.map((san) => ({ san })))}</span>
                <span className="muted small">
                  Scores {pct(l.record.score ?? 0)} in {l.record.games} games, {Math.abs(Math.round(l.record.versus_usual))} points {l.record.versus_usual < 0 ? 'below' : 'above'} usual
                  {l.record.last_year ? ` · last ${l.record.last_year}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
  if (report.record.games === 0) return <p className="muted small">There are no games to compare.</p>;
  return (
    <>
      {list('Aim for these', report.weak, 'No opening stands out as a weakness in these games.')}
      {list('Better avoided', report.strong, 'No opening stands out as a strength in these games.')}
      <p className="muted small">“Usual” allows for the ratings of the players they met. With few games, take it as a hint.</p>
    </>
  );
}

/** How the user's own lines meet the player's games, the likeliest first. */
function Mine({ lines, report, me, onShow, onAdd }: { lines: RepLine[]; report: PlayerReport | null; me: Color; onShow: (ucis: string[]) => void; onAdd: () => void }) {
  if (lines.length === 0) {
    return (
      <p className="muted small">
        Your repertoire has no lines for {colour(me)} yet.{' '}
        <button className="link" onClick={onAdd}>
          Add some
        </button>{' '}
        to see how far this opponent follows them.
      </p>
    );
  }
  if (!report || report.meetings.length !== lines.length) return <p className="muted small">Comparing your lines with their games…</p>;
  const met = lines
    .map((line, i) => ({ line, m: report.meetings[i] }))
    .filter((x) => x.m.known >= 2)
    .sort((a, b) => b.m.likely * b.m.games - a.m.likely * a.m.games || b.m.known - a.m.known);
  const unmet = lines.length - met.length;
  return (
    <>
      <ul className="opp-lines">
        {met.map(({ line, m }) => {
          const l = m.leaves;
          return (
            <li key={line.id}>
              <button onClick={() => onShow(line.moves.slice(0, l ? l.after : m.known).map((x) => x.uci))}>
                <strong>{line.name}</strong>
                <span className="muted small">
                  {l
                    ? `Usually they leave it with ${Math.floor(l.after / 2) + 1}${l.after % 2 ? '...' : '. '}${l.san} (${l.games} of ${l.of} games). `
                    : 'They usually go along with it. '}
                  Seen up to move {Math.ceil(m.known / 2)} in {m.games} {m.games === 1 ? 'game' : 'games'}
                  {m.record.score === null ? '' : `, where they score ${pct(m.record.score)}`}.
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {unmet > 0 && (
        <p className="muted small">
          {met.length === 0 ? 'None of your lines has come up in their games.' : `${unmet} other ${unmet === 1 ? 'line has' : 'lines have'} not come up in their games.`}
        </p>
      )}
    </>
  );
}
