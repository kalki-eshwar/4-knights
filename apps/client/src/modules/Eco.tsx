// ECO classification: names the opening of the game on the board and of the
// games in the open database, using a table of codes. The table is a free
// download (lichess-org/chess-openings); it is read once and kept.

import { useMemo, useState } from 'react';
import type { Shell } from '../App';
import { call, readTextFiles } from '../api';
import { storageGet, storageSet } from '../chess';
import { fetchHeaders } from '../shell/headers';
import { makeClassifier, nameOfCode, parseTsv, type EcoEntry } from '../shell/eco';
import type { GameHeader, GameJson } from '../types';

const SOURCE = 'https://github.com/lichess-org/chess-openings';
const RAW = ['a', 'b', 'c', 'd', 'e'].map((k) => `https://raw.githubusercontent.com/lichess-org/chess-openings/master/${k}.tsv`);

let table: EcoEntry[] = storageGet<EcoEntry[]>('sq.eco', []);

export function Eco({ shell }: { shell: Shell }) {
  const [rows, setRows] = useState<EcoEntry[]>(table);
  const [busy, setBusy] = useState<string | null>(null);
  const [counts, setCounts] = useState<{ code: string; name: string; n: number }[] | null>(null);
  const classify = useMemo(() => makeClassifier(rows), [rows]);

  function keep(next: EcoEntry[]) {
    table = next;
    storageSet('sq.eco', next);
    setRows(next);
  }

  async function download() {
    setBusy('Downloading…');
    try {
      const parts = await Promise.all(RAW.map((u) => fetch(u).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`Download failed (${r.status}).`))))));
      keep(parseTsv(parts.join('\n')));
    } catch (e) {
      shell.notify((e as Error).message.includes('Failed to fetch') ? 'Could not reach github.com.' : (e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function fromFiles() {
    try {
      const files = await readTextFiles('.tsv,.txt', true);
      if (files.length) keep(parseTsv(files.map((f) => f.text).join('\n')));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  const here = shell.boardLine.moves.length ? classify(shell.boardLine.moves.map((m) => m.san)) : null;

  async function scan() {
    setBusy('Reading games…');
    try {
      const { games } = await fetchHeaders({}, 300);
      const tally = new Map<string, { name: string; n: number }>();
      let i = 0;
      for (const g of games as GameHeader[]) {
        setBusy(`Naming game ${++i} of ${games.length}…`);
        const full = await call<GameJson>('load_game', { id: g.id });
        const m = classify(full.moves.map((x) => x.san));
        const key = m ? m.entry.eco : '?';
        const t = tally.get(key) ?? { name: m ? nameOfCode(rows, key) ?? m.entry.name : 'Not in the table', n: 0 };
        t.n++;
        tally.set(key, t);
      }
      setCounts([...tally.entries()].map(([code, v]) => ({ code, ...v })).sort((a, b) => b.n - a.n));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page narrow">
      <h1>ECO classification</h1>
      {rows.length === 0 ? (
        <>
          <p className="lead">Naming openings needs the ECO table, a free list of {'~'}3,500 named lines.</p>
          <p>
            <button className="button primary" onClick={download} disabled={!!busy}>{busy ?? 'Download the table'}</button>
            <button className="button" onClick={fromFiles}>Use files I downloaded…</button>
          </p>
          <p className="muted small">Download reads five small files from github.com ({SOURCE}). Or save them yourself and choose them (a.tsv to e.tsv).</p>
        </>
      ) : (
        <>
          <p className="muted">{rows.length.toLocaleString()} named lines loaded.</p>
          <h2>The game on the analysis board</h2>
          {here ? (
            <p><strong>{here.entry.eco}</strong> {here.entry.name} <span className="muted">· left the book after move {Math.ceil(here.plies / 2)}</span></p>
          ) : (
            <p className="muted">{shell.boardLine.moves.length ? 'No named line matches this game.' : 'Open a game on the analysis board.'}</p>
          )}
          <h2>The open database</h2>
          {shell.db ? (
            <>
              <p><button className="button" onClick={scan} disabled={!!busy}>{busy ?? 'Name the first 300 games'}</button></p>
              {counts && (
                <table className="report">
                  <tbody>
                    {counts.slice(0, 20).map((c) => (
                      <tr key={c.code}><td><strong>{c.code}</strong></td><td>{c.name}</td><td>{c.n}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : (
            <p><button className="button" onClick={shell.openDatabase}>Open a database</button></p>
          )}
          <p><button className="link" onClick={() => keep([])}>Remove the table</button></p>
        </>
      )}
    </div>
  );
}
