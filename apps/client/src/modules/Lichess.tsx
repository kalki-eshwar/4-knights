// Lichess: play on lichess.org from the app (pairing, challenges, games with
// clocks), and bring a player's public games into the open database.
//
// Playing uses the Board API with a personal token the user makes on
// lichess.org; see shell/lichessPlay.ts.

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Board } from '../components/Board';
import { ExternalLink } from '../components/ExternalLink';
import { type GameAction, GameLayout, type PlayerSide } from '../components/GameLayout';
import { MoveList } from '../components/MoveList';
import { formatClock } from '../online';
import {
  abort as abortGame,
  AuthError,
  account as getAccount,
  acceptChallenge,
  cancelChallenge,
  challenge,
  declineChallenge,
  draw as answerDraw,
  playMove,
  type Account,
  type Pairing,
  resign as resignGame,
  saveToken,
  savedToken,
  seek,
  streamEvents,
  streamGame,
  TOKEN_URL,
} from '../shell/lichessPlay';
import { userGames } from '../shell/lichess';
import { cancelSignIn, revokeToken, signInWithLichess } from '../shell/lichessAuth';
import { applyEvent, clockLeft, endText, isOver, type LiveGame, resultOf, speedOf, turnOf, type LichessEvent } from '../shell/lichessGame';
import type { Color, ImportReport, MoveJson, PlayResult, PositionJson } from '../types';

type Tab = 'play' | 'games';

