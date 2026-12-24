// Online: play people on the 4Knights server. A lobby of open seeks,
// challenges by name and games to watch; then a live game whose moves,
// clocks and result the server decides. The connection stays open while
// other screens are in use, so a challenge or a started game can call the
// player back here.

import { AccountForm } from '../components/AccountForm';
import { tapOnce } from '../shell/tapOnce';
import { ACCOUNT_CHANGED, sessionEnded, useAccount } from '../shell/cloud/account';
import { CloudServer, serviceOf } from '../shell/cloud/server';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { restartHeard, restartNow, welcomed } from '../shell/restart';
import { useFlip } from '../shell/useFlip';
import type { Shell } from '../App';
import { call } from '../api';
import { storageGet, storageSet, turnOf } from '../chess';
import { Board } from '../components/Board';
import { Icon } from '../components/Icon';
import { MoveList } from '../components/MoveList';
import { type GameAction, GameLayout, type PlayerSide } from '../components/GameLayout';
import { usePopupGuard } from '../components/tapGuard';
import { endingFromServer, endingText } from '../game/ending';
import {
  CATEGORY_NAME,
  type ChallengeInfo,
  type ChatLine,
  type ClientMsg,
  type ClockState,
  type ColorChoice,
  type ConnectionStatus,
  PRESET_SERVER,
  type GameState,
  loadToken,
  type Lobby,
  normaliseServer,
  OnlineConnection,
  type PlayerInfo,
  type RatingChange,
  ratingLabel,
  saveToken,
  type ServerMsg,
  type Side,
  TIME_CONTROLS,
  type TimeControl,
  timeLabel,
  categoryOf,
  type UserInfo,
} from '../online';
import { changedLobby } from '../shell/lobby';
import { gameLink, onlineLink } from '../shell/links';
import { lineOfOnlineGame } from '../shell/onlineGame';
import { onlineAsk, useAsked } from '../shell/onlineAsk';
import { buildPgn } from '../shell/pgn';
import { serverToUse } from '../shell/server';
import type { Color, MoveJson, PlayResult, PositionJson } from '../types';

interface LiveView {
  id: string;
  white: PlayerInfo;
  black: PlayerInfo;
  time: TimeControl;
  rated: boolean;
  initialFen: string;
  moves: MoveJson[];
  fen: string;
  clock: ClockState;
  /** performance.now() when `clock` arrived. */
  clockAt: number;
  firstMoveDeadline: number | null;
  status: 'started' | 'ended';
  result: string | null;
  reason: string | null;
  drawOffer: Side | null;
  you: Side | null;
  chat: ChatLine[];
  ratings: RatingChange | null;
}

interface Setup {
  time: string;
  rated: boolean;
  color: ColorChoice;
}

type AuthMode = 'guest' | 'login' | 'register';

const FIRST_MOVE_MS = 30000;

function fromState(g: GameState): LiveView {
  const now = performance.now();
  return {
    id: g.id,
    white: g.white,
    black: g.black,
    time: g.time,
    rated: g.rated,
    initialFen: g.initial_fen,
    moves: g.moves.map((uci, i) => ({ uci, san: g.sans[i], fen: g.fens[i] })),
    fen: g.fen,
    clock: g.clock,
    clockAt: now,
    firstMoveDeadline: g.first_move_ms === null ? null : now + g.first_move_ms,
    status: g.status,
    result: g.result,
    reason: g.reason,
    drawOffer: g.draw_offer,
    you: g.you,
    chat: g.chat,
    ratings: g.ratings,
  };
}

/** Identifies a challenge across reconnects. Ids alone start again from 1
 *  when the server restarts. */
const challengeKey = (c: ChallengeInfo) => `${c.id}|${c.from}|${c.to}`;

const NO_LOBBY: Lobby = { seeks: [], games: [], online: 0 };

const sideColor = (s: Side): Color => (s === 'white' ? 'w' : 'b');
const colorSide = (c: Color): Side => (c === 'w' ? 'white' : 'black');
const other = (s: Side): Side => (s === 'white' ? 'black' : 'white');

