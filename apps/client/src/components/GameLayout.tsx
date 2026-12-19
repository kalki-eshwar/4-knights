// The layout every game uses, local or online. On wide screens: game
// details on the left, the board in the middle, and on the right one panel
// with the opponent's clock and name at the top, the moves, the game
// buttons and your name and clock at the bottom. On phones: the moves in a
// strip above the board, a name and clock bar above and below it, and the
// buttons underneath.
//
// The right-hand panel is exactly as tall as the board and the moves take
// whatever room is left, so notices (a draw offer, the result) take room
// from the moves instead of pushing the buttons around.

import { type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { GLYPH } from '../chess';
import { materialDiff } from '../game/material';
import { formatClock } from '../online';
import type { Color } from '../types';
import { Icon, type IconName } from './Icon';
import { type Choice, clickCounts, type Press } from './tapGuard';

export interface PlayerSide {
  color: Color;
  name: ReactNode;
  rating?: ReactNode;
  you?: boolean;
  /** Shown after the name, e.g. "thinking…". */
  note?: ReactNode;
  clock?: { ms: number; running: boolean } | null;
}

export interface GameAction {
  id: string;
  label: string;
  icon?: IconName;
  /** Text instead of an icon, e.g. "½". */
  glyph?: string;
  /** Show the label as the button's text (the buttons after a game). */
  text?: boolean;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  /** Ask first: the bar turns into this question until answered. */
  confirm?: { question: string; choices: Choice[]; cancelLabel?: string };
}

export interface MoveNav {
  /** Ply shown on the board (0 = start). */
  ply: number;
  total: number;
  go: (ply: number) => void;
}

interface Props {
  board: ReactNode;
  /** Position shown, for the material difference. */
  fen: string;
  top?: PlayerSide;
  bottom?: PlayerSide;
  moves?: ReactNode;
  nav?: MoveNav;
  actions?: GameAction[];
  /** Changes when a new game starts, so a half-asked question goes. */
  gameKey?: string | number;
  status?: ReactNode;
  aside?: ReactNode;
  /** Shown instead of the game panel, e.g. the new-game settings. */
  setup?: ReactNode;
}

/** The question open in the bar: which action asked it, and when. */
type Asking = { id: string; at: number } | null;

/** A question nobody answers goes away after this long. */
const ASK_MS = 5000;

export function GameLayout({ board, fen, top, bottom, moves, nav, actions = [], gameKey, status, aside, setup }: Props) {
  const material = materialDiff(fen);
  // A half-asked question ("Resign this game?") goes when a new game
  // starts, when the player touches the board, or when nobody answers it,
  // so it is never left waiting for a stray tap later on. It stays open
  // while the opponent moves: against a quick opponent it could otherwise
  // never be answered.
  const [asking, setAsking] = useState<Asking>(null);
  useEffect(() => setAsking(null), [gameKey]);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setAsking(null), ASK_MS);
    return () => window.clearTimeout(timer);
  }, [asking]);
  return (
    <div className={`game ${setup ? 'game-with-setup' : ''}`}>
      {aside && <div className="game-aside">{aside}</div>}
      <div className="game-board" onPointerDownCapture={() => asking && setAsking(null)}>
        {board}
      </div>
      {setup ? (
        <div className="game-setup">{setup}</div>
      ) : (
        <div className="game-table">
          {top?.clock && <GameClock clock={top.clock} where="top" />}
          {top && <PlayerBar side={top} where="top" lead={material[top.color]} />}
          <div className="game-moves">
            {nav && <NavButtons nav={nav} className="nav-wide" />}
            {moves}
          </div>
          <div className="game-status">{status}</div>
          <GameControls actions={actions} nav={nav} asking={asking} setAsking={setAsking} />
          {bottom && <PlayerBar side={bottom} where="bottom" lead={material[bottom.color]} />}
          {bottom?.clock && <GameClock clock={bottom.clock} where="bottom" />}
        </div>
      )}
    </div>
  );
}

function PlayerBar({
  side,
  where,
  lead,
}: {
  side: PlayerSide;
  where: 'top' | 'bottom';
  lead: { extra: string[]; lead: number };
}) {
  return (
    <div className={`player-bar ${where} ${side.clock ? '' : 'no-clock'}`}>
      <span className={`dot ${side.color}`} />
      <span className="player-bar-name">{side.name}</span>
      {side.rating !== undefined && side.rating !== null && <span className="player-bar-rating">{side.rating}</span>}
      {side.you && <span className="tag">You</span>}
      {side.note && <span className="muted small">{side.note}</span>}
      <span className="material" aria-label={lead.lead ? `${lead.lead} points ahead` : undefined}>
        {lead.extra.map((role, i) => (
          <span key={i} className="material-piece">
            {GLYPH[role]}
            {'︎'}
          </span>
        ))}
        {lead.lead > 0 && <span className="material-lead">+{lead.lead}</span>}
      </span>
    </div>
  );
}

function GameClock({ clock, where }: { clock: { ms: number; running: boolean }; where: 'top' | 'bottom' }) {
  return (
    <div
      className={`game-clock ${where} ${clock.running ? 'running' : ''} ${clock.ms < 20000 ? 'low' : ''}`}
      role="timer"
    >
      {formatClock(clock.ms)}
    </div>
  );
}

function NavButtons({ nav, className }: { nav: MoveNav; className: string }) {
  const { ply, total, go } = nav;
  return (
    <div className={`move-nav ${className}`}>
      <button className="icon-button" onClick={() => go(0)} disabled={ply === 0} aria-label="First move">
        <Icon name="first" />
      </button>
      <button className="icon-button" onClick={() => go(ply - 1)} disabled={ply === 0} aria-label="Previous move">
        <Icon name="prev" />
      </button>
      <button className="icon-button" onClick={() => go(ply + 1)} disabled={ply >= total} aria-label="Next move">
        <Icon name="next" />
      </button>
      <button className="icon-button" onClick={() => go(total)} disabled={ply >= total} aria-label="Last move">
        <Icon name="last" />
      </button>
    </div>
  );
}

