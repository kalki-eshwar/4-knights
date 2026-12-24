// Lichess: play on lichess.org from the app (pairing, challenges, games with
// clocks), and bring a player's public games into the open database.
//
// Playing uses the Board API; the person signs in with Lichess, or pastes a
// personal token (see shell/lichessPlay.ts). Games played on the account are
// kept in a database called Lichess unless that is turned off in Settings.

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useFlip } from '../shell/useFlip';
import type { Shell } from '../App';
import { call } from '../api';
import { RIcon } from '../components/Art';
import { Board } from '../components/Board';
import { ExternalLink } from '../components/ExternalLink';
import { type GameAction, GameLayout, type PlayerSide } from '../components/GameLayout';
import { MoveList } from '../components/MoveList';
import { formatClock } from '../online';
import {
  abort as abortGame,
  pairable,
  PAIRING_RULE,
  AuthError,
  account as getAccount,
  acceptChallenge,
  cancelChallenge,
  challenge,
  declineChallenge,
  draw as answerDraw,
  exportGame,
  ongoing,
  type Ongoing,
  ongoingRow,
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
import { applyEvent, canMove, clockLeft, endText, isOver, type LiveGame, opensItself, resultOf, speedOf, turnOf, type LichessEvent } from '../shell/lichessGame';
import { archive, lastSynced, syncEnabled, syncGames } from '../shell/lichessSync';
import { usePref } from '../shell/prefs';
import type { Color, ImportReport, MoveJson, PlayResult, PositionJson } from '../types';

type Tab = 'play' | 'games';

export function Lichess({ shell, active }: { shell: Shell; active: boolean }) {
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
        <div className="lc-title">
          <span className="db-kind-icon big">
            <RIcon name="knight" size={34} />
          </span>
          <div>
            <h1>Lichess</h1>
            <p className="muted">Play on lichess.org from here, or bring a player's public games into your database.</p>
          </div>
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
      active={active}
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
    <div className="panel lc-connect">
      <div className="lc-connect-main">
        <h2>Sign in with Lichess</h2>
        <p className="muted">Sign in on lichess.org and allow 4Knights to play for you. Your password stays with Lichess; 4Knights never sees it.</p>
        {waiting ? (
          <div className="lichess-waiting">
            <span className="lc-spinner" aria-hidden />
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
      </div>
      <ul className="lc-perks">
        <li>
          <RIcon name="swords" size={22} />
          <span>Pair with players in bullet, blitz, rapid and classical, rated or casual.</span>
        </li>
        <li>
          <RIcon name="users" size={22} />
          <span>Challenge a friend by name, and answer challenges sent to you.</span>
        </li>
        <li>
          <RIcon name="database" size={22} />
          <span>Your games are kept in a database called Lichess (you can turn that off in Settings).</span>
        </li>
      </ul>
      <p className="muted small">You allow: play games, and send and read challenges. Take that back any time at lichess.org/account/oauth/app. Only standard chess is supported.</p>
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

type Speed = 'bullet' | 'blitz' | 'rapid' | 'classical';

/** The time controls offered, by speed. */
const GROUPS: { speed: Speed; label: string; controls: [number, number][] }[] = [
  { speed: 'rapid', label: 'Rapid', controls: [[10, 0], [10, 5], [15, 10]] },
  { speed: 'classical', label: 'Classical', controls: [[30, 0], [30, 20]] },
];
/** What a challenge to a person can use: blitz too, which Lichess does not pair for other programs. */
const CONTROLS: [number, number][] = [[3, 0], [3, 2], [5, 0], [5, 3], ...GROUPS.flatMap((g) => g.controls)];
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

function LichessPlay({ shell, active, token, account, header, onSignOut }: { shell: Shell; active: boolean; token: string; account: Account; header: ReactNode; onSignOut: () => void }) {
  const me = account.username;
  const [game, setGame] = useState<LiveGame | null>(null);
  const flipped = useFlip(active, game?.id);
  const { setGameOn } = shell;
  useEffect(() => {
    setGameOn('lichess', game !== null);
    return () => setGameOn('lichess', false);
  }, [game !== null, setGameOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const [view, setView] = useState<number | null>(null);
  const [pending, setPending] = useState<{ ply: number; uci: string } | null>(null);
  const [online, setOnline] = useState(false);
  const [incoming, setIncoming] = useState<Incoming[]>([]);
  const [seeking, setSeeking] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; to: string } | null>(null);
  const [games, setGames] = useState<Ongoing[]>([]);
  // The games Lichess says are going on, for changing between them during one.
  const [started, setStarted] = useState<Ongoing[]>([]);
  // Why the last thing asked of Lichess did not work, shown where it was asked.
  const [problem, setProblem] = useState('');
  const [streamProblem, setStreamProblem] = useState('');
  const [custom, setCustom] = useState({ minutes: 10, increment: 0 });
  const sync = usePref('lichessSync');
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState('');
  const shellRef = useRef(shell);
  shellRef.current = shell;
  const seekingRef = useRef<string | null>(null);
  const sentRef = useRef<{ id: string; to: string } | null>(null);
  seekingRef.current = seeking;
  sentRef.current = sent;
  const archived = useRef(new Set<string>());
  const [rated, setRated] = useState(false);
  const [color, setColor] = useState<Color | 'random'>('random');
  const [friend, setFriend] = useState('');
  const [friendControl, setFriendControl] = useState(2);
  const [now, setNow] = useState(() => performance.now());
  const gameRef = useRef<LiveGame | null>(null);
  const activeId = useRef('');
  /** Every game Lichess has said has started. */
  const announced = useRef(new Set<string>());
  /** The games going on before the last one was asked for. */
  const before = useRef<Set<string> | null>(null);
  const gameCtl = useRef<AbortController | null>(null);
  const seekCtl = useRef<AbortController | null>(null);
  gameRef.current = game;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const notifyError = useCallback((e: unknown) => {
    if ((e as Error).name === 'AbortError') return;
    setProblem((e as Error).message);
    shell.notify((e as Error).message, 'error');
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
            if (ctl.signal.aborted) return;
            if (e instanceof AuthError) {
              // This game cannot be shown, so it is not in the way of another.
              activeId.current = '';
              notifyError(e);
              return;
            }
          }
          // The stream ends when the game does, or when the connection drops.
          if (ctl.signal.aborted || (gameRef.current && isOver(gameRef.current.status))) return;
          await sleep(wait);
          wait = Math.min(wait * 2, 8000);
        }
      })();
    },
    [token, me, notifyError],
  );

  // Your account's events: games starting, challenges coming in.
  useEffect(() => {
    let stop = false;
    const ctl = new AbortController();
    const onEvent = (ev: LichessEvent) => {
      if (ev.type === 'gameStart') {
        const g = ongoingRow(ev.game ?? {});
        if (!g) return;
        setStarted((l) => [...l.filter((x) => x.id !== g.id), g]);
        // A challenge that is accepted becomes the game with the same id.
        setIncoming((l) => l.filter((x) => x.id !== g.id));
        const known = announced.current.has(g.id);
        announced.current.add(g.id);
        const playing = !!activeId.current && !(gameRef.current && isOver(gameRef.current.status));
        if (opensItself({ playing, announced: known, speed: g.speed })) openGame(g.id);
        else if (playing && !known && g.id !== activeId.current) shellRef.current.notify(`Your game against ${g.opponent} has started too. Open it from the list of your other games.`, 'info');
      } else if (ev.type === 'gameFinish') {
        const id = ongoingRow(ev.game ?? {})?.id;
        setStarted((l) => l.filter((x) => x.id !== id));
      } else if (ev.type === 'challenge' && ev.challenge && ev.challenge.direction !== 'out') {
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
            setStreamProblem('');
            // Lichess now sends every challenge and game that is still there.
            setIncoming([]);
            setStarted([]);
            wait = 1000;
          });
        } catch (e) {
          if (stop) return;
          if (e instanceof AuthError) {
            shell.notify((e as Error).message, 'error');
            onSignOut();
            return;
          }
          setStreamProblem((e as Error).message);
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

  // Your games in progress. This is also how a game that began while the
  // event stream was not connected is found, and how one left running (in the
  // app before it was closed, or on the website) is picked up again.
  const gameOpen = !!game;
  useEffect(() => {
    if (gameOpen) return;
    let stop = false;
    const look = async () => {
      try {
        const list = await ongoing(token);
        if (stop) return;
        setGames(list);
        // Asked for a game and one has begun that was not there before: go to it.
        const asked = !!(seekingRef.current || sentRef.current);
        const fresh = list.find((g) => before.current && !before.current.has(g.id) && g.speed !== 'correspondence');
        if (asked && fresh) openGame(fresh.id);
        else if (!asked || !before.current) before.current = new Set(list.map((g) => g.id));
      } catch (e) {
        if (!stop && e instanceof AuthError) onSignOut();
      }
    };
    void look();
    const t = window.setInterval(look, 4000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, gameOpen]);

  // The games of the account that were played elsewhere come into the Lichess database.
  useEffect(() => {
    if (!syncEnabled()) return;
    let live = true;
    syncGames(shellRef.current, me)
      .then((r) => {
        if (live && r && r.games > 0) shellRef.current.notify(`Saved ${r.games.toLocaleString()} of your Lichess games to the Lichess database.`, 'success');
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [me]);

  // A game of yours that has ended is kept in the Lichess database.
  const endedId = game && game.you && isOver(game.status) && game.status !== 'aborted' && game.status !== 'noStart' ? game.id : '';
  useEffect(() => {
    if (!endedId || archived.current.has(endedId) || !syncEnabled()) return;
    archived.current.add(endedId);
    void (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          // Lichess needs a moment to have the finished game.
          await sleep(attempt === 0 ? 1200 : 2500);
          const pgn = await exportGame(token, endedId);
          if (attempt < 2 && /\[Result "\*"\]/.test(pgn)) continue;
          const r = await archive(shellRef.current, pgn, `lichess-${endedId}.pgn`);
          if (r && r.games > 0) shellRef.current.notify('Saved to the Lichess database.', 'success');
          return;
        } catch (e) {
          if (attempt === 2) shellRef.current.notify(`Could not save the game to the Lichess database: ${(e as Error).message}`, 'error');
        }
      }
    })();
  }, [endedId, token]);

  // The clocks of a game in progress.
  const running = !!game && !isOver(game.status);
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(t);
  }, [running]);

  // A move from lichess replaces the one shown at once.
  useEffect(() => setPending(null), [game?.moves.length]);

  const sending = !!game && !!pending && !isOver(game.status) && pending.ply === game.moves.length;
  const ucis = game ? (sending ? [...game.moves, pending.uci] : game.moves) : [];
  const replay = useReplay(game?.startFen ?? '', ucis);

  function startSeek(minutes: number, increment: number) {
    seekCtl.current?.abort();
    const ctl = new AbortController();
    seekCtl.current = ctl;
    setProblem('');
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
    setProblem('');
    try {
      const id = await challenge(token, friend, { minutes, increment, rated, color });
      setSent({ id, to: friend.trim() });
      shell.notify(`Challenge sent to ${friend.trim()}. The game starts when they accept.`, 'success');
    } catch (e) {
      notifyError(e);
    }
  }

  /** Accepts or declines a challenge, which is then no longer waiting. */
  const answer = (send: (token: string, id: string) => Promise<void>, id: string) =>
    void send(token, id)
      .then(() => setIncoming((l) => l.filter((c) => c.id !== id)))
      .catch(notifyError);

  // ---------- The game ----------
  if (game) {
    const total = replay.moves.length;
    const shownPly = Math.min(view ?? total, total);
    const live = shownPly === total;
    const over = isOver(game.status);
    const orientation: Color = (game.you === 'b') === flipped ? 'w' : 'b';
    const shownFen = shownPly === 0 ? game.startFen : replay.moves[shownPly - 1].fen;
    const myTurn =
      live &&
      canMove(
        game,
        replay.moves.map((m) => m.uci),
        sending,
      );
    const last = shownPly > 0 ? replay.moves[shownPly - 1] : null;
    const result = over ? resultOf(game) : null;
    const shownResult = result === '1/2-1/2' ? '½-½' : result;
    const others = started.filter((g) => g.id !== game.id);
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
      if (!g || !myTurn || pendingRef.current) return;
      pendingRef.current = { ply: g.moves.length, uci };
      setPending(pendingRef.current);
      try {
        await playMove(token, g.id, uci);
      } catch (e) {
        if (activeId.current === g.id) setPending(null);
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
      const played = { own: true, orientation, startFen: game.startFen, moves: replay.moves, title: `${game.white.name} – ${game.black.name} (${shownResult ?? '*'})` };
      actions = [
        ...(over ? [{ id: 'review', label: 'Review', icon: 'search' as const, text: true, primary: true, disabled: total === 0, onClick: () => shell.reviewGame(played) }] : []),
        { id: 'analyse', label: 'Analyse', icon: 'board', text: true, primary: !over, disabled: total === 0, onClick: () => shell.openInAnalysis(played) },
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
              {game.speed === 'correspondence' && !over && game.you && (
                <button className="link small" onClick={backToLobby}>
                  Back to the lobby
                </button>
              )}
              {others.length > 0 && (
                <div className="lc-other-games" role="group" aria-label="Your other games in progress">
                  <strong>Your other games</strong>
                  {others.map((g) => (
                    <div key={g.id} className="lc-game-row">
                      <span>
                        {g.opponent} {g.rating ? `(${g.rating})` : ''} · {cap(g.speed || 'game')}
                      </span>
                      <button className="button small" onClick={() => openGame(g.id)}>
                        Open
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          }
        />
      </div>
    );
  }

  // ---------- The lobby ----------
  const cleanMinutes = Math.max(1, Math.min(180, Math.round(custom.minutes) || 1));
  const cleanIncrement = Math.max(0, Math.min(180, Math.round(custom.increment) || 0));
  const mine = shell.known.find((d) => d.kind === 'lichess');
  const synced = lastSynced(me);
  async function syncNow() {
    setSyncing(true);
    setSyncNote('');
    try {
      const r = await syncGames(shell, me);
      setSyncNote(r ? `${r.games.toLocaleString()} new ${r.games === 1 ? 'game' : 'games'} saved.` : 'Nothing new to save.');
    } catch (e) {
      setSyncNote((e as Error).message);
    } finally {
      setSyncing(false);
    }
  }
  const status = online ? { text: 'Connected to Lichess', good: true } : streamProblem ? { text: streamProblem, good: false } : { text: 'Connecting to Lichess…', good: false };

  return (
    <div className="page lc-page">
      {header}
      <div className="lc-layout">
        <section className="lc-main" aria-label="Play">
          {seeking ? (
            <div className="panel lc-seeking" role="status">
              <span className="lc-spinner big" aria-hidden />
              <div className="lc-seeking-text">
                <strong>Looking for an opponent…</strong>
                <span className="muted">{seeking}</span>
                <span className="muted small">The game opens by itself as soon as someone takes it.</span>
              </div>
              <button className="button" onClick={() => seekCtl.current?.abort()}>
                Cancel
              </button>
            </div>
          ) : (
            <div className="panel lc-play">
              <div className="lc-options">
                <div className="lc-option">
                  <span className="lc-option-label">Mode</span>
                  <div className="segmented" role="radiogroup" aria-label="Rated or casual">
                    {([false, true] as const).map((r) => (
                      <button key={String(r)} role="radio" aria-checked={rated === r} className={rated === r ? 'active' : ''} onClick={() => setRated(r)}>
                        {r ? 'Rated' : 'Casual'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="lc-option">
                  <span className="lc-option-label">You play</span>
                  <div className="lc-colors" role="radiogroup" aria-label="Colour">
                    {(
                      [
                        ['w', 'White'],
                        ['random', 'Either'],
                        ['b', 'Black'],
                      ] as const
                    ).map(([c, text]) => (
                      <button key={c} role="radio" aria-checked={color === c} className={`lc-color ${color === c ? 'active' : ''}`} onClick={() => setColor(c)} title={text}>
                        <span className={`lc-swatch ${c}`} aria-hidden />
                        <span>{text}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {GROUPS.map((g) => (
                <div key={g.speed} className="lc-speed">
                  <div className="lc-speed-head">
                    <strong>{g.label}</strong>
                    {account.ratings[g.speed] !== null && <span className="muted small">your rating {account.ratings[g.speed]}</span>}
                  </div>
                  <div className="lc-tiles">
                    {g.controls.map((c) => (
                      <button key={label(c)} className="lc-tile" onClick={() => startSeek(c[0], c[1])}>
                        <strong>{label(c)}</strong>
                        <span className="muted small">{rated ? 'Rated' : 'Casual'}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              <form
                className="lc-custom"
                onSubmit={(e) => {
                  e.preventDefault();
                  startSeek(cleanMinutes, cleanIncrement);
                }}
              >
                <strong>Your own time</strong>
                <label>
                  <span className="muted small">Minutes</span>
                  <input type="number" min={1} max={180} value={custom.minutes} onChange={(e) => setCustom({ ...custom, minutes: Number(e.target.value) })} />
                </label>
                <label>
                  <span className="muted small">Increment (seconds)</span>
                  <input type="number" min={0} max={180} value={custom.increment} onChange={(e) => setCustom({ ...custom, increment: Number(e.target.value) })} />
                </label>
                <button className="button primary" type="submit" disabled={!pairable(cleanMinutes, cleanIncrement)} title={pairable(cleanMinutes, cleanIncrement) ? undefined : PAIRING_RULE}>
                  Play {cleanMinutes}+{cleanIncrement}
                </button>
              </form>
              <p className="muted small lc-rule">
                Lichess lets other programs pair rapid and classical games only. Bullet and blitz are played on lichess.org; for a blitz game here, challenge a person.
              </p>
            </div>
          )}

          {problem && (
            <p className="form-error lc-problem" role="alert">
              {problem}
            </p>
          )}

          {games.length > 0 && (
            <div className="panel lc-games">
              <div className="panel-head">
                <strong>Your games in progress</strong>
              </div>
              {games.map((g) => (
                <div key={g.id} className="lc-game-row">
                  <span>
                    <strong>{g.opponent}</strong> {g.rating ? `(${g.rating})` : ''} · {cap(g.speed || 'game')} · {g.rated ? 'Rated' : 'Casual'} · you are {g.color === 'w' ? 'White' : 'Black'}
                    {g.myTurn && <span className="tag good"> your move</span>}
                  </span>
                  <button className="button primary" onClick={() => openGame(g.id)}>
                    Open
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <aside className="lc-side">
          <div className="panel lc-profile">
            <div className="lc-profile-head">
              <span className="lc-avatar" aria-hidden>
                {me.slice(0, 1).toUpperCase()}
              </span>
              <div>
                <strong>
                  {account.title ? <span className="tag">{account.title}</span> : null} {me}
                </strong>
                <span className={`lc-status ${status.good ? 'good' : ''}`} title={status.text}>
                  <span className="lc-dot" aria-hidden /> {status.text}
                </span>
              </div>
            </div>
            <dl className="lc-ratings">
              {(['bullet', 'blitz', 'rapid', 'classical'] as const).map((k) => (
                <div key={k}>
                  <dt>{cap(k)}</dt>
                  <dd>{account.ratings[k] ?? '–'}</dd>
                </div>
              ))}
            </dl>
            <div className="lc-profile-actions">
              <ExternalLink className="button ghost small" href={`https://lichess.org/@/${encodeURIComponent(me)}`}>
                My profile
              </ExternalLink>
              <button className="button ghost small" onClick={onSignOut}>
                Sign out
              </button>
            </div>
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
              <button className="button primary" type="submit" disabled={!friend.trim()}>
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
            <p className="muted small">Uses the mode and colour chosen under Play.</p>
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
                    <button className="button primary" disabled={!c.standard} onClick={() => answer(acceptChallenge, c.id)}>
                      Accept
                    </button>
                    <button className="button ghost" onClick={() => answer(declineChallenge, c.id)}>
                      Decline
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="panel lc-sync">
            <div className="panel-head">
              <strong>Lichess database</strong>
              <span className={`tag ${sync ? 'good' : ''}`}>{sync ? 'Sync on' : 'Sync off'}</span>
            </div>
            <p className="muted small">
              {sync
                ? mine
                  ? `${mine.games.toLocaleString()} games saved. New games you play are added when they end.`
                  : 'Your games are saved to a database called Lichess when they end.'
                : 'Your games are not being saved. Turn Lichess sync on in Settings to keep them.'}
              {sync && synced ? ` Last synced ${new Date(synced).toLocaleDateString()}.` : ''}
            </p>
            <div className="lc-profile-actions">
              <button className="button small" onClick={() => void syncNow()} disabled={!sync || syncing} title="Save the games you played on Lichess that are not in the database yet">
                {syncing ? 'Syncing…' : 'Sync now'}
              </button>
              {mine && (
                <button className="button ghost small" onClick={() => shell.openDatabaseTab(mine.path)}>
                  Open it
                </button>
              )}
              <button className="button ghost small" onClick={() => shell.go('settings')}>
                Settings
              </button>
            </div>
            {syncNote && (
              <p className="muted small" role="status">
                {syncNote}
              </p>
            )}
          </div>
        </aside>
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
      const r = await call<ImportReport>('import_pgn_text', { name: `lichess-${user.trim()}.pgn`, text, into: shell.db?.path });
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