export function Lichess({ shell }: { shell: Shell }) {
  const [tab, setTab] = useState<Tab>('play');
  const [session, setSession] = useState<{ token: string; account: Account } | null>(null);
  const [checking, setChecking] = useState(() => !!savedToken());
  const [problem, setProblem] = useState('');

  const signIn = useCallback(async (token: string) => {
    setProblem('');
    try {
      const a = await getAccount(token.trim());
      saveToken(token);
      setSession({ token: token.trim(), account: a });
    } catch (e) {
      if (e instanceof AuthError) saveToken('');
      setProblem((e as Error).message);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const t = savedToken();
    if (t) void signIn(t);
  }, [signIn]);

  const header = (
    <>
      <div className="page-head">
        <div>
          <h1>Lichess</h1>
          <p className="muted">Play on lichess.org from here, or bring a player's public games into your database.</p>
        </div>
      </div>
      <div className="segmented review-tabs" role="tablist">
        {(
          [
            ['play', 'Play'],
            ['games', 'Import games'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
    </>
  );

  if (tab === 'games') {
    return (
      <div className="page narrow">
        {header}
        <LichessGames shell={shell} />
      </div>
    );
  }
  if (checking) {
    return (
      <div className="page narrow">
        {header}
        <p className="muted">Checking your Lichess sign-in…</p>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="page narrow">
        {header}
        <Connect problem={problem} onConnect={signIn} />
      </div>
    );
  }
  return (
    <LichessPlay
      shell={shell}
      token={session.token}
      account={session.account}
      header={header}
      onSignOut={() => {
        void revokeToken(session.token);
        saveToken('');
        setSession(null);
      }}
    />
  );
}

function Connect({ problem, onConnect }: { problem: string; onConnect: (token: string) => Promise<void> }) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  async function signIn() {
    setError('');
    setWaiting(true);
    try {
      await onConnect(await signInWithLichess());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWaiting(false);
    }
  }

  return (
    <div className="panel lichess-connect">
      <h2>Sign in with Lichess</h2>
      <p className="muted">Sign in on lichess.org and allow 4Knights to play for you. Your password stays with Lichess; 4Knights never sees it.</p>
      {waiting ? (
        <div className="lichess-waiting">
          <p>
            <strong>Waiting for you in your browser…</strong>
            <br />
            <span className="muted small">Sign in if it asks you to, then press “Authorize”. Come back here afterwards.</span>
          </p>
          <button
            className="button"
            onClick={() => {
              void cancelSignIn();
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button className="button primary big" onClick={() => void signIn()}>
          Sign in with Lichess
        </button>
      )}
      {(error || problem) && (
        <p className="form-error" role="alert">
          {error || problem}
        </p>
      )}
      <p className="muted small">What you allow: play games, and send and read challenges. You can take that back any time at lichess.org/account/oauth/app. Only standard chess is supported.</p>
      <details className="lichess-token-option">
        <summary className="muted small">Use a personal token instead</summary>
        <form
          className="token-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            await onConnect(token);
            setBusy(false);
          }}
        >
          <ExternalLink className="button ghost small" href={TOKEN_URL}>
            Make a token on lichess.org
          </ExternalLink>
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="lip_…" aria-label="Lichess token" autoComplete="off" spellCheck={false} autoCapitalize="off" />
          <button className="button" type="submit" disabled={busy || token.trim().length < 8}>
            {busy ? 'Checking…' : 'Connect'}
          </button>
        </form>
      </details>
    </div>
  );
}

interface Incoming {
  id: string;
  from: string;
  rating: number | null;
  control: string;
  rated: boolean;
  standard: boolean;
}

const CONTROLS: [number, number][] = [
  [1, 0],
  [2, 1],
  [3, 0],
  [3, 2],
  [5, 0],
  [5, 3],
  [10, 0],
  [10, 5],
  [15, 10],
  [30, 0],
];
const label = ([m, i]: [number, number]) => `${m}+${i}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The moves of a game as positions, kept from one update to the next so a new move costs one step. */
function useReplay(startFen: string, ucis: string[]) {
  const cache = useRef<{ start: string; moves: MoveJson[] }>({ start: '', moves: [] });
  const [state, setState] = useState<{ moves: MoveJson[]; position: PositionJson | null }>({ moves: [], position: null });
  const key = `${startFen}|${ucis.join(' ')}`;
  useEffect(() => {
    if (!startFen) return;
    let cancelled = false;
    (async () => {
      const c = cache.current;
      let k = 0;
      if (c.start === startFen) while (k < c.moves.length && k < ucis.length && c.moves[k].uci === ucis[k]) k++;
      let moves = c.start === startFen ? c.moves.slice(0, k) : [];
      let fen = moves.length ? moves[moves.length - 1].fen : startFen;
      let position: PositionJson | null = null;
      try {
        for (let i = moves.length; i < ucis.length; i++) {
          const r = await call<PlayResult>('play', { fen, uci: ucis[i] });
          moves = [...moves, { uci: r.uci, san: r.san, fen: r.position.fen }];
          fen = r.position.fen;
          position = r.position;
          cache.current = { start: startFen, moves };
          if (cancelled) return;
        }
        if (!position) position = await call<PositionJson>('position', { fen });
        cache.current = { start: startFen, moves };
        if (!cancelled) setState({ moves, position });
      } catch {
        /* the next update tries again */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

function LichessPlay({ shell, token, account, header, onSignOut }: { shell: Shell; token: string; account: Account; header: ReactNode; onSignOut: () => void }) {
  const me = account.username;
  const [game, setGame] = useState<LiveGame | null>(null);
  const [view, setView] = useState<number | null>(null);
  const [pending, setPending] = useState<{ ply: number; uci: string } | null>(null);
  const [online, setOnline] = useState(false);
  const [incoming, setIncoming] = useState<Incoming[]>([]);
  const [seeking, setSeeking] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; to: string } | null>(null);
  const [rated, setRated] = useState(false);
  const [color, setColor] = useState<Color | 'random'>('random');
  const [friend, setFriend] = useState('');
  const [friendControl, setFriendControl] = useState(4);
  const [now, setNow] = useState(() => performance.now());
  const gameRef = useRef<LiveGame | null>(null);
  const activeId = useRef('');
  const gameCtl = useRef<AbortController | null>(null);
  const seekCtl = useRef<AbortController | null>(null);
  gameRef.current = game;

  const notifyError = useCallback((e: unknown) => {
    if ((e as Error).name !== 'AbortError') shell.notify((e as Error).message, 'error');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openGame = useCallback(
    (id: string) => {
      if (!id || activeId.current === id) return;
      gameCtl.current?.abort();
      seekCtl.current?.abort();
      activeId.current = id;
      setGame(null);
      setView(null);
      setPending(null);
      setSeeking(null);
      setSent(null);
      const ctl = new AbortController();
      gameCtl.current = ctl;
      void (async () => {
        let wait = 500;
        while (!ctl.signal.aborted) {
          try {
            await streamGame(token, id, (ev) => setGame((g) => applyEvent(g, ev, me, performance.now())), ctl.signal);
            wait = 500;
          } catch (e) {
            if (ctl.signal.aborted || e instanceof AuthError) return;
          }
          // The stream ends when the game does, or when the connection drops.
          if (ctl.signal.aborted || (gameRef.current && isOver(gameRef.current.status))) return;
          await sleep(wait);
          wait = Math.min(wait * 2, 8000);
        }
      })();
    },
    [token, me],
  );

  // Your account's events: games starting, challenges coming in.
  useEffect(() => {
    let stop = false;
    const ctl = new AbortController();
    const onEvent = (ev: LichessEvent) => {
      if (ev.type === 'gameStart') openGame(String(ev.game?.gameId ?? ev.game?.id ?? ''));
      else if (ev.type === 'challenge' && ev.challenge && ev.challenge.direction !== 'out') {
        const c = ev.challenge;
        const row: Incoming = {
          id: String(c.id),
          from: String(c.challenger?.name ?? c.challenger?.id ?? 'Someone'),
          rating: typeof c.challenger?.rating === 'number' ? c.challenger.rating : null,
          control: String(c.timeControl?.show ?? c.speed ?? ''),
          rated: !!c.rated,
          standard: (c.variant?.key ?? 'standard') === 'standard',
        };
        setIncoming((l) => [...l.filter((x) => x.id !== row.id), row]);
      } else if (ev.type === 'challengeCanceled' || ev.type === 'challengeDeclined') {
        const id = String(ev.challenge?.id ?? '');
        setIncoming((l) => l.filter((x) => x.id !== id));
        setSent((s) => (s && s.id === id ? null : s));
      }
    };
    void (async () => {
      let wait = 1000;
      while (!stop) {
        try {
          await streamEvents(token, onEvent, ctl.signal, () => {
            setOnline(true);
            wait = 1000;
          });
        } catch (e) {
          if (stop) return;
          if (e instanceof AuthError) {
            shell.notify((e as Error).message, 'error');
            onSignOut();
            return;
          }
        }
        if (stop) return;
        setOnline(false);
        await sleep(wait);
        wait = Math.min(wait * 2, 15000);
      }
    })();
    return () => {
      stop = true;
      ctl.abort();
      gameCtl.current?.abort();
      seekCtl.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // The clocks of a game in progress.
  const running = !!game && !isOver(game.status);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(t);
  }, [running]);

  // A move from lichess replaces the one shown at once.
  useEffect(() => setPending(null), [game?.moves.length]);

  const ucis = game ? (pending && pending.ply === game.moves.length ? [...game.moves, pending.uci] : game.moves) : [];
  const replay = useReplay(game?.startFen ?? '', ucis);

  function startSeek(controlIndex: number) {
    const [minutes, increment] = CONTROLS[controlIndex];
    seekCtl.current?.abort();
    const ctl = new AbortController();
    seekCtl.current = ctl;
    const p: Pairing = { minutes, increment, rated, color };
    setSeeking(`${label([minutes, increment])} ${speedOf(minutes, increment)}, ${rated ? 'rated' : 'casual'}`);
    seek(token, p, ctl.signal)
      .catch(notifyError)
      .finally(() => {
        if (seekCtl.current === ctl) setSeeking(null);
      });
  }

  async function sendChallenge() {
    const [minutes, increment] = CONTROLS[friendControl];
    try {
      const id = await challenge(token, friend, { minutes, increment, rated, color });
      setSent({ id, to: friend.trim() });
      shell.notify(`Challenge sent to ${friend.trim()}. The game starts when they accept.`, 'success');
    } catch (e) {
      notifyError(e);
    }
  }

  // ---------- The game ----------
  if (game) {
    const total = replay.moves.length;
    const shownPly = Math.min(view ?? total, total);
    const live = shownPly === total;
    const over = isOver(game.status);
    const orientation: Color = game.you === 'b' ? 'b' : 'w';
    const shownFen = shownPly === 0 ? game.startFen : replay.moves[shownPly - 1].fen;
    const myTurn = !!game.you && !over && turnOf(game) === game.you && live;
    const last = shownPly > 0 ? replay.moves[shownPly - 1] : null;
    const result = over ? resultOf(game) : null;
    const shownResult = result === '1/2-1/2' ? '½-½' : result;
    const opponent = game.you === 'w' ? game.black : game.you === 'b' ? game.white : null;

    const side = (c: Color): PlayerSide => {
      const p = c === 'w' ? game.white : game.black;
      return {
        color: c,
        name: p.title ? `${p.title} ${p.name}` : p.name,
        rating: p.rating ?? undefined,
        you: game.you === c,
        clock: { ms: clockLeft(game, c, now), running: !over && game.moves.length >= 2 && turnOf(game) === c },
      };
    };

    async function userMove(uci: string) {
      const g = gameRef.current;
      if (!g || !myTurn) return;
      setPending({ ply: g.moves.length, uci });
      try {
        await playMove(token, g.id, uci);
      } catch (e) {
        setPending(null);
        notifyError(e);
      }
    }

    const act = (f: () => Promise<void>) => () => void f().catch(notifyError);
    const goTo = (ply: number) => setView(ply >= total ? null : Math.max(0, ply));
    const backToLobby = () => {
      gameCtl.current?.abort();
      activeId.current = '';
      setGame(null);
    };

    let actions: GameAction[];
    if (!over && game.you) {
      actions = [];
      if (game.moves.length < 2) {
        actions.push({
          id: 'abort',
          label: 'Abort',
          icon: 'x',
          confirm: { question: 'Abort this game?', choices: [{ label: 'Yes, abort', onPick: act(() => abortGame(token, game.id)) }] },
        });
      } else {
        actions.push({
          id: 'draw',
          label: game.drawOffer === game.you ? 'Draw offered' : 'Offer a draw',
          glyph: '½',
          disabled: game.drawOffer !== null,
          confirm: { question: 'Offer a draw?', choices: [{ label: 'Yes, offer', onPick: act(() => answerDraw(token, game.id, 'yes')) }] },
        });
      }
      actions.push({
        id: 'resign',
        label: 'Resign',
        icon: 'flag',
        danger: true,
        confirm: { question: 'Resign this game?', choices: [{ label: 'Yes, resign', danger: true, onPick: act(() => resignGame(token, game.id)) }] },
      });
    } else {
      actions = [
        {
          id: 'analyse',
          label: 'Analyse',
          icon: 'board',
          text: true,
          primary: true,
          disabled: total === 0,
          onClick: () =>
            shell.openInAnalysis({
              orientation,
              startFen: game.startFen,
              moves: replay.moves,
              title: `${game.white.name} – ${game.black.name} (${shownResult ?? '*'})`,
            }),
        },
        { id: 'lobby', label: over ? 'New game' : 'Back', text: true, onClick: backToLobby },
      ];
    }

    const status = over ? (
      <div className="game-result" role="status">
        <strong>{shownResult ?? '*'}</strong>
        <span>{endText(game)}</span>
      </div>
    ) : game.you && game.drawOffer && game.drawOffer !== game.you ? (
      <div className="game-result" role="status">
        <span>{opponent?.name ?? 'Your opponent'} offers a draw.</span>
        <span className="draw-answer">
          <button className="button primary" onClick={act(() => answerDraw(token, game.id, 'yes'))}>
            Accept
          </button>
          <button className="button" onClick={act(() => answerDraw(token, game.id, 'no'))}>
            Decline
          </button>
        </span>
      </div>
    ) : !live ? (
      <button className="link small" onClick={() => goTo(total)}>
        You are looking at an earlier move. Back to the game
      </button>
    ) : (
      <>
        <span className={myTurn ? 'your-move' : 'muted small'}>
          {!game.you ? `${turnOf(game) === 'w' ? game.white.name : game.black.name} to move` : myTurn ? 'Your move' : `Waiting for ${opponent?.name}`}
        </span>
        {!online && <span className="muted small">Connection lost. Reconnecting…</span>}
      </>
    );

    return (
      <div className="game-host">
        <GameLayout
          fen={shownFen}
          gameKey={game.id}
          board={
            <Board
              fen={shownFen}
              orientation={orientation}
              legal={myTurn && replay.position?.fen === shownFen ? replay.position.legal : []}
              onMove={userMove}
              lastMove={last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null}
              checkSquare={replay.position?.fen === shownFen ? replay.position.check_square : null}
            />
          }
          top={side(orientation === 'w' ? 'b' : 'w')}
          bottom={side(orientation)}
          moves={<MoveList startFen={game.startFen} moves={replay.moves} current={shownPly} onSelect={goTo} result={shownResult} empty="White to play." />}
          nav={{ ply: shownPly, total, go: goTo }}
          actions={actions}
          status={status}
          aside={
            <div className="panel game-info">
              <strong>{game.you ? `Against ${opponent?.name}` : `${game.white.name} – ${game.black.name}`}</strong>
              <span className="muted small">
                {formatClock(game.wtime)} · {cap(game.speed)} · {game.rated ? 'Rated' : 'Casual'} · lichess.org
              </span>
              <ExternalLink className="link small" href={`https://lichess.org/${game.id}`}>
                Open this game on lichess.org
              </ExternalLink>
            </div>
          }
        />
      </div>
    );
  }

  // ---------- The lobby ----------
  const ratingLine = (['bullet', 'blitz', 'rapid', 'classical'] as const)
    .filter((k) => account.ratings[k] !== null)
    .map((k) => `${cap(k)} ${account.ratings[k]}`)
    .join(' · ');
  return (
    <div className="page lichess-page">
      {header}
      <div className="lichess-grid">
        <div className="panel">
          <div className="panel-head">
            <strong>
              {account.title ? `${account.title} ` : ''}
              {me}
            </strong>
            <span className={`tag ${online ? 'good' : ''}`}>{online ? 'Connected' : 'Connecting…'}</span>
          </div>
          <p className="muted small">{ratingLine || 'No ratings yet.'}</p>
          <p>
            <button className="button ghost" onClick={onSignOut}>
              Sign out
            </button>
          </p>
        </div>

        <div className="panel lichess-play">
          <div className="panel-head">
            <strong>Play</strong>
          </div>
          <div className="lichess-options">
            <div className="segmented" role="radiogroup" aria-label="Rated or casual">
              {([false, true] as const).map((r) => (
                <button key={String(r)} role="radio" aria-checked={rated === r} className={rated === r ? 'active' : ''} onClick={() => setRated(r)}>
                  {r ? 'Rated' : 'Casual'}
                </button>
              ))}
            </div>
            <div className="segmented" role="radiogroup" aria-label="Colour">
              {(
                [
                  ['random', 'Random'],
                  ['w', 'White'],
                  ['b', 'Black'],
                ] as const
              ).map(([c, text]) => (
                <button key={c} role="radio" aria-checked={color === c} className={color === c ? 'active' : ''} onClick={() => setColor(c)}>
                  {text}
                </button>
              ))}
            </div>
          </div>
          {seeking ? (
            <div className="seeking" role="status">
              <span>Looking for an opponent: {seeking}…</span>
              <button className="button" onClick={() => seekCtl.current?.abort()}>
                Cancel
              </button>
            </div>
          ) : (
            <div className="control-grid">
              {CONTROLS.map((c, i) => (
                <button key={label(c)} className="control-tile" onClick={() => startSeek(i)} disabled={!online}>
                  <strong>{label(c)}</strong>
                  <span className="muted small">{cap(speedOf(c[0], c[1]))}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <strong>Challenge a player</strong>
          </div>
          <form
            className="friend-form"
            onSubmit={(e) => {
              e.preventDefault();
              void sendChallenge();
            }}
          >
            <input value={friend} onChange={(e) => setFriend(e.target.value)} placeholder="Lichess user name" aria-label="Lichess user name" spellCheck={false} autoCapitalize="off" />
            <select value={friendControl} onChange={(e) => setFriendControl(Number(e.target.value))} aria-label="Time control">
              {CONTROLS.map((c, i) => (
                <option key={label(c)} value={i}>
                  {label(c)} {speedOf(c[0], c[1])}
                </option>
              ))}
            </select>
            <button className="button primary" type="submit" disabled={!online || !friend.trim()}>
              Challenge
            </button>
          </form>
          {sent && (
            <p className="muted small">
              Waiting for {sent.to} to accept.{' '}
              <button
                className="link"
                onClick={() => {
                  void cancelChallenge(token, sent.id).catch(notifyError);
                  setSent(null);
                }}
              >
                Cancel
              </button>
            </p>
          )}
          <p className="muted small">Uses the rated/casual and colour choices above.</p>
        </div>

        {incoming.length > 0 && (
          <div className="panel">
            <div className="panel-head">
              <strong>Challenges for you</strong>
            </div>
            {incoming.map((c) => (
              <div key={c.id} className="incoming-row">
                <span>
                  <strong>{c.from}</strong> {c.rating ? `(${c.rating})` : ''} · {c.control} · {c.rated ? 'Rated' : 'Casual'}
                  {!c.standard && <span className="muted small"> · not standard chess</span>}
                </span>
                <span className="incoming-actions">
                  <button className="button primary" disabled={!c.standard} onClick={() => void acceptChallenge(token, c.id).catch(notifyError)}>
                    Accept
                  </button>
                  <button className="button ghost" onClick={() => void declineChallenge(token, c.id).catch(notifyError)}>
                    Decline
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function LichessGames({ shell }: { shell: Shell }) {
  const [user, setUser] = useState('');
  const [max, setMax] = useState(100);
  const [busy, setBusy] = useState(false);

  async function bring() {
    setBusy(true);
    try {
      const text = await userGames(user, max);
      if (!text.trim()) throw new Error('That player has no public games.');
      const r = await call<ImportReport>('import_pgn_text', { name: `lichess-${user.trim()}.pgn`, text });
      shell.setDb(r.database);
      shell.notify(`Imported ${r.games} games (${r.duplicates} already there).`, 'success');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return shell.db ? (
    <>
      <p className="lead">Bring a player's public Lichess games into your database to study them.</p>
      <div className="form-grid">
        <label>
          Lichess user name
          <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="DrNykterstein" />
        </label>
        <label>
          Latest
          <select value={max} onChange={(e) => setMax(Number(e.target.value))}>
            {[20, 100, 300, 1000].map((n) => (
              <option key={n} value={n}>
                {n} games
              </option>
            ))}
          </select>
        </label>
      </div>
      <p>
        <button className="button primary" onClick={bring} disabled={busy || !user.trim()}>
          {busy ? 'Fetching…' : `Import into ${shell.db.name}`}
        </button>
      </p>
      <p className="muted small">Games are read from lichess.org, which only receives the user name you type.</p>
    </>
  ) : (
    <p>
      <button className="button primary" onClick={shell.openDatabase}>
        Open a database first
      </button>
    </p>
  );
}
