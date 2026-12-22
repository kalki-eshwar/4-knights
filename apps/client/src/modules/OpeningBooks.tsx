// The books about single openings: what each is about, its chapters with the
// moves on a board, what masters played and how it went, and model games.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { bookKey, isShown, showBook, useBooks, type Book, type Chapter, type Guide, type ModelGame } from '../books';
import { START_FEN } from '../chess';
import { Board } from '../components/Board';
import { loadOpening, OPENING_BOOKS, type OpeningBook } from '../data/openingBooks';
import { practiseFirst, useRepertoire } from '../repertoire';
import { evalText } from '../shell/autoAnnotate';
import { setPref } from '../shell/prefs';
import { movesFromSan } from '../shell/sanLine';
import type { Color, MoveJson, PlayResult, PositionJson } from '../types';

const sideName = (s: Color) => (s === 'w' ? 'White' : 'Black');
const year = (date: string) => (/^\d{4}/.test(date) ? date.slice(0, 4) : '');

export function OpeningBooks({ shell, active, tabs }: { shell: Shell; active: boolean; tabs: ReactNode }) {
  const [side, setSide] = useState<'all' | Color>('all');
  const [open, setOpen] = useState<(Book & { guide: Guide }) | null>(null);

  async function show(o: OpeningBook) {
    try {
      setOpen(await loadOpening(o.id));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  if (open) return <GuideView key={open.guide.id} shell={shell} active={active} book={open} onClose={() => setOpen(null)} />;

  const offered = OPENING_BOOKS.filter((o) => side === 'all' || o.side === side);
  const groups = [...new Set(offered.map((o) => o.group))];
  return (
    <div className="page">
      <h1>Opening books</h1>
      {tabs}
      <p className="lead">One book for each opening: the ideas, the main lines with what masters played, and games to learn from.</p>
      <div className="segmented" role="radiogroup" aria-label="For which side">
        {(['all', 'w', 'b'] as const).map((s) => (
          <button key={s} role="radio" aria-checked={side === s} className={side === s ? 'active' : ''} onClick={() => setSide(s)}>
            {s === 'all' ? 'All' : `For ${sideName(s)}`}
          </button>
        ))}
      </div>
      {groups.map((g) => (
        <section key={g} aria-label={g}>
          <h2>{g}</h2>
          <div className="theme-grid">
            {offered
              .filter((o) => o.group === g)
              .map((o) => (
                <button key={o.id} className="card action" onClick={() => void show(o)}>
                  <strong>{o.name}</strong>
                  <span className="muted small">
                    For {sideName(o.side)} · {o.eco} · {o.chapters} chapters
                  </span>
                  <span className="muted small">{o.about}</span>
                </button>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function GuideView({ shell, active, book, onClose }: { shell: Shell; active: boolean; book: Book & { guide: Guide }; onClose: () => void }) {
  const { guide } = book;
  const [chapter, setChapter] = useState<Chapter | null>(null);
  /** The moves on the board, and how many of them are shown. */
  const [line, setLine] = useState<MoveJson[]>([]);
  const [at, setAt] = useState(0);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [flipped, setFlipped] = useState(false);
  const rep = useRepertoire();
  useBooks(); // to see it listed or not
  const run = useRef(0);
  const root = guide.root.length;
  const fen = at ? line[at - 1].fen : START_FEN;
  const moves = book.positions[bookKey(fen)] ?? [];
  const fail = (e: unknown) => shell.notify((e as Error).message, 'error');

  async function show(c: Chapter | null) {
    const id = ++run.current;
    try {
      const all = await movesFromSan([...guide.root, ...(c?.moves ?? [])].map((m) => m.san));
      if (id !== run.current) return;
      setChapter(c);
      setLine(all);
      setAt(c ? Math.min(root + 1, all.length) : all.length);
    } catch (e) {
      fail(e);
    }
  }
  useEffect(() => {
    void show(null);
    return () => void run.current++;
  }, [guide.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let on = true;
    call<PositionJson>('position', { fen })
      .then((p) => on && setPosition(p))
      .catch((e) => on && fail(e));
    return () => void (on = false);
  }, [fen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('[role=dialog]') || (e.target as HTMLElement).closest('input, select, textarea')) return;
      const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: line.length }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      setAt(Math.max(0, Math.min(line.length, to)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, at, line.length]);

  async function play(uci: string) {
    if (line[at]?.uci === uci) return setAt(at + 1);
    const id = ++run.current;
    try {
      const r = await call<PlayResult>('play', { fen, uci });
      if (id !== run.current) return;
      setLine([...line.slice(0, at), { uci: r.uci, san: r.san, fen: r.position.fen }]);
      setAt(at + 1);
    } catch (e) {
      fail(e);
    }
  }

  const known = useMemo(() => new Map(rep.lines.filter((l) => l.color === guide.side).map((l) => [l.moves.map((m) => m.uci).join(' '), l.id])), [rep.lines, guide.side]);
  const uciOf = (c: Chapter) => [...guide.root, ...c.moves].map((m) => m.uci).join(' ');

  /** Puts chapters in the repertoire, where they come back until they are known, and starts with the first. */
  async function practise(list: Chapter[]) {
    try {
      const ids: string[] = [];
      for (const c of list) {
        ids.push(known.get(uciOf(c)) ?? rep.add(`${book.name}: ${c.name}`, guide.side, await movesFromSan([...guide.root, ...c.moves].map((m) => m.san))));
      }
      if (ids.length) practiseFirst(ids[0]);
      setPref('trainerMode', 'lines');
      shell.go('trainer', 'prepare');
    } catch (e) {
      fail(e);
    }
  }

  async function openModel(g: ModelGame) {
    try {
      const all = await movesFromSan(g.moves.split(' '));
      shell.openInAnalysis({ startFen: START_FEN, moves: all, title: `${g.white} – ${g.black}${year(g.date) ? `, ${year(g.date)}` : ''}`, orientation: guide.side, cur: Math.min(all.length, root + (chapter?.moves.length ?? 0)) });
    } catch (e) {
      fail(e);
    }
  }

  const last = at ? line[at - 1].uci : null;
  const orientation: Color = flipped === (guide.side === 'w') ? 'b' : 'w';
  const own = [...guide.root, ...(chapter?.moves ?? [])];
  const strayed = line.length > 0 && line.some((m, i) => m.uci !== own[i]?.uci);
  const number = (i: number) => (i % 2 === 0 ? `${i / 2 + 1}. ` : i === root ? `${(i + 1) / 2}... ` : '');
  return (
    <div className="page trainer guide">
      <div className="trainer-board">
        <Board
          fen={fen}
          orientation={orientation}
          legal={position?.fen === fen ? position.legal : []}
          onMove={(uci) => void play(uci)}
          lastMove={last ? { from: last.slice(0, 2), to: last.slice(2, 4) } : null}
          checkSquare={position?.fen === fen ? position.check_square : null}
        />
      </div>
      <div className="trainer-side">
        <button className="link guide-back" onClick={() => (chapter ? void show(null) : onClose())}>
          ‹ {chapter ? book.name : 'All opening books'}
        </button>
        <h1>{chapter ? chapter.name : book.name}</h1>
        <p>{chapter ? chapter.note : guide.about}</p>

        <div className="guide-line notation" aria-label="Moves">
          {line.slice(chapter ? root : 0).map((m, k) => {
            const i = (chapter ? root : 0) + k;
            return (
              <button key={i} className={i + 1 === at ? 'active' : ''} aria-current={i + 1 === at} onClick={() => setAt(i + 1)}>
                {number(i)}
                {m.san}
              </button>
            );
          })}
        </div>
        <div className="trainer-buttons">
          <button className="button small" onClick={() => setAt(at - 1)} disabled={at === 0} aria-label="Back one move">
            ‹
          </button>
          <button className="button small" onClick={() => setAt(at + 1)} disabled={at >= line.length} aria-label="Forward one move">
            ›
          </button>
          <button className="button small" onClick={() => setFlipped(!flipped)}>
            Turn the board
          </button>
          {strayed && (
            <button className="button small" onClick={() => void show(chapter)}>
              Back to the line
            </button>
          )}
          <button className="button small" onClick={() => shell.openInAnalysis({ startFen: START_FEN, moves: line, title: chapter ? `${book.name}: ${chapter.name}` : book.name, orientation, cur: at })}>
            Analyse
          </button>
        </div>

        {moves.length > 0 ? (
          <table className="tree guide-moves">
            <thead>
              <tr>
                <th>Masters played</th>
                <th className="num">Games</th>
                <th className="num" title="White’s share of the points">
                  White scored
                </th>
                <th className="num">Engine</th>
              </tr>
            </thead>
            <tbody>
              {moves.map((m) => (
                <tr key={m.uci} onClick={() => void play(m.uci)} title={`Play ${m.san}`} className={line[at]?.uci === m.uci ? 'active' : ''}>
                  <td className="tree-move">{m.san}</td>
                  <td className="num">{m.games.toLocaleString()}</td>
                  <td className="num">{m.score == null || m.games < 5 ? '' : `${m.score}%`}</td>
                  <td className="num">{m.eval === undefined ? '' : evalText(m.eval)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted small">The book ends here. Analyse it to go on.</p>
        )}

        {chapter ? (
          <>
            <button className="button primary" onClick={() => void practise([chapter])}>
              Practise this line
            </button>
            {chapter.models.length > 0 && (
              <div>
                <h2 className="plans-title">Games to learn from</h2>
                <ul className="guide-games">
                  {chapter.models.map((g) => (
                    <li key={`${g.white}${g.black}${g.date}`}>
                      <button onClick={() => void openModel(g)}>
                        <strong>
                          {g.white} – {g.black}
                        </strong>
                        <span className="muted small">{[g.result, g.event, year(g.date)].filter(Boolean).join(' · ')}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <>
            <div>
              <h2 className="plans-title">Chapters</h2>
              <ul className="guide-games">
                {guide.chapters.map((c) => (
                  <li key={c.name}>
                    <button onClick={() => void show(c)}>
                      <strong>
                        {c.name}
                        {known.has(uciOf(c)) && <span className="tag">In your repertoire</span>}
                      </strong>
                      <span className="muted small">{c.games.toLocaleString()} games</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            {(['w', 'b'] as const).map((s) => (
              <div key={s}>
                <h2 className="plans-title">{sideName(s)}’s plans</h2>
                <ul className="plans">
                  {(s === 'w' ? guide.white : guide.black).map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            ))}
            <button className="button" onClick={() => void practise(guide.chapters)}>
              Practise the whole book as {sideName(guide.side)}
            </button>
            <label className="check">
              <input type="checkbox" checked={isShown(book.name)} onChange={(e) => showBook(book.name, e.target.checked)} />
              Show this book beside the analysis board
            </label>
          </>
        )}
      </div>
    </div>
  );
}
