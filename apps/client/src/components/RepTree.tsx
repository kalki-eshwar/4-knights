// An opening tree to walk through: the position on a board, the moves from
// there beside it, and the whole tree below to jump into.

import { useEffect, useMemo, useState } from 'react';
import { call } from '../api';
import { moveLabel, START_FEN } from '../chess';
import { fenOf, fitting, pathTo, type RepNode } from '../shell/repTree';
import type { Color, PositionJson } from '../types';
import { Board } from './Board';

interface Props {
  root: RepNode;
  color: Color;
  /** What is counted: "game" or "line". */
  unit: string;
  /** Leaves a branch out; without it the tree is only looked at. */
  onLeaveOut?: (n: RepNode) => void;
}

const label = (n: RepNode) => `${moveLabel(START_FEN, n.ply - 1)} ${n.move!.san}`;

export function RepTree({ root, color, unit, onLeaveOut }: Props) {
  const [key, setKey] = useState('');
  const whole = useMemo(() => fitting(root, 1200), [root]);
  const path = pathTo(root, key);
  const at = path[path.length - 1];
  const fen = fenOf(at);
  const [position, setPosition] = useState<PositionJson | null>(null);
  useEffect(() => {
    let on = true;
    call<PositionJson>('position', { fen }).then(
      (p) => on && setPosition(p),
      () => undefined,
    );
    return () => void (on = false);
  }, [fen]);
  const here = position?.fen === fen ? position : null;
  const mine = at.ply % 2 === (color === 'w' ? 0 : 1);
  const total = at.next.reduce((n, x) => n + x.count, 0) || 1;
  const units = (n: number) => `${n.toLocaleString()} ${n === 1 ? unit : `${unit}s`}`;

  return (
    <div className="rep-tree">
      <div className="rep-tree-board">
        <Board
          fen={fen}
          orientation={color}
          legal={here ? here.legal.filter((l) => at.next.some((n) => n.move!.uci === l.uci)) : []}
          onMove={(uci) => at.next.some((n) => n.move!.uci === uci) && setKey(at.key ? `${at.key} ${uci}` : uci)}
          lastMove={at.move ? { from: at.move.uci.slice(0, 2), to: at.move.uci.slice(2, 4) } : null}
          checkSquare={here?.check_square ?? null}
        />
      </div>
      <div className="rep-tree-side">
        <div className="rep-path" aria-label="Moves to here">
          <button className={`link ${at.ply === 0 ? 'on' : ''}`} onClick={() => setKey('')}>
            Start
          </button>
          {path.slice(1).map((n) => (
            <button key={n.key} className={`link ${n === at ? 'on' : ''}`} onClick={() => setKey(n.key)}>
              {n.ply % 2 === 1 ? label(n) : n.move!.san}
            </button>
          ))}
        </div>
        <div className="rep-next">
          <div className="book-moves-head">
            <strong>{at.next.length === 0 ? 'The line ends here' : mine ? 'You play' : 'They may play'}</strong>
            <span className="muted small">{units(at.count)}</span>
          </div>
          {at.next.map((n) => (
            <div className="rep-next-row" key={n.key}>
              <button className="book-row" onClick={() => setKey(n.key)}>
                <strong>{label(n)}</strong>
                <span className="book-bar" aria-hidden="true">
                  <i style={{ width: `${Math.max(3, (n.count / total) * 100)}%` }} />
                </span>
                <span className="muted small">{units(n.count)}</span>
              </button>
              {onLeaveOut && (
                <button className="button ghost small" onClick={() => onLeaveOut(n)} title={`Leave out ${label(n)} and everything after it`}>
                  Leave out
                </button>
              )}
            </div>
          ))}
          {mine && at.next.length > 1 && <p className="muted small">You have {at.next.length} moves here. One is easier to remember{onLeaveOut ? ': leave out the others' : ''}.</p>}
        </div>
        <div className="rep-whole" aria-label="The whole tree">
          {whole.least > 1 && <p className="muted small">Only moves played in at least {whole.least} {unit}s are listed here. Step through the moves above for the others.</p>}
          <Branch node={whole.tree} at={key} onPick={setKey} />
        </div>
      </div>
    </div>
  );
}

/** Moves in a row until there is a choice; then each choice on a line of its own, indented. */
function Branch({ node, at, onPick }: { node: RepNode; at: string; onPick: (key: string) => void }) {
  const run: RepNode[] = [];
  let n = node;
  if (n.move) run.push(n);
  while (n.next.length === 1) run.push((n = n.next[0]));
  return (
    <>
      {run.map((m, i) => (
        <button key={m.key} className={`rep-move ${m.key === at ? 'on' : ''}`} onClick={() => onPick(m.key)}>
          {i === 0 || m.ply % 2 === 1 ? label(m) : m.move!.san}
        </button>
      ))}
      {n.next.length > 1 && (
        <ul>
          {n.next.map((c) => (
            <li key={c.key}>
              <Branch node={c} at={at} onPick={onPick} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
