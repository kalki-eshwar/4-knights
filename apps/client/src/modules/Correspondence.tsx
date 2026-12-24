// Correspondence: games with days for each move, against people on the
// 4Knights server. A list of games and offers, and one game on a board. A move
// is shown first and sent when the player says so: a slip here costs days.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { START_FEN, turnOf } from '../chess';
import { AccountForm } from '../components/AccountForm';
import { Board } from '../components/Board';
import { type GameAction, GameLayout, type PlayerSide } from '../components/GameLayout';
import { Icon } from '../components/Icon';
import { MoveList } from '../components/MoveList';
import { usePopupGuard } from '../components/tapGuard';
import { endingFromServer, endingText } from '../game/ending';
import { myServer, sessionEnded, useAccount } from '../shell/cloud/account';
import { CloudError } from '../shell/cloud/server';
import { every } from '../shell/every';
import { daysLabel, Mail, MAIL_DAYS, sorted, timeLeft, type MailGame, type MailGameFull, type MailList, type MailOffer, type MailSide } from '../shell/mail';
import { mailAsk, useAsked } from '../shell/onlineAsk';
import { setMailWaiting } from '../shell/mailWatch';
import { useFlip } from '../shell/useFlip';
import type { Color, MoveJson, PlayResult, PositionJson } from '../types';

const LIST_EVERY = 30_000;
const GAME_EVERY = 15_000;
const sideColor = (s: MailSide): Color => (s === 'white' ? 'w' : 'b');
const otherSide = (s: MailSide): MailSide => (s === 'white' ? 'black' : 'white');

export function Correspondence({ shell, active }: { shell: Shell; active: boolean }) {
  const account = useAccount();
  const [open, setOpen] = useState<string | null>(null);
  const me = account.session && !account.ended ? account.session.name : null;
  // Another person's games are not there.
  useEffect(() => setOpen(null), [me]);
  const { setGameOn } = shell;
  useEffect(() => setGameOn('correspondence', !!open), [open, setGameOn]);

  // Somebody to play against, chosen on another screen: the list has the form for it.
  const wanted = useAsked(mailAsk);
  useEffect(() => {
    if (wanted) setOpen(null);
  }, [wanted]);

  /** Runs a request, and says what went wrong. */
  const ask = useCallback(
    async <T,>(what: (mail: Mail) => Promise<T>): Promise<T> => {
      const server = myServer();
      if (!server) throw new Error('Sign in first.');
      try {
        return await what(new Mail(server));
      } catch (e) {
        if (e instanceof CloudError && e.status === 401 && account.session) sessionEnded(account.session.token);
        throw e;
      }
    },
    [account.session],
  );

  if (!me) {
    return (
      <div className="page narrow">
        <Head />
        <div className="panel">
          <p>These games go on for days, so they need an account. It is free, and also for rated games.</p>
          <AccountForm key={account.session?.name ?? ''} name={account.session?.name} start={account.session ? 'login' : 'register'} />
        </div>
      </div>
    );
  }
  return open ? (
    <OneGame key={open} id={open} shell={shell} active={active} ask={ask} onClose={() => setOpen(null)} />
  ) : (
    <Games shell={shell} active={active} ask={ask} onOpen={setOpen} />
  );
}

type Ask = <T>(what: (mail: Mail) => Promise<T>) => Promise<T>;

function Head() {
  return (
    <div className="page-head">
      <div>
        <h1>Correspondence</h1>
        <p className="muted">Games with days for each move. Look in when you like; your opponent does not have to be there.</p>
      </div>
    </div>
  );
}