/** The game buttons. A button with a question turns the whole bar into
 *  that question, so its answer is never where another button was a
 *  moment before. Every button ignores taps for a moment after the set of
 *  buttons changes (when a game ends, say), so a tap meant for one cannot
 *  land on whatever replaced it. */
function GameControls({
  actions,
  nav,
  asking,
  setAsking,
}: {
  actions: GameAction[];
  nav?: MoveNav;
  asking: Asking;
  setAsking: (a: Asking) => void;
}) {
  const signature = actions.map((a) => a.id).join('|');
  // The question as the action is now, not as it was when asked: its
  // answers act on the current game.
  const action = asking ? actions.find((a) => a.id === asking.id && !a.disabled) : undefined;
  const confirm = asking ? action?.confirm : undefined;
  // The buttons ignore taps for a moment whenever they (re)appear: when
  // the set changes (a game ends), and when a question closes, so a double
  // tap on an answer or on Keep playing cannot reach Take back or Resign.
  const shownKey = confirm ? 'asking' : signature;
  const shown = useRef({ key: shownKey, at: performance.now() });
  if (shown.current.key !== shownKey) shown.current = { key: shownKey, at: performance.now() };
  /** The latest press on one of these buttons. A click counts only if its
   *  press began on the same button after the buttons settled: a press
   *  begun in the pause and released after it is still the second tap of
   *  a double tap (see `clickCounts`). */
  const press = useRef<Press | null>(null);
  const down = (key: string) => () => {
    press.current = { key, at: performance.now() };
  };
  const counts = (key: string, e: ReactMouseEvent, needPress: boolean) => {
    const ok = clickCounts({
      key,
      shownAt: shown.current.at,
      now: performance.now(),
      detail: e.detail,
      press: press.current,
      needPress,
    });
    if (e.detail > 0) press.current = null;
    return ok;
  };
  const barRef = useRef<HTMLDivElement>(null);
  /** The button to give the focus back to once a question closed from the
   *  keyboard (Escape, or Enter on "Keep playing"). */
  const refocus = useRef<string | null>(null);

  // A question about a button that has gone (the game ended) goes too.
  useEffect(() => {
    if (asking && !confirm) setAsking(null);
  }, [asking, confirm, setAsking]);

  // While a question is open the focus is on its harmless answer, so a key
  // press cannot reach a button that has gone, and Escape closes it.
  const openId = asking && confirm ? asking.id : null;
  useEffect(() => {
    if (!openId) return;
    barRef.current?.querySelector<HTMLButtonElement>('.asking-cancel')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      refocus.current = openId;
      setAsking(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId, setAsking]);
  useEffect(() => {
    const id = refocus.current;
    if (openId || !id) return;
    refocus.current = null;
    const el = [...(barRef.current?.querySelectorAll<HTMLButtonElement>('[data-action]') ?? [])].find(
      (b) => b.dataset.action === id,
    );
    el?.focus({ preventScroll: true });
  }, [openId]);

  if (asking && confirm) {
    return (
      <div className="game-controls asking" role="group" aria-label={confirm.question} ref={barRef}>
        {/* "Keep playing" takes the whole row where the game buttons were,
            so a second tap on the button that asked lands on it wherever
            that button was. The question and its answers go on the row the
            question adds (above in the side panel, below on phones; see
            `.game-controls.asking` in styles.css). */}
        <button
          className="button asking-cancel"
          onClick={(e) => {
            if (e.detail === 0) refocus.current = asking.id;
            setAsking(null);
          }}
        >
          {confirm.cancelLabel ?? 'Keep playing'}
        </button>
        <span className="asking-confirm">
          <span className="asking-question">{confirm.question}</span>
          <span className="asking-answers">
            {confirm.choices.map((c) => (
              <button
                key={c.label}
                className={`button ${c.danger ? 'danger' : 'primary'}`}
                onPointerDown={down(`answer:${c.label}`)}
                onClick={(e) => {
                  // Only a press that began on this answer, after the pause,
                  // counts (or the keyboard): not a click left over from a
                  // tap that began elsewhere, on the board, a closing dialog
                  // or the button that asked.
                  if (!counts(`answer:${c.label}`, e, true)) return;
                  setAsking(null);
                  c.onPick();
                }}
              >
                {c.label}
              </button>
            ))}
          </span>
        </span>
      </div>
    );
  }

  return (
    <div className="game-controls" ref={barRef}>
      <span className="game-actions">
        {actions.map((a) => (
          <button
            key={a.id}
            data-action={a.id}
            className={
              a.text
                ? `button ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}`
                : `game-action ${a.danger ? 'danger' : ''}`
            }
            disabled={a.disabled}
            title={a.label}
            aria-label={a.label}
            onPointerDown={down(a.id)}
            onClick={(e) => {
              if (!counts(a.id, e, false)) return;
              if (a.confirm) setAsking({ id: a.id, at: performance.now() });
              else a.onClick?.();
            }}
          >
            {a.icon && <Icon name={a.icon} size={a.text ? 18 : 20} />}
            {a.glyph && <span className="game-action-glyph">{a.glyph}</span>}
            {(a.text || (!a.icon && !a.glyph)) && <span>{a.label}</span>}
          </button>
        ))}
      </span>
      {nav && <NavButtons nav={nav} className="nav-narrow" />}
    </div>
  );
}
