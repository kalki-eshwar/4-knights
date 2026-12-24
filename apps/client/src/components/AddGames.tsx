// Games become part of the repertoire: which side they are for, up to which
// move, and what of them; the tree shows what comes of it before it is added.

import { useMemo, useState } from 'react';
import type { Shell } from '../App';
import { useRepertoire } from '../repertoire';
import { linesOf, nameLines, newLines, pruned, treeOf, undecided } from '../shell/repTree';
import type { Color, MoveJson } from '../types';
import { RepTree } from './RepTree';

export interface RepGames {
  games: { moves: MoveJson[] }[];
  /** What the lines are called, unless the user says otherwise. */
  name: string;
  color: Color;
  /** Up to this move, counted as in the game's text. */
  upTo: number;
}

export function AddGames({ shell, from, onDone }: { shell: Shell; from: RepGames; onDone: () => void }) {
  const rep = useRepertoire();
  const [color, setColor] = useState<Color>(from.color);
  const longest = Math.max(1, Math.ceil(Math.max(0, ...from.games.map((g) => g.moves.length)) / 2));
  const [upTo, setUpTo] = useState(Math.min(from.upTo, longest, 40));
  // Of many games, what was played only once is mostly not a habit.
  const [least, setLeast] = useState(from.games.length >= 20 ? 2 : 1);
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const [name, setName] = useState(from.name);
  const whole = useMemo(() => treeOf(from.games, upTo * 2), [from.games, upTo]);
  const tree = useMemo(() => pruned(whole, out, least), [whole, out, least]);
  const lines = useMemo(() => linesOf(tree, color), [tree, color]);
  const fresh = newLines(lines, rep.lines, color);
  const choices = undecided(tree, color).length;

  function add() {
    const names = nameLines(name.trim() || from.name, fresh);
    fresh.forEach((l, i) => rep.add(names[i], color, l));
    shell.notify(`${fresh.length === 1 ? 'A line was' : `${fresh.length} lines were`} added to your repertoire as ${color === 'w' ? 'White' : 'Black'}`, 'success');
    onDone();
  }

  return (
    <div className="add-games">
      <div className="add-games-bar">
        <div className="field">
          <span>You play</span>
          <div className="segmented" role="radiogroup" aria-label="You play">
            {(['w', 'b'] as const).map((c) => (
              <button key={c} type="button" role="radio" aria-checked={color === c} className={color === c ? 'active' : ''} onClick={() => setColor(c)}>
                {c === 'w' ? 'White' : 'Black'}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span>Up to move</span>
          <input type="number" min={1} max={Math.min(longest, 40)} value={upTo} onChange={(e) => setUpTo(Math.max(1, Math.min(longest, 40, Math.round(Number(e.target.value)) || 1)))} />
        </label>
        {from.games.length > 1 && (
          <label className="field">
            <span>Moves played in at least</span>
            <select value={least} onChange={(e) => setLeast(Number(e.target.value))}>
              {[1, 2, 3, 5, 10, 20].filter((n) => n === 1 || n <= from.games.length).map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? '1 game (all)' : `${n} games`}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field add-games-name">
          <span>Name</span>
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={from.name} />
        </label>
      </div>
      {tree.next.length ? (
        <RepTree root={tree} color={color} unit="game" onLeaveOut={(n) => setOut(new Set([...out, n.key]))} />
      ) : (
        <p className="muted">Nothing is left of the {from.games.length === 1 ? 'game' : 'games'}. Take more moves, or bring back what you left out.</p>
      )}
      <div className="add-games-foot">
        <span className="muted small" role="status">
          {fresh.length === 0 ? (lines.length ? 'Your repertoire has all of this already.' : 'No line yet.') : `${fresh.length} new ${fresh.length === 1 ? 'line' : 'lines'}`}
          {lines.length > fresh.length && fresh.length > 0 ? `, ${lines.length - fresh.length} already there` : ''}
          {choices > 0 && fresh.length > 0 ? ` · in ${choices} ${choices === 1 ? 'position' : 'positions'} you have more than one move` : ''}
        </span>
        {out.size > 0 && (
          <button className="link small" onClick={() => setOut(new Set())}>
            Bring back what I left out
          </button>
        )}
        <button className="button primary" onClick={add} disabled={fresh.length === 0}>
          Add to repertoire
        </button>
      </div>
    </div>
  );
}