function Games({ shell, active, ask, onOpen }: { shell: Shell; active: boolean; ask: Ask; onOpen: (id: string) => void }) {
  const [list, setList] = useState<MailList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(3);
  const [color, setColor] = useState<MailOffer['color']>('random');
  const [name, setName] = useState('');
  const nameField = useRef<HTMLInputElement>(null);
  const wanted = useAsked(mailAsk);
  useEffect(() => {
    if (!wanted) return;
    mailAsk.take();
    setName(wanted);
    window.setTimeout(() => nameField.current?.focus(), 50);
  }, [wanted]);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

  const load = useCallback(async () => {
    try {
      const l = await ask((m) => m.list());
      setList(l);
      setError(null);
      setMailWaiting({ games: sorted(l.games).yours.length, offers: l.offers.filter((o) => o.to && !o.mine).length });
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ask]);
  useEffect(() => (active ? every(LIST_EVERY, load, 0) : undefined), [active, load]);

  /** One thing at a time, so that a double tap does not do it twice. */
  async function act(what: (m: Mail) => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await ask(what);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
    await load();
    sending.current = false;
    setBusy(false);
  }
  const accept = (o: MailOffer) => act(async (m) => onOpen(await m.accept(o.id)));
  const drop = (o: MailOffer) => act((m) => m.dropOffer(o.id));
  const offer = (to?: string) =>
    act(async (m) => {
      await m.offer(days, color, to);
      setName('');
      shell.notify(to ? `${to} sees your offer the next time they look.` : 'Your offer is out. The game begins when somebody accepts it.', 'success');
    });

  const { yours, theirs, over } = sorted(list?.games ?? []);
  const offers = list?.offers ?? [];
  const toMe = offers.filter((o) => o.to && !o.mine);
  const mine = offers.filter((o) => o.mine);
  const anyone = offers.filter((o) => !o.to && !o.mine);
  const about = (o: MailOffer) => (
    <span className="muted small">
      {daysLabel(o.days)} a move{o.color !== 'random' && ` · ${o.mine ? 'you' : 'they'} play ${o.color}`}
    </span>
  );

  const rows = (games: MailGame[], label: string, primary = false) =>
    games.map((g) => (
      <div className="list-row" key={g.id}>
        <span>
          <strong>{g[otherSide(g.you)]}</strong>{' '}
          <span className="muted small">
            {g.ended === null
              ? `you play ${g.you} · move ${Math.floor(g.ply / 2) + 1} · ${timeLeft(g.left ?? 0)} left`
              : `${g.result === '*' ? 'called off' : g.result?.replace('1/2-1/2', '½–½')} · you played ${g.you}`}
          </span>
          {g.ended === null && g.draw === otherSide(g.you) && <span className="tag">Draw offered</span>}
        </span>
        <button className={primary ? 'button primary' : 'button'} onClick={() => onOpen(g.id)}>
          {label}
        </button>
      </div>
    ));

  return (
    <div className="page online">
      <Head />
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      <div className="online-grid mail-lists">
        <div className="online-column">
          <div className="panel">
            <div className="panel-head">
              <strong>
                <Icon name="plus" /> New game
              </strong>
            </div>
            <div className="setting">
              <span className="setting-label">Time for each move</span>
              <div className="chips">
                {MAIL_DAYS.map((d) => (
                  <button key={d} className={`chip ${days === d ? 'active' : ''}`} aria-pressed={days === d} onClick={() => setDays(d)}>
                    {daysLabel(d)}
                  </button>
                ))}
              </div>
            </div>
            <div className="setting">
              <span className="setting-label">Your colour</span>
              <div className="segmented small">
                {(['white', 'random', 'black'] as const).map((c) => (
                  <button key={c} className={color === c ? 'active' : ''} aria-pressed={color === c} onClick={() => setColor(c)}>
                    {c[0].toUpperCase() + c.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            <div className="panel-actions">
              <button className="button primary" disabled={busy || !list} onClick={() => void offer()}>
                Offer it to anyone
              </button>
            </div>
            <form
              className="challenge-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim()) void offer(name.trim());
              }}
            >
              <input ref={nameField} value={name} placeholder="Player name" aria-label="Player to ask" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={20} onChange={(e) => setName(e.target.value)} />
              <button className="button" type="submit" disabled={busy || !list || !name.trim()}>
                Ask
              </button>
            </form>
            <p className="muted small">These games are not rated. Whoever lets the time pass loses.</p>
          </div>
        </div>

        <div className="online-column">
          {toMe.length > 0 && (
            <div className="panel">
              <div className="panel-head">
                <strong>Asked for a game</strong>
              </div>
              {toMe.map((o) => (
                <div className="list-row" key={o.id}>
                  <span>
                    <strong>{o.from}</strong> {about(o)}
                  </span>
                  <span className="row-actions">
                    <button className="button primary" disabled={busy} onClick={() => void accept(o)}>
                      Accept
                    </button>
                    <button className="button" disabled={busy} onClick={() => void drop(o)}>
                      Decline
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="panel">
            <div className="panel-head">
              <strong>Your move</strong>
              <span className="tag">{yours.length}</span>
            </div>
            {yours.length ? rows(yours, 'Play', true) : <p className="muted small">{list ? 'No game waits for you.' : error ? 'Not loaded.' : 'Loading…'}</p>}
          </div>
          {theirs.length > 0 && (
            <div className="panel">
              <div className="panel-head">
                <strong>Waiting for them</strong>
                <span className="tag">{theirs.length}</span>
              </div>
              {rows(theirs, 'Look')}
            </div>
          )}
          {(anyone.length > 0 || mine.length > 0) && (
            <div className="panel">
              <div className="panel-head">
                <strong>Open offers</strong>
              </div>
              {anyone.map((o) => (
                <div className="list-row" key={o.id}>
                  <span>
                    <strong>{o.from}</strong> {about(o)}
                  </span>
                  <button className="button" disabled={busy} onClick={() => void accept(o)}>
                    Accept
                  </button>
                </div>
              ))}
              {mine.map((o) => (
                <div className="list-row" key={o.id}>
                  <span>
                    {o.to ? (
                      <>
                        You asked <strong>{o.to}</strong>
                      </>
                    ) : (
                      'Yours, to anyone'
                    )}{' '}
                    {about(o)}
                  </span>
                  <button className="button" disabled={busy} onClick={() => void drop(o)}>
                    Take back
                  </button>
                </div>
              ))}
            </div>
          )}
          {over.length > 0 && (
            <div className="panel">
              <div className="panel-head">
                <strong>Finished</strong>
              </div>
              {rows(over, 'Look')}
              <p className="muted small">They stay here for 90 days. To keep one, open it, choose Analyse and save it.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function OneGame({ id, shell, active, ask, onClose }: { id: string; shell: Shell; active: boolean; ask: Ask; onClose: () => void }) {
  const [game, setGame] = useState<MailGameFull | null>(null);
  /** When `game.left` was said. */
  const [at, setAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** The move on the board that was not sent yet. */
  const [draft, setDraft] = useState<(MoveJson & { ply: number }) | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const flipped = useFlip(active, id);
  const guard = usePopupGuard();

  const take = useCallback((g: MailGameFull) => {
    setGame(g);
    setAt(Date.now());
    setError(null);
    // A move thought up for an earlier position is not for this one.
    setDraft((d) => (d && d.ply === g.moves.length && g.ended === null ? d : null));
  }, []);
  const load = useCallback(async () => {
    try {
      const g = await ask((m) => m.game(id));
      // An answer that comes in after a move was sent is from before it.
      if (!sending.current) take(g);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ask, id, take]);
  useEffect(() => (active ? every(GAME_EVERY, load, 0) : undefined), [active, load]);

  async function act(what: (m: Mail) => Promise<MailGameFull>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      take(await ask(what));
      setViewPly(null);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
      sending.current = false;
      await load();
    }
    sending.current = false;
    setBusy(false);
  }

  const total = game?.moves.length ?? 0;
  const live = viewPly === null || viewPly >= total;
  const shown = live ? total : viewPly;
  const fenNow = game ? (total ? game.moves[total - 1].fen : START_FEN) : null;
  const fen = !game ? START_FEN : live ? (draft?.fen ?? fenNow!) : shown === 0 ? START_FEN : game.moves[shown - 1].fen;
  useEffect(() => {
    let on = true;
    call<PositionJson>('position', { fen })
      .then((p) => on && setPosition(p))
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [fen]);

  if (!game) {
    return (
      <div className="page narrow">
        <Head />
        <p className={error ? 'banner error' : 'muted'} role={error ? 'alert' : undefined}>
          {error ?? 'Loading the game…'}
        </p>
        <button className="button" onClick={onClose}>
          Back to the list
        </button>
      </div>
    );
  }

  const them = otherSide(game.you);
  const orientation: Color = (game.you === 'black') === flipped ? 'w' : 'b';
  const topSide: MailSide = orientation === 'w' ? 'black' : 'white';
  const over = game.ended !== null;
  const myTurn = !over && game.turn === game.you;
  const left = Math.max(0, (game.left ?? 0) - (Date.now() - at) / 1000);
  const uci = live ? (draft?.uci ?? game.moves[total - 1]?.uci) : game.moves[shown - 1]?.uci;
  const ending = over ? endingFromServer(game.result, game.reason, game.fen) : null;
  const goTo = (ply: number) => {
    const p = Math.max(0, Math.min(total, ply));
    setViewPly(p === total ? null : p);
  };

  async function choose(move: string) {
    if (!myTurn || busy || draft || !fenNow) return;
    try {
      const r = await call<PlayResult>('play', { fen: fenNow, uci: move });
      setDraft({ uci: r.uci, san: r.san, fen: r.position.fen, ply: total });
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  const player = (s: MailSide): PlayerSide => ({
    color: sideColor(s),
    name: game[s],
    you: s === game.you,
    note: !over && game.turn === s ? `${timeLeft(left)} left` : undefined,
  });

  const back: GameAction = { id: 'list', label: 'All games', text: true, onClick: onClose };
  const style: GameAction = { id: 'board-style', label: 'Board style', icon: 'palette', onClick: shell.openBoardSettings };
  const played = { own: true, orientation, startFen: START_FEN, moves: game.moves, title: `${game.white} – ${game.black} (${game.result ?? '*'})` };
  const actions: GameAction[] = over
    ? [
        { id: 'review', label: 'Review', icon: 'search', text: true, primary: true, disabled: total === 0, onClick: () => shell.reviewGame(played) },
        {
          id: 'analyse',
          label: 'Analyse',
          icon: 'board',
          text: true,
          disabled: total === 0,
          onClick: () => shell.openInAnalysis(played),
        },
        back,
        style,
      ]
    : [
        {
          id: 'draw',
          label: game.draw === game.you ? 'Draw offered' : 'Offer a draw',
          glyph: '½',
          disabled: busy || game.draw !== null || total < 2,
          confirm: { question: 'Offer a draw?', choices: [{ label: 'Yes, offer', onPick: () => void act((m) => m.draw(id, true)) }] },
        },
        {
          id: 'resign',
          label: total < 2 ? 'Call it off' : 'Resign',
          icon: total < 2 ? 'x' : 'flag',
          danger: total >= 2,
          disabled: busy,
          confirm: {
            question: total < 2 ? 'Call this game off?' : 'Resign this game?',
            choices: [{ label: total < 2 ? 'Yes, call it off' : 'Yes, resign', danger: total >= 2, onPick: () => void act((m) => m.resign(id)) }],
          },
        },
        back,
        style,
      ];

  const status = (
    <>
      {over ? (
        <div className="game-result" role="status">
          <strong>{game.result === '1/2-1/2' ? '½–½' : (game.result ?? '*')}</strong>
          <span>{ending ? endingText(ending, { w: game.white, b: game.black }) : 'Game over'}</span>
        </div>
      ) : draft && live ? (
        <div className="offer">
          <span>
            Play <strong>{draft.san}</strong>?
          </span>
          <button
            className="button primary"
            disabled={busy}
            onPointerDown={() => guard.down('send')}
            onClick={(e) => guard.counts('send', e) && void act((m) => m.move(id, draft.uci, draft.ply))}
          >
            {busy ? 'Sending…' : 'Send move'}
          </button>
          <button className="button" disabled={busy} onClick={() => setDraft(null)}>
            Take back
          </button>
        </div>
      ) : !live ? (
        <button className="link small" onClick={() => goTo(total)}>
          You are looking at an earlier move. Back to the game
        </button>
      ) : game.draw === them ? (
        <div className="offer">
          <span>{game[them]} offers a draw.</span>
          <button className="button primary" disabled={busy} onPointerDown={() => guard.down('yes')} onClick={(e) => guard.counts('yes', e) && void act((m) => m.draw(id, true))}>
            Accept
          </button>
          <button className="button" disabled={busy} onClick={() => void act((m) => m.draw(id, false))}>
            Decline
          </button>
        </div>
      ) : (
        <span className={myTurn ? 'your-move' : 'muted small'}>{myTurn ? 'Your move' : `Waiting for ${game[them]}`}</span>
      )}
      {error && (
        <span className="muted small" role="alert">
          {error}
        </span>
      )}
    </>
  );

  return (
    <div className="game-host">
      <GameLayout
        fen={fen}
        gameKey={id}
        board={
          <Board
            fen={fen}
            orientation={orientation}
            legal={live && myTurn && !draft && !busy && position?.fen === fen && turnOf(fen) === sideColor(game.you) ? position.legal : []}
            onMove={(m) => void choose(m)}
            lastMove={uci ? { from: uci.slice(0, 2), to: uci.slice(2, 4) } : null}
            checkSquare={position?.fen === fen ? position.check_square : null}
          />
        }
        top={player(topSide)}
        bottom={player(otherSide(topSide))}
        moves={<MoveList startFen={START_FEN} moves={game.moves} current={shown} onSelect={goTo} result={over ? game.result : null} empty="White to play." />}
        nav={{ ply: shown, total, go: goTo }}
        actions={actions}
        status={status}
        aside={
          <div className="panel game-info">
            <div className="game-info-head">
              <Icon name="globe" size={22} />
              <span>
                <strong>Against {game[them]}</strong>
                <span className="muted small">{daysLabel(game.days)} a move · Not rated</span>
              </span>
            </div>
          </div>
        }
      />
    </div>
  );
}