export function Online({ shell, active }: { shell: Shell; active: boolean }) {
  const [server, setServer] = useState(() => serverToUse(storageGet<string | null>('sq.online.server', null), PRESET_SERVER));
  const [serverDraft, setServerDraft] = useState(server);
  const [status, setStatus] = useState<{ state: ConnectionStatus; retryIn?: number }>({ state: 'offline' });
  const [user, setUser] = useState<UserInfo | null>(null);
  const [lobby, setLobby] = useState<Lobby>(NO_LOBBY);
  const [challenges, setChallengeList] = useState<ChallengeInfo[]>([]);
  const [game, setGameState] = useState<LiveView | null>(null);
  const flipped = useFlip(active, game?.id);
  const { setGameOn } = shell;
  useEffect(() => setGameOn('online', game !== null), [game !== null, setGameOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [pending, setPending] = useState<{ ply: number; fen: string; uci: string } | null>(null);
  // Each stored field is checked: a partial or old value must not send a
  // seek with no colour.
  const [setup, setSetup] = useState<Setup>(() => {
    const d: Setup = { time: '3+2', rated: false, color: 'random' };
    const s = storageGet<Partial<Setup>>('sq.online.setup', d);
    return {
      time: typeof s.time === 'string' ? s.time : d.time,
      rated: typeof s.rated === 'boolean' ? s.rated : d.rated,
      color: s.color === 'white' || s.color === 'black' || s.color === 'random' ? s.color : d.color,
    };
  });
  const [auth, setAuth] = useState<{ mode: AuthMode; name: string; password: string }>({
    mode: 'guest',
    name: '',
    password: '',
  });
  const [waiting, setWaiting] = useState(false);
  const account = useAccount();
  /** Whether the server's accounts are the ones with cloud storage; older servers have accounts of their own. */
  const [modern, setModern] = useState(server === PRESET_SERVER);
  useEffect(() => {
    if (status.state !== 'online') return;
    let on = true;
    new CloudServer(serviceOf(server)).about().then(
      (a) => on && setModern(!!a.cloud),
      () => on && setModern(server === PRESET_SERVER),
    );
    return () => void (on = false);
  }, [server, status.state]);
  const [challengeName, setChallengeName] = useState('');
  const [chatDraft, setChatDraft] = useState('');
  /** Move shown on the board while looking back (null: the live position). */
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [, setTick] = useState(0);

  // Messages can arrive faster than React renders, so the latest values
  // live in refs as well as state.
  const gameRef = useRef<LiveView | null>(null);
  const userRef = useRef<UserInfo | null>(null);
  const challengesRef = useRef<ChallengeInfo[]>([]);
  /** The server the connection is for; its token is the only one sent. */
  const serverRef = useRef(server);
  const [savedToken] = useState(() => loadToken(server));
  const tokenRef = useRef<string | null>(savedToken);
  const connRef = useRef<OnlineConnection | null>(null);
  /** Challenges already announced (by `challengeKey`), so the list the
   *  server sends again after a reconnect does not repeat them. Cleared
   *  when someone else signs in or the server changes. */
  const knownChallenges = useRef(new Set<string>());
  /** Whose challenges `knownChallenges` holds. */
  const knownFor = useRef<string | null>(null);
  /** Bumped by every move attempt and every server error, so a late local
   *  answer cannot bring back a move the server refused. */
  const moveAttempt = useRef(0);
  const [rematchSent, setRematchSent] = useState<string | null>(null);
  const shellRef = useRef(shell);
  shellRef.current = shell;

  const setGame = useCallback((g: LiveView | null) => {
    gameRef.current = g;
    setGameState(g);
  }, []);

  const setChallenges = useCallback((cs: ChallengeInfo[]) => {
    challengesRef.current = cs;
    setChallengeList(cs);
  }, []);

  /** Forgets who was signed in: after signing out, an ended session or a
   *  change of server. A game of theirs goes too: it can no longer be
   *  played from here. So does the lobby, which the server only keeps up
   *  to date for connections that are signed in. */
  const forgetUser = useCallback(() => {
    userRef.current = null;
    setUser(null);
    setLobby(NO_LOBBY);
    knownChallenges.current.clear();
    knownFor.current = null;
    setChallenges([]);
    setRematchSent(null);
    if (gameRef.current?.you) setGame(null);
  }, [setChallenges, setGame]);

  const repeated = useRef(tapOnce());
  const send = useCallback((msg: ClientMsg): boolean => {
    if (repeated.current(msg, performance.now()) || connRef.current?.send(msg)) return true;
    // It never went out: the next tap is not a repetition.
    repeated.current = tapOnce();
    shellRef.current.notify('Not connected to the server.', 'error');
    return false;
  }, []);

  const onMessage = useCallback(
    (m: ServerMsg) => {
      const notify = shellRef.current.notify;
      const g = gameRef.current;
      const now = performance.now();
      switch (m.t) {
        case 'welcome':
          welcomed();
          break;
        case 'restart':
          restartHeard(m.in_seconds);
          break;
        case 'session':
          // Someone else now: what was announced to the last one is news.
          if (knownFor.current !== m.user.name) {
            knownChallenges.current.clear();
            knownFor.current = m.user.name;
          }
          userRef.current = m.user;
          setUser(m.user);
          tokenRef.current = m.token;
          saveToken(serverRef.current, m.token);
          setWaiting(false);
          // The server sends the current challenges again.
          setChallenges([]);
          // After a reconnect, catch up on the game on screen: it may have
          // moved on, or ended, while we were away.
          if (g && g.status === 'started') send({ t: 'watch', game: g.id });
          break;
        case 'logged_out':
          tokenRef.current = null;
          saveToken(serverRef.current, null);
          forgetUser();
          break;
        case 'lobby':
          setLobby({ seeks: m.seeks, games: m.games, online: m.online });
          break;
        case 'lobby_changes':
          setLobby((l) => changedLobby(l, m, userRef.current?.name));
          break;
        case 'challenge': {
          const c = m.challenge;
          setChallenges([...challengesRef.current.filter((x) => x.id !== c.id), c]);
          const key = challengeKey(c);
          const known = knownChallenges.current.has(key);
          knownChallenges.current.add(key);
          if (!known && c.to === userRef.current?.name) {
            notify(
              c.rematch_of
                ? `${c.from} wants a rematch.`
                : `${c.from} challenges you to ${c.rated ? 'a rated' : 'a casual'} ${timeLabel(c.time)} game.`,
            );
          }
          break;
        }
        case 'challenge_gone': {
          // Read from the ref, not inside a state updater: React may run
          // an updater twice, and the notice would show twice.
          const c = challengesRef.current.find((x) => x.id === m.id);
          if (!c) break;
          knownChallenges.current.delete(challengeKey(c));
          setChallenges(challengesRef.current.filter((x) => x.id !== m.id));
          if (c.from === userRef.current?.name && m.reason !== 'accepted') {
            // A declined or withdrawn rematch can be asked for again.
            if (c.rematch_of) setRematchSent(null);
            notify(
              c.rematch_of && m.reason === 'declined'
                ? `${c.to} declined the rematch.`
                : `${c.to} ${m.reason === 'declined' ? 'declined your challenge' : `is unavailable (${m.reason})`}.`,
            );
          }
          break;
        }
        case 'game': {
          const view = fromState(m.game);
          // Only a new game of yours may replace a game you are playing.
          // Anything else (a game you asked to watch, an old result the
          // server sends after a reconnect) must not cover it. An old
          // result does not cover a game being watched either.
          const oldResult = !!view.you && view.status === 'ended';
          if (
            g &&
            g.status === 'started' &&
            view.id !== g.id &&
            (oldResult || (g.you && !(view.you && view.status === 'started')))
          ) {
            if (oldResult) {
              const e = endingFromServer(view.result, view.reason, view.fen);
              notify(`Your earlier game: ${e ? endingText(e, { w: view.white.name, b: view.black.name }) : 'it has ended'}.`);
            }
            break;
          }
          // Leaving a game we were only watching: stop its moves coming.
          if (g && !g.you && g.status === 'started' && g.id !== view.id) send({ t: 'unwatch', game: g.id });
          setGame(view);
          setPending(null);
          if (view.you && view.status === 'started' && g?.id !== view.id) {
            shellRef.current.go('online');
            const opponent = view.you === 'white' ? view.black : view.white;
            notify(`Game on against ${opponent.name}. You have ${view.you}.`, 'success');
          }
          break;
        }
        case 'moved': {
          if (!g || g.id !== m.game) break;
          if (m.ply !== g.moves.length + 1) {
            // Missed something: ask for the whole game again.
            send({ t: 'watch', game: g.id });
            break;
          }
          setGame({
            ...g,
            moves: [...g.moves, { uci: m.uci, san: m.san, fen: m.fen }],
            fen: m.fen,
            clock: m.clock,
            clockAt: now,
            drawOffer: m.draw_offer,
            firstMoveDeadline: m.ply < 2 ? now + FIRST_MOVE_MS : null,
          });
          setPending(null);
          break;
        }
        case 'draw_offer':
          if (g?.id === m.game) {
            setGame({ ...g, drawOffer: m.by });
            if (g.you && m.by !== g.you) notify(`${g[m.by].name} offers a draw.`);
          }
          break;
        case 'draw_declined':
          if (g?.id === m.game) {
            setGame({ ...g, drawOffer: null });
            if (g.you) notify('Draw offer declined.');
          }
          break;
        case 'ended':
          if (g?.id === m.game) {
            setGame({
              ...g,
              status: 'ended',
              result: m.result,
              // Ended by the server, which says so itself.
              reason: m.result === '*' && restartNow() ? 'restart' : m.reason,
              clock: m.clock,
              clockAt: now,
              ratings: m.ratings,
              drawOffer: null,
              firstMoveDeadline: null,
            });
            setPending(null);
          }
          break;
        case 'chat':
          if (g?.id === m.game) setGame({ ...g, chat: [...g.chat, m.line] });
          break;
        case 'error':
          setWaiting(false);
          moveAttempt.current++;
          setPending(null);
          setRematchSent(null);
          if (m.message.startsWith('Your session has ended')) {
            // The saved sign-in is gone (it expired, or the server forgot
            // a guest): stop showing a signed-in player the server does
            // not know, so the sign-in form comes back.
            if (tokenRef.current) sessionEnded(tokenRef.current);
            tokenRef.current = null;
            saveToken(serverRef.current, null);
            forgetUser();
          }
          if (m.message === 'That game is not being played now.' && g && g.status === 'started') {
            // Asked to catch up on a game the server has already let go.
            setGame(null);
            notify(g.you ? 'That game ended while you were away.' : 'That game has finished.', 'error');
            break;
          }
          notify(m.message, 'error');
          break;
        default:
          break;
      }
    },
    [send, setGame, setChallenges, forgetUser],
  );

  // One connection for the life of the app.
  useEffect(() => {
    const conn = new OnlineConnection({
      onMessage: (m) => onMessage(m),
      onStatus: (state, retryIn) => {
        setStatus({ state, retryIn });
        // A sign-in sent on a socket that has gone will never be answered;
        // the button must not stay disabled waiting for it.
        if (state !== 'online') setWaiting(false);
      },
      onOpen: () => {
        if (tokenRef.current) {
          setWaiting(true);
          conn.send({ t: 'resume', token: tokenRef.current });
        }
      },
    });
    connRef.current = conn;
    // The built-in server connects by itself, until the user disconnects.
    if (storageGet<boolean>('sq.online.auto', PRESET_SERVER !== null)) conn.open(server);
    return () => conn.close();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Signing in to or out of the account does the same here.
  useEffect(() => {
    const follow = () => {
      const token = loadToken(serverRef.current);
      if (token === tokenRef.current) return;
      tokenRef.current = token;
      if (token) {
        if (connRef.current?.send({ t: 'resume', token })) setWaiting(true);
      } else if (userRef.current && !userRef.current.guest) {
        connRef.current?.send({ t: 'logout' });
        forgetUser();
      }
    };
    window.addEventListener(ACCOUNT_CHANGED, follow);
    return () => window.removeEventListener(ACCOUNT_CHANGED, follow);
  }, [forgetUser]);

  function connect(address = serverDraft) {
    let url: string;
    try {
      url = normaliseServer(address);
    } catch (e) {
      shell.notify((e as Error).message || 'That is not a server address.', 'error');
      return;
    }
    if (url !== serverRef.current) {
      // Another server: nothing from the last one applies here, and its
      // sign-in must not be sent to this one.
      forgetUser();
      setGame(null);
      tokenRef.current = loadToken(url);
    }
    serverRef.current = url;
    setServer(url);
    setServerDraft(url);
    // The built-in server is not stored, so that a new address in a later version is used.
    storageSet('sq.online.server', url === PRESET_SERVER ? null : url);
    storageSet('sq.online.auto', true);
    connRef.current?.open(url);
  }

  // What another screen asked for: watching a game, or challenging somebody.
  const asked = useAsked(onlineAsk);
  const nameField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!asked) return;
    if (status.state === 'offline' && !status.retryIn) return connect(server);
    if (status.state !== 'online') return;
    const g = gameRef.current;
    if (g?.you && g.status === 'started') {
      onlineAsk.take();
      shell.notify('Finish your game first.');
    } else if ('watch' in asked) {
      onlineAsk.take();
      send({ t: 'watch', game: asked.watch });
    } else if (user) {
      onlineAsk.take();
      setGame(null);
      setChallengeName(asked.challenge);
      window.setTimeout(() => {
        nameField.current?.scrollIntoView({ block: 'center' });
        nameField.current?.focus();
      }, 50);
    }
  }, [asked, status, user]); // eslint-disable-line react-hooks/exhaustive-deps

  function disconnect() {
    storageSet('sq.online.auto', false);
    connRef.current?.close();
    userRef.current = null;
    setUser(null);
    setChallenges([]);
    setLobby(NO_LOBBY);
    if (gameRef.current?.status !== 'started' || !gameRef.current.you) setGame(null);
  }

  function signIn() {
    const sent =
      modern || auth.mode === 'guest' ? send({ t: 'guest' }) : send({ t: auth.mode, name: auth.name, password: auth.password });
    if (!sent) return;
    setWaiting(true);
    setAuth((a) => ({ ...a, password: '' }));
  }

  // Clocks and the first-move countdown tick locally between messages.
  const ticking = !!game && game.status === 'started' && (game.clock.running !== null || game.firstMoveDeadline !== null);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setTick((t) => t + 1), 100);
    return () => clearInterval(timer);
  }, [ticking]);

  // A game opening (or closing) starts at the top of the screen. The
  // scrolling element is this screen's section, not `.main`.
  const rootRef = useRef<HTMLDivElement>(null);
  const gameId = game?.id ?? null;
  useEffect(() => {
    rootRef.current?.closest('.module')?.scrollTo({ top: 0 });
  }, [gameId]);

  // A new move, or another game, brings the board back to the live position.
  const moveCount = game?.moves.length ?? 0;
  useEffect(() => setViewPly(null), [gameId, moveCount]);

  // Arrow keys step through the moves.
  useEffect(() => {
    if (!active || gameId === null) return;
    const onKey = (e: KeyboardEvent) => {
      // Not while typing (the chat), or in a dialog such as the board picker.
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || t.closest('[role="dialog"]'))) return;
      const n = gameRef.current?.moves.length ?? 0;
      const at = viewPly ?? n;
      const go = (ply: number) => {
        const p = Math.max(0, Math.min(n, ply));
        setViewPly(p === n ? null : p);
      };
      if (e.key === 'ArrowLeft') go(at - 1);
      else if (e.key === 'ArrowRight') go(at + 1);
      else if (e.key === 'ArrowUp' || e.key === 'Home') go(0);
      else if (e.key === 'ArrowDown' || e.key === 'End') go(n);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, gameId, viewPly]);

  // Legal moves and check for the position on the board.
  const shownFen = pending?.fen ?? game?.fen ?? null;
  useEffect(() => {
    if (!shownFen) {
      setPosition(null);
      return;
    }
    let live = true;
    call<PositionJson>('position', { fen: shownFen })
      .then((p) => live && setPosition(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [shownFen]);

  const connected = status.state === 'online';
  const myTurn =
    connected &&
    !!game &&
    game.status === 'started' &&
    !!game.you &&
    !pending &&
    turnOf(game.fen) === sideColor(game.you);

  /** Shows the move at once, then sends it. If it cannot be sent, the
   *  board goes back; if the server refuses it, the error clears it. */
  async function userMove(uci: string) {
    const g = gameRef.current;
    if (!g || !myTurn) return;
    const ply = g.moves.length;
    const attempt = ++moveAttempt.current;
    let shown: { ply: number; fen: string; uci: string };
    try {
      const r = await call<PlayResult>('play', { fen: g.fen, uci });
      shown = { ply, fen: r.position.fen, uci: r.uci };
    } catch (e) {
      shell.notify((e as Error).message, 'error');
      return;
    }
    const now = gameRef.current;
    if (attempt !== moveAttempt.current || !now || now.id !== g.id || now.moves.length !== ply) return;
    setPending(shown);
    if (!send({ t: 'move', game: g.id, uci: shown.uci, ply })) setPending(null);
  }

  function sendChat(e: FormEvent) {
    e.preventDefault();
    const g = gameRef.current;
    if (!g || !chatDraft.trim()) return;
    // Kept if it could not be sent, to send again once reconnected.
    if (send({ t: 'chat', game: g.id, text: chatDraft })) setChatDraft('');
  }

  const tc = TIME_CONTROLS.find((t) => timeLabel(t) === setup.time) ?? TIME_CONTROLS[3];
  useEffect(() => storageSet('sq.online.setup', setup), [setup]);

  const remaining = (g: LiveView, side: Side) => {
    const base = g.clock[side];
    if (g.status !== 'started' || g.clock.running !== side) return base;
    return Math.max(0, base - (performance.now() - g.clockAt));
  };

  // ---------- Live game ----------
  if (game) {
    const orientation: Color = (game.you === 'black') === flipped ? 'w' : 'b';
    const topSide: Side = orientation === 'w' ? 'black' : 'white';
    const bottomSide: Side = other(topSide);
    const turn = colorSide(turnOf(game.fen));
    const total = game.moves.length;
    const live = viewPly === null || viewPly >= total;
    const shownPly = live ? total : viewPly;
    const boardFen = live
      ? (shownFen ?? game.fen)
      : shownPly === 0
        ? game.initialFen
        : game.moves[shownPly - 1].fen;
    const lastUci = live ? (pending?.uci ?? game.moves[total - 1]?.uci) : game.moves[shownPly - 1]?.uci;
    const last = lastUci ? { from: lastUci.slice(0, 2), to: lastUci.slice(2, 4) } : null;
    const opponent = game.you ? game[other(game.you)] : null;
    const rematch = challenges.find((c) => c.rematch_of === game.id);
    const firstMoveLeft =
      game.status === 'started' && game.firstMoveDeadline !== null
        ? Math.max(0, Math.ceil((game.firstMoveDeadline - performance.now()) / 1000))
        : null;
    // The final position tells who ran out of time in a draw on time.
    const ending = game.status === 'ended' && game.reason !== 'restart' ? endingFromServer(game.result, game.reason, game.fen) : null;
    const goTo = (ply: number) => {
      const p = Math.max(0, Math.min(total, ply));
      setViewPly(p === total ? null : p);
    };

    const playerSide = (s: Side): PlayerSide => {
      const p = game[s];
      // A server that leaves these out (null or missing) shows no rating
      // rather than "undefined".
      const diff = game.ratings ? (s === 'white' ? game.ratings.white_diff : game.ratings.black_diff) : null;
      return {
        color: sideColor(s),
        name: p.name,
        rating:
          typeof p.rating === 'number' ? (
            <>
              {ratingLabel(p.rating, p.provisional)}
              {typeof diff === 'number' && (
                <span className={`rating-diff ${diff >= 0 ? 'up' : 'down'}`}>
                  {diff >= 0 ? '+' : ''}
                  {diff}
                </span>
              )}
            </>
          ) : undefined,
        you: game.you === s,
        clock: { ms: remaining(game, s), running: game.status === 'started' && game.clock.running === s },
      };
    };

    const boardStyle: GameAction = {
      id: 'board-style',
      label: 'Board style',
      icon: 'palette',
      onClick: shell.openBoardSettings,
    };
    const share: GameAction = {
      id: 'share',
      label: 'Share',
      icon: 'link',
      onClick: () => {
        const site = serviceOf(server);
        const kept = game.status === 'started' || game.result !== '*';
        const line = lineOfOnlineGame({ ...game, ended: null });
        shell.shareLink(`${game.white.name} – ${game.black.name}`, [
          kept
            ? { id: 'online', label: 'The game', about: game.status === 'started' ? 'Whoever opens the link can watch the game, and look at it when it is over.' : 'Whoever opens the link can play through the game.', make: async () => ({ link: onlineLink(site, game.id) }) }
            : // The server keeps no aborted games: the moves go into the link.
              { id: 'game', label: 'The game', about: 'Whoever opens the link can play through the moves.', make: () => { const pgn = buildPgn(line); return gameLink(site, pgn, pgn, null); } },
        ]);
      },
    };
    const backToLobby: GameAction = {
      id: 'lobby',
      label: 'Back to lobby',
      text: true,
      onClick: () => setGame(null),
    };
    const played = { own: true, orientation, startFen: game.initialFen, moves: game.moves, title: `${game.white.name} – ${game.black.name} (${game.result ?? '*'})` };
    const analyse: GameAction = {
      id: 'analyse',
      label: 'Analyse',
      icon: 'board',
      text: true,
      disabled: total === 0,
      onClick: () => shell.openInAnalysis(played),
    };
    const toReview: GameAction = { id: 'review', label: 'Review', icon: 'search', text: true, primary: true, disabled: total === 0, onClick: () => shell.reviewGame(played) };

    let actions: GameAction[];
    if (game.status === 'started' && game.you) {
      actions = [];
      if (total < 2) {
        actions.push({
          id: 'abort',
          label: 'Abort',
          icon: 'x',
          disabled: !connected,
          confirm: {
            question: 'Abort this game?',
            choices: [{ label: 'Yes, abort', onPick: () => send({ t: 'abort', game: game.id }) }],
          },
        });
      } else {
        const offered = game.drawOffer === game.you;
        actions.push({
          id: 'draw',
          label: offered ? 'Draw offered' : 'Offer a draw',
          glyph: '½',
          disabled: offered || game.drawOffer === other(game.you) || !connected,
          confirm: {
            question: 'Offer a draw?',
            choices: [{ label: 'Yes, offer', onPick: () => send({ t: 'offer_draw', game: game.id }) }],
          },
        });
      }
      actions.push(
        {
          id: 'resign',
          label: 'Resign',
          icon: 'flag',
          danger: true,
          disabled: !connected,
          confirm: {
            question: 'Resign this game?',
            choices: [{ label: 'Yes, resign', danger: true, onPick: () => send({ t: 'resign', game: game.id }) }],
          },
        },
        share,
        boardStyle,
      );
    } else if (game.status === 'started') {
      actions = [
        {
          id: 'unwatch',
          label: 'Stop watching',
          text: true,
          onClick: () => {
            send({ t: 'unwatch', game: game.id });
            setGame(null);
          },
        },
        share,
        boardStyle,
      ];
    } else {
      actions = [];
      if (game.you && opponent) {
        // Starts (or asks for) a new game, so it asks first, like resigning:
        // the button appears where the game buttons were a moment before.
        const accepting = !!rematch && rematch.from !== user?.name;
        actions.push({
          id: 'rematch',
          label: rematch ? (accepting ? 'Accept rematch' : 'Rematch offered') : 'Rematch',
          text: true,
          primary: true,
          disabled: (!!rematch && !accepting) || rematchSent === game.id || !connected,
          confirm: {
            question: accepting ? `Play ${opponent.name} again now?` : `Ask ${opponent.name} for a rematch?`,
            cancelLabel: 'Not now',
            choices: [
              {
                label: accepting ? 'Yes, play' : 'Yes, ask',
                onPick: () => {
                  if (send({ t: 'rematch', game: game.id })) setRematchSent(game.id);
                },
              },
            ],
          },
        });
      }
      actions.push(toReview, analyse, backToLobby, share, boardStyle);
    }

    const status = (
      <>
        {game.status === 'ended' ? (
          <div className="game-result" role="status">
            <strong>{game.result ?? '*'}</strong>
            <span>{game.reason === 'restart' ? 'The server restarts for an update, so the game ended without a result. No rating changes.' : ending ? endingText(ending, { w: game.white.name, b: game.black.name }) : 'Game over'}</span>
            {game.ratings && game.you && (
              <span className="muted small">
                Your {CATEGORY_NAME[categoryOf(game.time)].toLowerCase()} rating is now{' '}
                {game.you === 'white' ? game.ratings.white : game.ratings.black}.
              </span>
            )}
          </div>
        ) : game.you && game.drawOffer === other(game.you) ? (
          <DrawOffer
            key={`${game.id}-${total}`}
            name={opponent?.name ?? 'Your opponent'}
            onAccept={() => send({ t: 'offer_draw', game: game.id })}
            onDecline={() => send({ t: 'decline_draw', game: game.id })}
          />
        ) : !live ? (
          <button className="link small" onClick={() => goTo(total)}>
            You are looking at an earlier move. Back to the game
          </button>
        ) : (
          <span className={game.you === turn ? 'your-move' : 'muted small'}>
            {!game.you ? `${game[turn].name} to move` : turn === game.you ? 'Your move' : `Waiting for ${game[turn].name}`}
          </span>
        )}
        {firstMoveLeft !== null && (
          <span className="muted small">
            {game.you === turn ? 'You have' : `${game[turn].name} has`} {firstMoveLeft} s to make the first move, or the
            game is aborted.
          </span>
        )}
        {!connected && <span className="muted small">Connection lost. Reconnecting…</span>}
      </>
    );

    const aside = (
      <>
        <div className="panel game-info">
          <div className="game-info-head">
            <Icon name="globe" size={22} />
            <span>
              <strong>{game.you ? `Against ${opponent?.name}` : `${game.white.name} – ${game.black.name}`}</strong>
              <span className="muted small">
                {timeLabel(game.time)} · {CATEGORY_NAME[categoryOf(game.time)]} · {game.rated ? 'Rated' : 'Casual'}
              </span>
            </span>
          </div>
        </div>
        {game.you && (
          <div className="panel game-chat">
            <div className="panel-head">
              <strong>Chat</strong>
            </div>
            <div className="chat-lines">
              {game.chat.length === 0 && <span className="muted small">Say hello. Only the two players see this.</span>}
              {game.chat.map((line, i) => (
                <div key={i} className="chat-line">
                  <strong>{line.from}</strong> {line.text}
                </div>
              ))}
            </div>
            <form className="chat-form" onSubmit={sendChat}>
              <input
                value={chatDraft}
                maxLength={300}
                placeholder="Message"
                onChange={(e) => setChatDraft(e.target.value)}
                aria-label="Chat message"
              />
              <button className="button" type="submit" disabled={!chatDraft.trim() || !connected}>
                Send
              </button>
            </form>
          </div>
        )}
      </>
    );

    return (
      <div ref={rootRef} className="game-host">
        <GameLayout
          fen={boardFen}
          gameKey={game.id}
          board={
            <Board
              fen={boardFen}
              orientation={orientation}
              legal={live && myTurn && position?.fen === game.fen ? position.legal : []}
              onMove={userMove}
              lastMove={last}
              checkSquare={live && position?.fen === shownFen ? position.check_square : null}
            />
          }
          top={playerSide(topSide)}
          bottom={playerSide(bottomSide)}
          moves={
            <MoveList
              startFen={game.initialFen}
              moves={game.moves}
              current={shownPly}
              onSelect={goTo}
              result={game.status === 'ended' ? game.result : null}
              empty="White to play."
            />
          }
          nav={{ ply: shownPly, total, go: goTo }}
          actions={actions}
          status={status}
          aside={aside}
        />
      </div>
    );
  }

  // ---------- Lobby ----------
  const myName = user?.name;
  const incoming = challenges.filter((c) => c.to === myName);
  const outgoing = challenges.filter((c) => c.from === myName);
  const statusText =
    status.state === 'online'
      ? user
        ? `Connected · ${lobby.online} ${lobby.online === 1 ? 'player' : 'players'} online`
        : 'Connected'
      : status.state === 'connecting'
        ? 'Connecting…'
        : status.retryIn
          ? `Cannot reach the server. Trying again in ${Math.round(status.retryIn / 1000)} s.`
          : 'Not connected';

  const idle = status.state === 'offline' && !status.retryIn;
  const connectButton = idle ? (
    <button className="button primary" type="button" onClick={() => connect(server)}>
      Connect
    </button>
  ) : (
    <button className="button" type="button" onClick={disconnect}>
      Disconnect
    </button>
  );
  const changed = serverDraft.trim() !== server;
  const addressForm = (
    <form
      className="server-form"
      onSubmit={(e) => {
        e.preventDefault();
        connect();
      }}
    >
      <input
        value={serverDraft === PRESET_SERVER ? '' : serverDraft}
        placeholder="wss://chess.example.org/ws"
        onChange={(e) => setServerDraft(e.target.value)}
        aria-label="Server address"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
      />
      {changed || idle || server === PRESET_SERVER ? (
        <button className="button" type="submit" disabled={!serverDraft.trim() || serverDraft === PRESET_SERVER}>
          Connect
        </button>
      ) : (
        connectButton
      )}
    </form>
  );

  return (
    <div className="page online" ref={rootRef}>
      <div className="page-head">
        <div>
          <h1>4Knights server</h1>
          <p className="muted">Play people on the 4Knights server, or watch their games.</p>
        </div>
      </div>

      <div className="online-grid">
        <div className="online-column">
          <div className="panel">
            <div className="panel-head">
              <strong>
                <Icon name="globe" /> Server
              </strong>
              <span className={`tag ${connected ? 'good' : ''}`}>{connected ? 'Online' : 'Offline'}</span>
            </div>
            {PRESET_SERVER && server === PRESET_SERVER ? (
              <>
                <div className="server-form">
                  <span className="muted">{statusText}</span>
                  {connectButton}
                </div>
                <details className="other-server">
                  <summary className="muted small">Use another server</summary>
                  <p className="muted small">For a club or a school that runs its own 4Knights server.</p>
                  {addressForm}
                </details>
              </>
            ) : (
              <>
                {addressForm}
                <p className="muted small">{statusText}</p>
                {PRESET_SERVER && (
                  <button className="button small" type="button" onClick={() => connect(PRESET_SERVER ?? undefined)}>
                    Back to the 4Knights server
                  </button>
                )}
              </>
            )}
          </div>

          {connected && !user && (
            <div className="panel">
              <div className="panel-head">
                <strong>
                  <Icon name="users" /> Sign in
                </strong>
              </div>
              {modern && (
                <>
                  <AccountForm />
                  <h3 className="online-guest">Or without an account</h3>
                </>
              )}
              {!modern && <div className="segmented" role="radiogroup" aria-label="How to sign in">
                {(
                  [
                    ['guest', 'Guest'],
                    ['login', 'Sign in'],
                    ['register', 'New account'],
                  ] as const
                ).filter(([mode]) => !modern || mode === 'guest').map(([mode, label]) => (
                  <button
                    key={mode}
                    role="radio"
                    aria-checked={auth.mode === mode}
                    className={auth.mode === mode ? 'active' : ''}
                    onClick={() => setAuth({ ...auth, mode })}
                  >
                    {label}
                  </button>
                ))}
              </div>}
              <form
                className="auth-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  signIn();
                }}
              >
                {modern || auth.mode === 'guest' ? (
                  <p className="muted small">
                    Guests play casual games under a temporary name. Create an account for rated games and a game
                    history.
                  </p>
                ) : (
                  <>
                    <label className="field">
                      Name
                      <input
                        value={auth.name}
                        autoComplete="username"
                        autoCapitalize="off"
                        onChange={(e) => setAuth({ ...auth, name: e.target.value })}
                      />
                    </label>
                    <label className="field">
                      Password{auth.mode === 'register' && ' (8 characters or more)'}
                      <input
                        type="password"
                        value={auth.password}
                        autoComplete={auth.mode === 'register' ? 'new-password' : 'current-password'}
                        onChange={(e) => setAuth({ ...auth, password: e.target.value })}
                      />
                    </label>
                  </>
                )}
                <button
                  className={modern ? 'button' : 'button primary'}
                  type="submit"
                  disabled={waiting || (!modern && auth.mode !== 'guest' && (!auth.name.trim() || !auth.password))}
                >
                  {modern || auth.mode === 'guest' ? 'Play as a guest' : auth.mode === 'login' ? 'Sign in' : 'Create account'}
                </button>
              </form>
            </div>
          )}

          {user && (
            <div className="panel">
              <div className="panel-head">
                <strong>{user.name}</strong>
                {!user.guest && account.session?.name === user.name && account.session.server === server ? (
                  <button className="link" onClick={() => shell.openSettings('account')}>
                    Account
                  </button>
                ) : (
                  <button className="link" disabled={!connected} onClick={() => send({ t: 'logout' })}>
                    Sign out
                  </button>
                )}
              </div>
              {user.guest ? (
                <p className="muted small">Playing as a guest: casual games only.</p>
              ) : (
                <div className="rating-chips">
                  {user.ratings.map((r) => (
                    <span key={r.category} className="rating-chip">
                      <span className="muted small">{CATEGORY_NAME[r.category]}</span>
                      <strong>{ratingLabel(r.rating, r.provisional)}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {user && (
            <div className="panel">
              <div className="panel-head">
                <strong>
                  <Icon name="plus" /> New game
                </strong>
              </div>
              <div className="setting">
                <span className="setting-label">Time</span>
                <div className="chips">
                  {TIME_CONTROLS.map((t) => (
                    <button
                      key={timeLabel(t)}
                      className={`chip ${setup.time === timeLabel(t) ? 'active' : ''}`}
                      onClick={() => setSetup({ ...setup, time: timeLabel(t) })}
                    >
                      {timeLabel(t)}
                    </button>
                  ))}
                </div>
                <span className="muted small">
                  {CATEGORY_NAME[categoryOf(tc)]}: {tc.initial / 60} min each, plus {tc.increment} s a move
                </span>
              </div>
              <div className="setting">
                <span className="setting-label">Mode</span>
                <div className="segmented small">
                  <button className={!setup.rated ? 'active' : ''} onClick={() => setSetup({ ...setup, rated: false })}>
                    Casual
                  </button>
                  <button
                    className={setup.rated && !user.guest ? 'active' : ''}
                    disabled={user.guest}
                    title={user.guest ? 'Create an account to play rated games' : undefined}
                    onClick={() => setSetup({ ...setup, rated: true })}
                  >
                    Rated
                  </button>
                </div>
              </div>
              <div className="setting">
                <span className="setting-label">Your colour</span>
                <div className="segmented small">
                  {(['white', 'random', 'black'] as const).map((c) => (
                    <button
                      key={c}
                      className={setup.color === c ? 'active' : ''}
                      onClick={() => setSetup({ ...setup, color: c })}
                    >
                      {c[0].toUpperCase() + c.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="panel-actions">
                <button
                  className="button primary"
                  disabled={!connected}
                  onClick={() =>
                    send({ t: 'seek', time: tc, rated: setup.rated && !user.guest, color: setup.color })
                  }
                >
                  Post a seek
                </button>
              </div>
              <form
                className="challenge-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!challengeName.trim()) return;
                  const sent = send({
                    t: 'challenge',
                    to: challengeName.trim(),
                    time: tc,
                    rated: setup.rated && !user.guest,
                    color: setup.color,
                  });
                  if (sent) setChallengeName('');
                }}
              >
                <input
                  ref={nameField}
                  value={challengeName}
                  placeholder="Player name"
                  aria-label="Player to challenge"
                  autoCapitalize="off"
                  onChange={(e) => setChallengeName(e.target.value)}
                />
                <button className="button" type="submit" disabled={!challengeName.trim() || !connected}>
                  Challenge
                </button>
              </form>
            </div>
          )}
        </div>

        <div className="online-column">
          {(incoming.length > 0 || outgoing.length > 0) && (
            <div className="panel">
              <div className="panel-head">
                <strong>Challenges</strong>
              </div>
              {incoming.map((c) => (
                <div className="list-row" key={c.id}>
                  <span>
                    <strong>{c.from}</strong>{' '}
                    <span className="muted small">
                      {c.rematch_of ? 'rematch' : `${c.rated ? 'rated' : 'casual'} ${timeLabel(c.time)}`}
                      {c.color !== 'random' && ` · they play ${c.color}`}
                    </span>
                  </span>
                  <span className="row-actions">
                    <button
                      className="button primary"
                      disabled={!connected}
                      onClick={() => send({ t: 'accept_challenge', id: c.id })}
                    >
                      Accept
                    </button>
                    <button
                      className="button"
                      disabled={!connected}
                      onClick={() => send({ t: 'decline_challenge', id: c.id })}
                    >
                      Decline
                    </button>
                  </span>
                </div>
              ))}
              {outgoing.map((c) => (
                <div className="list-row" key={c.id}>
                  <span>
                    To <strong>{c.to}</strong>{' '}
                    <span className="muted small">
                      {c.rated ? 'rated' : 'casual'} {timeLabel(c.time)} · waiting
                    </span>
                  </span>
                  <button
                    className="button"
                    disabled={!connected}
                    onClick={() => send({ t: 'cancel_challenge', id: c.id })}
                  >
                    Cancel
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="panel">
            <div className="panel-head">
              <strong>Waiting for an opponent</strong>
              <span className="tag">{lobby.seeks.length}</span>
            </div>
            {!user ? (
              <p className="muted small">{connected ? 'Sign in to see who is waiting, or to ask for a game.' : 'Shown once you are connected.'}</p>
            ) : lobby.seeks.length === 0 ? (
              <p className="muted small">No open seeks. Post one and wait for an opponent.</p>
            ) : (
              lobby.seeks.map((s) => (
                <div className="list-row" key={s.id}>
                  <span>
                    <strong>{s.by}</strong> {s.rating !== null && <span className="muted">{s.rating}</span>}{' '}
                    <span className="muted small">
                      {timeLabel(s.time)} {CATEGORY_NAME[s.category].toLowerCase()} · {s.rated ? 'rated' : 'casual'}
                      {s.color !== 'random' && ` · plays ${s.color}`}
                    </span>
                  </span>
                  {s.by === myName ? (
                    <button className="button" disabled={!connected} onClick={() => send({ t: 'cancel_seek', id: s.id })}>
                      Cancel
                    </button>
                  ) : (
                    <button
                      className="button primary"
                      disabled={!connected || (s.rated && !!user?.guest)}
                      onClick={() => send({ t: 'accept_seek', id: s.id })}
                    >
                      Play
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="panel">
            <div className="panel-head">
              <strong>Games in progress</strong>
              <span className="tag">{lobby.games.length}</span>
            </div>
            {!user ? (
              <p className="muted small">{connected ? 'Sign in to see the games being played.' : 'Shown once you are connected.'}</p>
            ) : lobby.games.length === 0 ? (
              <p className="muted small">Nobody is playing right now.</p>
            ) : (
              lobby.games.map((g) => (
                <div className="list-row" key={g.id}>
                  <span>
                    <strong>{g.white.name}</strong> – <strong>{g.black.name}</strong>{' '}
                    <span className="muted small">
                      {timeLabel(g.time)} · {g.rated ? 'rated' : 'casual'}
                    </span>
                  </span>
                  <button className="button" disabled={!connected} onClick={() => send({ t: 'watch', game: g.id })}>
                    Watch
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A draw offer. Its buttons ignore taps for a moment after it appears,
 *  in case the player was about to tap something else there, and count a
 *  tap only if it began on the button after that moment (not a tap begun
 *  just before, or on something else). */
function DrawOffer({ name, onAccept, onDecline }: { name: string; onAccept: () => void; onDecline: () => void }) {
  const guard = usePopupGuard();
  return (
    <div className="offer">
      <span>{name} offers a draw.</span>
      <button
        className="button primary"
        onPointerDown={() => guard.down('accept')}
        onClick={(e) => guard.counts('accept', e) && onAccept()}
      >
        Accept
      </button>
      <button
        className="button"
        onPointerDown={() => guard.down('decline')}
        onClick={(e) => guard.counts('decline', e) && onDecline()}
      >
        Decline
      </button>
    </div>
  );
}
