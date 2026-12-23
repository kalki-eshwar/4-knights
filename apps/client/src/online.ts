// Client side of the online play server (apps/server). One WebSocket
// carries everything; each message is a JSON object tagged with `t`.
// The server is the authority on moves, clocks and results.
// How a game ended is read with `endingFromServer` and put into words with
// `endingText` (game/ending.ts).

import { onWebsite } from './api';
import { withChanges, type LobbyChanges, type LobbyOf } from './shell/lobby';
import { OWN_COMPUTER } from './shell/server';

export type Side = 'white' | 'black';
export type ColorChoice = 'white' | 'black' | 'random';
export type Category = 'bullet' | 'blitz' | 'rapid' | 'classical';

export interface TimeControl {
  /** Seconds each side starts with. */
  initial: number;
  /** Seconds added after each move. */
  increment: number;
}

export interface RatingInfo {
  category: Category;
  rating: number;
  provisional: boolean;
  games: number;
}

export interface UserInfo {
  name: string;
  guest: boolean;
  ratings: RatingInfo[];
}

export interface PlayerInfo {
  name: string;
  rating: number | null;
  provisional: boolean;
  guest: boolean;
}

export interface SeekInfo {
  id: number;
  by: string;
  rating: number | null;
  time: TimeControl;
  category: Category;
  rated: boolean;
  color: ColorChoice;
}

export interface LiveGameInfo {
  id: string;
  white: PlayerInfo;
  black: PlayerInfo;
  time: TimeControl;
  rated: boolean;
  ply: number;
}

export interface ChallengeInfo {
  id: number;
  from: string;
  to: string;
  time: TimeControl;
  category: Category;
  rated: boolean;
  color: ColorChoice;
  rematch_of: string | null;
}

/** Milliseconds left for each side when the message was sent. */
export interface ClockState {
  white: number;
  black: number;
  running: Side | null;
}

export interface ChatLine {
  from: string;
  text: string;
}

export interface RatingChange {
  white: number;
  black: number;
  white_diff: number;
  black_diff: number;
}

export interface GameState {
  id: string;
  white: PlayerInfo;
  black: PlayerInfo;
  time: TimeControl;
  category: Category;
  rated: boolean;
  initial_fen: string;
  moves: string[];
  sans: string[];
  fens: string[];
  fen: string;
  clock: ClockState;
  first_move_ms: number | null;
  status: 'started' | 'ended';
  /** '1-0', '0-1', '1/2-1/2', or '*' for an aborted game; null while on. */
  result: string | null;
  /** How it ended: a Termination code, or the older wording ("threefold
   *  repetition"…). Read both with `endingFromServer`. */
  reason: string | null;
  draw_offer: Side | null;
  you: Side | null;
  chat: ChatLine[];
  ratings: RatingChange | null;
}

export type Lobby = LobbyOf<SeekInfo, LiveGameInfo>;

export type ServerMsg =
  | { t: 'welcome'; server: string; protocol: number }
  | { t: 'session'; user: UserInfo; token: string }
  | { t: 'logged_out' }
  | ({ t: 'lobby' } & Lobby)
  | ({ t: 'lobby_changes' } & LobbyChanges<SeekInfo, LiveGameInfo>)
  | { t: 'challenge'; challenge: ChallengeInfo }
  | { t: 'challenge_gone'; id: number; reason: string }
  | { t: 'game'; game: GameState }
  | {
      t: 'moved';
      game: string;
      uci: string;
      san: string;
      ply: number;
      fen: string;
      clock: ClockState;
      draw_offer: Side | null;
    }
  | { t: 'draw_offer'; game: string; by: Side }
  | { t: 'draw_declined'; game: string }
  /** Only for the game named by `game`: check it against the game on screen. */
  | { t: 'ended'; game: string; result: string; reason: string; clock: ClockState; ratings: RatingChange | null }
  | { t: 'chat'; game: string; line: ChatLine }
  | { t: 'pgn'; game: string; pgn: string }
  | { t: 'profile'; profile: unknown }
  | { t: 'pong' }
  | { t: 'error'; message: string };

export type ClientMsg = { t: string } & Record<string, unknown>;

export type ConnectionStatus = 'offline' | 'connecting' | 'online';

