// Friends: who is here, who asks to be a friend, and the profile of anybody
// with an account: how their games went, their ratings and their latest games.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { AccountForm } from '../components/AccountForm';
import { Icon } from '../components/Icon';
import { Switch } from '../components/Switch';
import { CATEGORY_NAME, ratingLabel, timeLabel, type Category } from '../online';
import { myServer, sessionEnded, useAccount } from '../shell/cloud/account';
import { CloudError } from '../shell/cloud/server';
import { every } from '../shell/every';
import { onlineLink } from '../shell/links';
import { mailAsk, onlineAsk, profileAsk, useAsked } from '../shell/onlineAsk';
import { fetchOnlineGame, lineOfOnlineGame } from '../shell/onlineGame';
import { endings, People as Api, percent, reasonText, scoreOf, wentFor, type PeopleList, type Person, type PlayedGame, type Profile, type Score } from '../shell/people';
import { setAsks } from '../shell/serverWatch';

const EVERY = 30_000;
const CATEGORIES: Category[] = ['bullet', 'blitz', 'rapid', 'classical'];
type Ask = <T>(what: (api: Api) => Promise<T>) => Promise<T>;

/** Runs a request as whoever is signed in, and notices when they no longer are. */
function useAskPeople(): Ask {
  const token = useAccount().session?.token;
  return useCallback(
    async (what) => {
      const server = myServer();
      if (!server) throw new Error('Sign in first.');
      try {
        return await what(new Api(server));
      } catch (e) {
        if (e instanceof CloudError && e.status === 401 && token) sessionEnded(token);
        throw e;
      }
    },
    [token],
  );
}

export function People({ shell, active }: { shell: Shell; active: boolean }) {
  const account = useAccount();
  const me = account.session && !account.ended ? account.session.name : null;
  if (!me) {
    return (
      <div className="page narrow">
        <Head />
        <div className="panel">
          <p>Friends and profiles need an account. It is free, and also for rated games.</p>
          <AccountForm key={account.session?.name ?? ''} name={account.session?.name} start={account.session ? 'login' : 'register'} />
        </div>
      </div>
    );
  }
  return <Signed key={me} me={me} shell={shell} active={active} />;
}

function Head() {
  return (
    <div className="page-head">
      <div>
        <h1>Friends</h1>
        <p className="muted">See who is online, watch their games, and look at anybody’s results.</p>
      </div>
    </div>
  );
}

const doing = (p: Person) => (p.game ? 'Playing now' : p.here || p.ready ? 'Online' : 'Offline');
const order = (p: Person) => (p.game ? 0 : p.here || p.ready ? 1 : 2);
const sortPeople = (list: Person[]) => [...list].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));

/** Watch or challenge, whichever goes now. */
export function Join({ shell, p, small }: { shell: Shell; p: Person; small?: boolean }) {
  if (p.game) {
    const game = p.game;
    return (
      <button className={small ? 'button' : 'button primary'} onClick={() => (onlineAsk.ask({ watch: game }), shell.go('online', 'play'))}>
        Watch
      </button>
    );
  }
  if (p.ready) {
    return (
      <button
        className={small ? 'button' : 'button primary'}
        onClick={() => (onlineAsk.ask({ challenge: p.name }), shell.go('online', 'play'))}
      >
        Challenge
      </button>
    );
  }
  return null;
}