/** The server built into the app, if there is one: nobody has to set it up. */
export const PRESET_SERVER: string | null = onWebsite ? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws` : (import.meta.env.VITE_ONLINE_SERVER as string | undefined) || null;

/** The server the app connects to unless the user picks another. */
export const DEFAULT_SERVER: string = PRESET_SERVER ?? OWN_COMPUTER;

/** Whether a host (as written in a URL) is this machine or the local
 *  network, where a server usually speaks plain ws://. Anything else is
 *  taken to be behind TLS. */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  // IPv6 loopback, unique local (fc00::/7) and link local (fe80::/10).
  return h === '::1' || /^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h);
}

/**
 * Checks a server address and puts it in the form the app connects to:
 * `http(s)://` becomes `ws(s)://`, a bare host gets `ws://` on the local
 * network and `wss://` elsewhere, a bare IPv6 address gets its brackets,
 * and `/ws` is added when no path is given. Throws an Error to show the
 * user when it is not an address.
 */
export function normaliseServer(input: string): string {
  const typed = input.trim();
  if (!typed) throw new Error('Type the address of a server.');
  // The web address of the same server: http becomes ws, https wss.
  let text = typed.replace(/^http(s?):\/\//i, 'ws$1://');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // An IPv6 address without a port, such as ::1, needs brackets.
    if (/^[0-9a-f]*:[0-9a-f:.]*$/i.test(text) && (text.match(/:/g)?.length ?? 0) >= 2) text = `[${text}]`;
    const host = /^(\[[^\]]*\]|[^/:?#]*)/.exec(text)?.[1] ?? '';
    text = `${isLocalHost(host) ? 'ws' : 'wss'}://${text}`;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`"${typed}" is not a server address.`);
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('Use a ws:// or wss:// address.');
  if (!url.hostname) throw new Error(`"${typed}" is not a server address.`);
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/ws';
  return url.toString();
}

const TOKENS_KEY = 'sq.online.tokens';
/** Where versions before tokens were kept per server put the one token. */
const OLD_TOKEN_KEY = 'sq.online.token';

function readTokens(): Record<string, string> {
  try {
    const raw = localStorage.getItem(TOKENS_KEY);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * The saved sign-in for a server. Tokens are kept per server: a token is
 * only ever sent back to the server that issued it, never to another one
 * the user switches to.
 */
export function loadToken(server: string): string | null {
  const token = readTokens()[server];
  if (typeof token === 'string' && token) return token;
  try {
    // An older version kept one token, for the server saved beside it.
    const old = JSON.parse(localStorage.getItem(OLD_TOKEN_KEY) ?? 'null') as unknown;
    const oldServer = JSON.parse(localStorage.getItem('sq.online.server') ?? 'null') as unknown;
    if (typeof old === 'string' && old && (oldServer ?? DEFAULT_SERVER) === server) return old;
  } catch {
    // Unreadable: nothing saved.
  }
  return null;
}

export function saveToken(server: string, token: string | null) {
  const tokens = readTokens();
  if (token) tokens[server] = token;
  else delete tokens[server];
  try {
    localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
    localStorage.removeItem(OLD_TOKEN_KEY);
  } catch {
    // Storage can be unavailable; the user signs in again next time.
  }
}

/** How often the app checks the connection, and how long the server may
 *  stay silent before the socket is treated as dead (phones switching
 *  networks leave sockets that look open but deliver nothing). */
const HEARTBEAT_MS = 15000;
const SILENCE_MS = 40000;
/** A socket still connecting after this long is given up and dialled
 *  again (a dial into a dead network can otherwise hang for minutes). */
const CONNECT_MS = 15000;

/**
 * A WebSocket that reconnects with backoff until `close` is called. The
 * caller re-authenticates in `onOpen` (with the saved session token).
 */
export class OnlineConnection {
  private ws: WebSocket | null = null;
  private url = '';
  private wanted = false;
  private attempt = 0;
  private timer: number | undefined;
  private connectTimer: number | undefined;
  private heartbeat: number | undefined;
  private lastHeard = 0;
  private readonly wake = () => this.checkNow();

  constructor(
    private readonly handlers: {
      onMessage: (msg: ServerMsg) => void;
      onStatus: (status: ConnectionStatus, retryIn?: number) => void;
      onOpen: () => void;
    },
  ) {}

  open(url: string) {
    this.close();
    this.url = url;
    this.wanted = true;
    this.attempt = 0;
    window.addEventListener('online', this.wake);
    document.addEventListener('visibilitychange', this.wake);
    this.heartbeat = window.setInterval(() => this.beat(), HEARTBEAT_MS);
    this.dial();
  }

  close() {
    this.wanted = false;
    window.clearTimeout(this.timer);
    window.clearTimeout(this.connectTimer);
    window.clearInterval(this.heartbeat);
    window.removeEventListener('online', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.handlers.onStatus('offline');
  }

  /** Back in the foreground or back on the network: reconnect at once
   *  instead of waiting out the backoff, or check a socket that may be dead. */
  private checkNow() {
    if (!this.wanted || document.visibilityState === 'hidden') return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.beat();
    } else if (!this.ws) {
      this.attempt = 0;
      this.dial();
    }
  }

  private beat() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (performance.now() - this.lastHeard > SILENCE_MS) {
      // Treat it as dropped; onclose is not guaranteed to fire soon.
      this.ws = null;
      ws.close();
      this.retry();
      return;
    }
    ws.send(JSON.stringify({ t: 'ping' }));
  }

  send(msg: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private dial() {
    window.clearTimeout(this.timer);
    window.clearTimeout(this.connectTimer);
    this.handlers.onStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(withChanges(this.url));
    } catch {
      this.retry();
      return;
    }
    this.ws = ws;
    this.connectTimer = window.setTimeout(() => {
      if (this.ws !== ws || ws.readyState !== WebSocket.CONNECTING) return;
      this.ws = null;
      ws.close();
      this.retry();
    }, CONNECT_MS);
    ws.onopen = () => {
      if (this.ws !== ws) return;
      window.clearTimeout(this.connectTimer);
      this.attempt = 0;
      this.lastHeard = performance.now();
      this.handlers.onStatus('online');
      this.handlers.onOpen();
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.lastHeard = performance.now();
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(event.data)) as ServerMsg;
      } catch {
        return; // Not a protocol message.
      }
      if (!msg || typeof msg !== 'object' || typeof (msg as { t?: unknown }).t !== 'string') return;
      // A failing handler must not look like a bad message: report it.
      try {
        this.handlers.onMessage(msg);
      } catch (e) {
        console.error('Online message handler failed', msg.t, e);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.retry();
    };
  }

  private retry() {
    window.clearTimeout(this.connectTimer);
    if (!this.wanted) {
      this.handlers.onStatus('offline');
      return;
    }
    // Spread out: after a server restart every client comes back at once.
    const backoff = Math.min(15000, 1000 * 2 ** Math.min(this.attempt++, 4));
    const delay = Math.round(backoff * (0.5 + Math.random() * 0.5));
    this.handlers.onStatus('offline', delay);
    this.timer = window.setTimeout(() => this.dial(), delay);
  }
}

export const TIME_CONTROLS: TimeControl[] = [
  { initial: 60, increment: 0 },
  { initial: 120, increment: 1 },
  { initial: 180, increment: 0 },
  { initial: 180, increment: 2 },
  { initial: 300, increment: 0 },
  { initial: 300, increment: 3 },
  { initial: 600, increment: 0 },
  { initial: 600, increment: 5 },
  { initial: 900, increment: 10 },
  { initial: 1800, increment: 0 },
];

export function timeLabel(tc: TimeControl): string {
  // 15 s is "0.25", not "0.3"; the app's own list is whole minutes.
  const base = String(Math.round((tc.initial / 60) * 100) / 100);
  return `${base}+${tc.increment}`;
}

export function categoryOf(tc: TimeControl): Category {
  const estimate = tc.initial + 40 * tc.increment;
  if (estimate < 180) return 'bullet';
  if (estimate < 480) return 'blitz';
  if (estimate < 1500) return 'rapid';
  return 'classical';
}

export const CATEGORY_NAME: Record<Category, string> = {
  bullet: 'Bullet',
  blitz: 'Blitz',
  rapid: 'Rapid',
  classical: 'Classical',
};

export function ratingLabel(rating: number | null, provisional: boolean): string {
  if (rating === null) return '';
  return provisional ? `${rating}?` : String(rating);
}

export function formatClock(ms: number): string {
  // A clock counted down locally can pass zero before the server says so.
  ms = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (ms < 10000) return `${Math.floor(ms / 1000)}.${Math.floor((ms % 1000) / 100)}`;
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