function Signed({ me, shell, active }: { me: string; shell: Shell; active: boolean }) {
  const ask = useAskPeople();
  const [list, setList] = useState<PeopleList | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Whose profile is shown; null: only the list (on a phone), and one's own beside it. */
  const [who, setWho] = useState<string | null>(null);
  /** Counted up when something changed, so that the profile is read again. */
  const [version, setVersion] = useState(0);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const wanted = useAsked(profileAsk);
  useEffect(() => {
    if (!wanted) return;
    profileAsk.take();
    setWho(wanted);
  }, [wanted]);

  const load = useCallback(async () => {
    try {
      const l = await ask((a) => a.list());
      setList(l);
      setAsks(l.asks.length);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ask]);
  useEffect(() => (active ? every(EVERY, load, 0) : undefined), [active, load]);

  const act = useCallback(
    async (what: (a: Api) => Promise<void>, done?: string) => {
      setBusy(true);
      try {
        await ask(what);
        if (done) shell.notify(done, 'success');
      } catch (e) {
        shell.notify((e as Error).message, 'error');
      }
      await load();
      setVersion((v) => v + 1);
      setBusy(false);
    },
    [ask, load, shell.notify], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const rows = (people: Person[]) =>
    sortPeople(people).map((p) => (
      <div className="list-row" key={p.name}>
        <button className="person" aria-pressed={who === p.name} onClick={() => setWho(p.name)}>
          <span className={`here-dot ${p.game ? 'playing' : p.here || p.ready ? 'on' : ''}`} aria-hidden />
          <span>
            <strong>{p.name}</strong>
            <span className="muted small">{doing(p)}</span>
          </span>
        </button>
        <Join shell={shell} p={p} small />
      </div>
    ));
  const others = (list?.following ?? []).filter((p) => !list?.friends.some((f) => f.name === p.name));

  return (
    <div className={`page online people ${who ? 'one' : ''}`}>
      <Head />
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      <div className="online-grid people-grid">
        <div className="online-column people-list">
          <div className="panel">
            <form
              className="challenge-form"
              onSubmit={(e) => {
                e.preventDefault();
                const n = name.trim();
                if (!n) return;
                setWho(n);
                setVersion((v) => v + 1);
                setName('');
              }}
            >
              <input value={name} placeholder="Find a player by name" aria-label="Player name" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={20} onChange={(e) => setName(e.target.value)} />
              <button className="button" type="submit" disabled={!name.trim()}>
                Look up
              </button>
            </form>
          </div>
          {!!list?.asks.length && (
            <div className="panel">
              <div className="panel-head">
                <strong>Ask to be your friend</strong>
                <span className="tag">{list.asks.length}</span>
              </div>
              {list.asks.map((n) => (
                <div className="list-row" key={n}>
                  <button className="person" onClick={() => setWho(n)}>
                    <strong>{n}</strong>
                  </button>
                  <span className="row-actions">
                    <button className="button primary" disabled={busy} onClick={() => void act((a) => a.friend(n, true), `You and ${n} are friends.`)}>
                      Accept
                    </button>
                    <button className="button" disabled={busy} onClick={() => void act((a) => a.friend(n, false))}>
                      Decline
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="panel">
            <div className="panel-head">
              <strong>
                <Icon name="users" /> Your friends
              </strong>
              {!!list?.friends.length && <span className="tag">{list.friends.length}</span>}
            </div>
            {list ? rows(list.friends) : !error && <p className="muted small">Loading…</p>}
            {list?.friends.length === 0 && <p className="muted small">Nobody yet. Look a player up by name and choose Add friend.</p>}
            {!!list?.asked.length && (
              <p className="muted small">
                Waiting for an answer from{' '}
                {list.asked.map((n, i) => (
                  <span key={n}>
                    {i > 0 && ', '}
                    <button className="link" onClick={() => setWho(n)}>
                      {n}
                    </button>
                  </span>
                ))}
                .
              </p>
            )}
          </div>
          {others.length > 0 && (
            <div className="panel">
              <div className="panel-head">
                <strong>
                  <Icon name="bulb" /> You follow
                </strong>
                <span className="tag">{others.length}</span>
              </div>
              {rows(others)}
            </div>
          )}
          {list && (
            <div className="panel">
              <div className="switch-line">
                <span>
                  Show others when I am online
                  <span className="muted small">Your results can be seen either way.</span>
                </span>
                <Switch on={!list.hidden} disabled={busy} label="Show others when I am online" onChange={(on) => void act((a) => a.hide(!on))} />
              </div>
              {list.blocked.length > 0 && (
                <p className="muted small">
                  Blocked:{' '}
                  {list.blocked.map((n, i) => (
                    <span key={n}>
                      {i > 0 && ', '}
                      <button className="link" onClick={() => setWho(n)}>
                        {n}
                      </button>
                    </span>
                  ))}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="online-column people-profile">
          <OneProfile key={who ?? me} name={who ?? me} version={version} shell={shell} active={active} ask={ask} act={act} busy={busy} onBack={who ? () => setWho(null) : undefined} />
        </div>
      </div>
    </div>
  );
}

function OneProfile({ name, version, shell, active, ask, act, busy, onBack }: { name: string; version: number; shell: Shell; active: boolean; ask: Ask; act: (what: (a: Api) => Promise<void>, done?: string) => Promise<void>; busy: boolean; onBack?: () => void }) {
  const [p, setP] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Ending a friendship or blocking somebody is asked about first. */
  const [sure, setSure] = useState<'unfriend' | 'block' | null>(null);
  const load = useCallback(async () => {
    try {
      setP(await ask((a) => a.profile(name)));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ask, name]);
  useEffect(() => (active ? every(EVERY * 2, load, 0) : undefined), [active, load, version]);

  const back = onBack && (
    <button className="button people-back" onClick={onBack}>
      <Icon name="prev" /> Friends
    </button>
  );
  if (!p) {
    return (
      <div className="panel">
        {back}
        <p className="muted" role={error ? 'alert' : 'status'}>
          {error ?? 'Loading…'}
        </p>
      </div>
    );
  }
  const r = p.relation;
  const n = p.name;
  const all = scoreOf(p.record);
  const against = p.with_you && p.with_you.won + p.with_you.drawn + p.with_you.lost > 0 ? { ...p.with_you, games: p.with_you.won + p.with_you.drawn + p.with_you.lost } : null;
  const decide = sure === 'block' ? () => act((a) => a.block(n, true), `${n} is blocked.`) : () => act((a) => a.friend(n, false));
  return (
    <>
      <div className="panel">
        {back}
        <div className="profile-head">
          <h2>{n}</h2>
          <span className="muted">
            {p.you ? 'This is you' : doing(p)}
            {p.since !== null && ` · member since ${new Date(p.since * 1000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}`}
          </span>
        </div>
        {!p.you && !r.blocked && (
          <div className="panel-actions">
            <Join shell={shell} p={p} />
            {r.asks ? (
              <button className="button primary" disabled={busy} onClick={() => void act((a) => a.friend(n, true), `You and ${n} are friends.`)}>
                Accept as friend
              </button>
            ) : r.friend ? null : r.asked ? (
              <button className="button" disabled={busy} onClick={() => void act((a) => a.friend(n, false))}>
                Take back your request
              </button>
            ) : (
              <button className="button" disabled={busy} onClick={() => void act((a) => a.friend(n, true), `${n} sees your request the next time they look.`)}>
                <Icon name="plus" /> Add friend
              </button>
            )}
            <button className="button" disabled={busy} aria-pressed={r.following} onClick={() => void act((a) => a.follow(n, !r.following))}>
              {r.following ? 'Stop following' : 'Follow'}
            </button>
            <button className="button" onClick={() => (mailAsk.ask(n), shell.go('correspondence', 'play'))}>
              Correspondence game
            </button>
          </div>
        )}
        {!p.you && !r.blocked && p.here && !p.ready && !p.game && <p className="muted small">You can challenge {n} once they have Play → 4Knights server open.</p>}
        {!p.you &&
          (sure ? (
            <div className="sure" role="alert">
              <span>{sure === 'block' ? `Block ${n}? They cannot challenge you, ask to be friends or see when you are online.` : `Stop being friends with ${n}?`}</span>
              <span className="row-actions">
                <button className="button primary" disabled={busy} onClick={() => (setSure(null), void decide())}>
                  {sure === 'block' ? 'Block' : 'End friendship'}
                </button>
                <button className="button" onClick={() => setSure(null)}>
                  Cancel
                </button>
              </span>
            </div>
          ) : (
            <p className="muted small">
              {r.blocked ? (
                <>
                  You blocked {n}.{' '}
                  <button className="link" disabled={busy} onClick={() => void act((a) => a.block(n, false))}>
                    Unblock
                  </button>
                </>
              ) : (
                <>
                  {r.friend && (
                    <>
                      You are friends.{' '}
                      <button className="link" onClick={() => setSure('unfriend')}>
                        End friendship
                      </button>
                      {' · '}
                    </>
                  )}
                  <button className="link" onClick={() => setSure('block')}>
                    Block
                  </button>
                </>
              )}
            </p>
          ))}
      </div>

      <div className="panel">
        <div className="panel-head">
          <strong>Results</strong>
          <span className="muted small">
            {all.games.toLocaleString()} {all.games === 1 ? 'game' : 'games'}
          </span>
        </div>
        {all.games === 0 ? (
          <p className="muted small">{p.you ? 'You have' : `${n} has`} not finished a game here yet.</p>
        ) : (
          <>
            <div className="score-tiles">
              {(['won', 'drawn', 'lost'] as const).map((w) => (
                <div key={w}>
                  <span className="muted small">
                    <i className={`went-key ${w}`} aria-hidden /> {w[0].toUpperCase() + w.slice(1)}
                  </span>
                  <strong>{all[w].toLocaleString()}</strong>
                </div>
              ))}
              <div>
                <span className="muted small">Score</span>
                <strong>{percent(all)}%</strong>
              </div>
            </div>
            <WentBar s={all} />
            <table className="report went-table">
              <thead>
                <tr>
                  <th />
                  <th>Games</th>
                  <th>Won</th>
                  <th>Drawn</th>
                  <th>Lost</th>
                  <th>Score</th>
                </tr>
              </thead>
              <tbody>
                <Row label="As White" s={scoreOf(p.record, (c) => c.side === 'white')} />
                <Row label="As Black" s={scoreOf(p.record, (c) => c.side === 'black')} />
                {CATEGORIES.map((c) => (
                  <Row key={c} label={CATEGORY_NAME[c]} s={scoreOf(p.record, (x) => x.category === c)} />
                ))}
                {against && <Row label="You against them" s={against} />}
              </tbody>
            </table>
            <div className="two-col ends">
              {(['won', 'lost'] as const).map((w) => {
                const list = endings(p.record, w);
                return (
                  list.length > 0 && (
                    <div key={w}>
                      <strong>How games were {w}</strong>
                      <ul className="plain-list">
                        {list.map((e) => (
                          <li key={e.reason}>
                            <span>{reasonText(e.reason)}</span>
                            <span className="muted">{e.games}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )
                );
              })}
            </div>
          </>
        )}
      </div>

      <Ratings p={p} />

      {p.games.length > 0 && (
        <div className="panel">
          <div className="panel-head">
            <strong>Latest games</strong>
          </div>
          {p.games.map((g) => (
            <Played key={g.id} g={g} name={n} shell={shell} />
          ))}
        </div>
      )}
    </>
  );
}

function Row({ label, s }: { label: string; s: Score }) {
  if (!s.games) return null;
  return (
    <tr>
      <td>{label}</td>
      <td>{s.games}</td>
      <td>{s.won}</td>
      <td>{s.drawn}</td>
      <td>{s.lost}</td>
      <td>{percent(s)}%</td>
    </tr>
  );
}

function WentBar({ s }: { s: Score }) {
  return (
    <div className="went-bar" role="img" aria-label={`${s.won} won, ${s.drawn} drawn, ${s.lost} lost`}>
      {(['won', 'drawn', 'lost'] as const).map((w) => s[w] > 0 && <span key={w} className={w} style={{ flexGrow: s[w] }} title={`${s[w]} ${w}, ${Math.round((s[w] / s.games) * 100)}%`} />)}
    </div>
  );
}

function Played({ g, name, shell }: { g: PlayedGame; name: string; shell: Shell }) {
  const [busy, setBusy] = useState(false);
  const went = wentFor(g, name);
  async function open() {
    const server = myServer();
    if (!server) return;
    setBusy(true);
    try {
      shell.openInAnalysis(lineOfOnlineGame(await fetchOnlineGame(server, g.id)));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
    setBusy(false);
  }
  const share = () => {
    const site = myServer()?.base;
    if (site) shell.shareLink(`${g.white} – ${g.black}`, [{ id: 'online', label: 'The game', about: 'Whoever opens the link can play through the game.', make: async () => ({ link: onlineLink(site, g.id) }) }]);
  };
  return (
    <div className="list-row">
      <button className="person" disabled={busy} title="Open on the analysis board" onClick={() => void open()}>
        <i className={`went-key ${went}`} aria-hidden />
        <span>
          <strong>
            {g.white} – {g.black}
          </strong>
          <span className="muted small">
            {went[0].toUpperCase() + went.slice(1)}, {reasonText(g.reason).toLowerCase()} · {timeLabel(g.time)}
            {g.rated ? '' : ' casual'} · {new Date(g.ended * 1000).toLocaleDateString()}
          </span>
        </span>
      </button>
      <button className="icon-button" title="Share" aria-label={`Share ${g.white} – ${g.black}`} onClick={share}>
        <Icon name="link" />
      </button>
    </div>
  );
}

function Ratings({ p }: { p: Profile }) {
  const with_history = CATEGORIES.filter((c) => (p.history[c]?.length ?? 0) > 1);
  const [chosen, setChosen] = useState<Category | null>(null);
  // The one with the most rated games first.
  const category = chosen && with_history.includes(chosen) ? chosen : with_history.reduce<Category | null>((a, c) => (a && p.history[a]!.length >= p.history[c]!.length ? a : c), null);
  if (!p.ratings.some((r) => r.games > 0)) return null;
  return (
    <div className="panel">
      <div className="panel-head">
        <strong>Ratings</strong>
      </div>
      <div className="rating-chips">
        {p.ratings.map((r) => {
          const inside = (
            <>
              <span className="muted small">{CATEGORY_NAME[r.category]}</span>
              <strong>{r.games ? ratingLabel(r.rating, r.provisional) : '–'}</strong>
              <span className="muted small">
                {r.games} {r.games === 1 ? 'game' : 'games'}
              </span>
            </>
          );
          return with_history.includes(r.category) ? (
            <button key={r.category} className={`rating-chip ${category === r.category ? 'active' : ''}`} aria-pressed={category === r.category} onClick={() => setChosen(r.category)}>
              {inside}
            </button>
          ) : (
            <div key={r.category} className="rating-chip">
              {inside}
            </div>
          );
        })}
      </div>
      {category && <RatingLine key={category} label={CATEGORY_NAME[category]} points={p.history[category]!} />}
    </div>
  );
}

const W = 640;
const H = 190;
/** The rating after each rated game, one step per game. */
function RatingLine({ label, points }: { label: string; points: [number, number][] }) {
  const svg = useRef<SVGSVGElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const values = points.map((x) => x[1]);
  const lo = Math.floor((Math.min(...values) - 10) / 50) * 50;
  const hi = Math.max(lo + 100, Math.ceil((Math.max(...values) + 10) / 50) * 50);
  const x = (i: number) => 44 + (i / (points.length - 1)) * (W - 56);
  const y = (v: number) => 10 + (1 - (v - lo) / (hi - lo)) * (H - 36);
  const date = (i: number) => new Date(points[i][0] * 1000).toLocaleDateString();
  const move = (e: React.PointerEvent) => {
    const box = svg.current!.getBoundingClientRect();
    const i = Math.round(((((e.clientX - box.left) / box.width) * W - 44) / (W - 56)) * (points.length - 1));
    setAt(Math.max(0, Math.min(points.length - 1, i)));
  };
  const shown = at ?? points.length - 1;
  return (
    <figure className="rating-line">
      <figcaption>
        {label}: <strong>{values[shown]}</strong> <span className="muted small">{at === null ? 'now' : `on ${date(at)}`}</span>
      </figcaption>
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label} rating over ${points.length} rated games, from ${values[0]} to ${values[values.length - 1]}`} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}>
        {[lo, (lo + hi) / 2, hi].map((v) => (
          <g key={v}>
            <line x1={44} x2={W - 12} y1={y(v)} y2={y(v)} className="rating-grid" />
            <text x={38} y={y(v) + 4} textAnchor="end" className="graph-label">
              {v}
            </text>
          </g>
        ))}
        {at !== null && <line x1={x(at)} x2={x(at)} y1={10} y2={H - 26} className="rating-cross" />}
        <polyline points={points.map((q, i) => `${x(i)},${y(q[1])}`).join(' ')} className="graph-line" fill="none" strokeLinejoin="round" />
        <circle cx={x(shown)} cy={y(values[shown])} r={5} className="rating-dot" />
        <text x={44} y={H - 6} className="graph-label">
          {date(0)}
        </text>
        <text x={W - 12} y={H - 6} textAnchor="end" className="graph-label">
          {date(points.length - 1)}
        </text>
      </svg>
    </figure>
  );
}

/** On the Home screen: who of your friends is here. */
export function FriendsCard({ shell, active }: { shell: Shell; active: boolean }) {
  const account = useAccount();
  const ask = useAskPeople();
  const me = account.session && !account.ended ? account.session.name : null;
  const [list, setList] = useState<PeopleList | null>(null);
  useEffect(() => {
    setList(null);
    if (!me || !active) return;
    return every(
      60_000,
      async () => {
        const l = await ask((a) => a.list());
        setList(l);
        setAsks(l.asks.length);
      },
      0,
    );
  }, [me, active, ask]);
  const people = list ? sortPeople([...list.friends, ...list.following.filter((p) => !list.friends.some((f) => f.name === p.name))]) : [];
  const here = people.filter((p) => order(p) < 2);
  const open = () => shell.go('people', 'play');
  const look = (name: string) => (profileAsk.ask(name), open());
  return (
    <section className="friends-card">
      <button className="friends-card-main" onClick={open}>
        <Icon name="users" size={26} />
        <span>
          <strong>Friends</strong>
          <span className="muted small">
            {!me
              ? 'Make a free account to have friends, follow players and see anybody’s results.'
              : list?.asks.length
                ? `${list.asks.length === 1 ? `${list.asks[0]} asks` : `${list.asks.length} people ask`} to be your friend`
                : here.length
                  ? `${here.length} online now`
                  : people.length
                    ? 'Nobody is online right now'
                    : 'Find players, see their results and follow their games'}
          </span>
        </span>
      </button>
      {here.length > 0 && (
        <div className="friends-here">
          {here.slice(0, 6).map((p) => (
            <span className="friend-here" key={p.name}>
              <button className="person" onClick={() => look(p.name)}>
                <span className={`here-dot ${p.game ? 'playing' : 'on'}`} aria-hidden />
                <strong>{p.name}</strong>
                <span className="muted small">{doing(p)}</span>
              </button>
              <Join shell={shell} p={p} small />
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
