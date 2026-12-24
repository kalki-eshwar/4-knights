// Engine management: Threads, Hash and every other option an engine
// declares. The choices are kept per
// engine and sent with each analysis.

import { useEffect, useState } from 'react';
import { call } from '../api';
import { useEngines } from '../engines';

export interface EngineOption {
  name: string;
  kind: 'spin' | 'check' | 'combo' | 'string' | 'button';
  default: string;
  min: number | null;
  max: number | null;
  vars: string[];
}

const cache = new Map<string, { name: string; options: EngineOption[] }>();

/** Settings the screen shows first, in this order, with a friendlier name. */
const MAIN: Record<string, string> = {
  Threads: 'Threads (CPU cores)',
  Hash: 'Hash table (MB)',
  MultiPV: 'Lines (MultiPV)',
  SyzygyPath: 'Tablebase folder',
  Ponder: 'Think on the opponent\u2019s time',
  Contempt: 'Contempt',
  'Skill Level': 'Skill level',
  UCI_LimitStrength: 'Limit strength',
  UCI_Elo: 'Strength (Elo)',
  'Move Overhead': 'Move overhead (ms)',
};

/** Settings for playing against an engine, not for analysing with it. */
const PLAY_ONLY = new Set(['Ponder', 'Skill Level', 'UCI_LimitStrength', 'UCI_Elo', 'Move Overhead']);

const HASH_STEPS = [16, 64, 128, 256, 512, 1024, 2048, 4096, 8192];

export function EngineSettings({ path, compact = false, cores: known }: { path: string; compact?: boolean; cores?: number }) {
  const store = useEngines();
  const [info, setInfo] = useState<{ name: string; options: EngineOption[] } | null>(cache.get(path) ?? null);
  const [error, setError] = useState<string | null>(null);
  const mine = store.options[path] ?? {};
  // The app knows; a web view may name fewer cores than there are.
  const cores = known ?? (typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4);

  useEffect(() => {
    if (!path) return;
    const got = cache.get(path);
    if (got) return setInfo(got);
    let live = true;
    setInfo(null);
    setError(null);
    call<{ name: string; options: EngineOption[] }>('engine_options', { path })
      .then((r) => {
        cache.set(path, r);
        if (live) setInfo(r);
      })
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [path]);

  if (!path) {
    return (
      <div className="engine-settings">
        <p className="muted small">The built-in engine has no settings; it uses its own tuned values. Add a UCI engine such as Stockfish to set threads, hash and more.</p>
      </div>
    );
  }
  if (error) return <p className="muted small">{error}</p>;
  if (!info) return <p className="muted small">Reading the engine&rsquo;s options…</p>;

  const byName = new Map(info.options.map((o) => [o.name, o]));
  const value = (o: EngineOption) => mine[o.name] ?? o.default;
  const set = (o: EngineOption, v: string) => store.setOption(path, o.name, v);
  const main = Object.keys(MAIN)
    .filter((n) => !PLAY_ONLY.has(n))
    .map((n) => byName.get(n))
    .filter((o): o is EngineOption => !!o && o.name !== 'MultiPV' && o.name !== 'SyzygyPath');
  const rest = info.options.filter((o) => !(o.name in MAIN) && o.kind !== 'button');
  const threads = byName.get('Threads');
  const hash = byName.get('Hash');

  const control = (o: EngineOption) => {
    const v = value(o);
    if (o.kind === 'check')
      return <input type="checkbox" checked={v === 'true'} onChange={(e) => set(o, e.target.checked ? 'true' : 'false')} aria-label={o.name} />;
    if (o.kind === 'combo')
      return (
        <select value={v} onChange={(e) => set(o, e.target.value)} aria-label={o.name}>
          {o.vars.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      );
    if (o.kind === 'spin')
      return (
        <input
          type="number"
          value={v}
          min={o.min ?? undefined}
          max={o.max ?? undefined}
          aria-label={o.name}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && e.target.value !== '') set(o, String(Math.min(o.max ?? n, Math.max(o.min ?? n, Math.round(n)))));
          }}
        />
      );
    return <input type="text" value={v} onChange={(e) => set(o, e.target.value)} aria-label={o.name} spellCheck={false} />;
  };

  return (
    <div className="engine-settings">
      <p className="muted small">
        {info.name}
        {threads && ` · this computer has ${cores} logical ${cores === 1 ? 'core' : 'cores'}`}
      </p>

      {threads && (
        <div className="setting-row">
          <span>{MAIN.Threads}</span>
          <div className="chips">
            {[1, 2, 4, 8, 16, 32, 64]
              .filter((n) => n <= Math.min(threads.max ?? 1024, Math.max(cores - 1, 1)))
              .map((n) => (
                <button key={n} className={`chip ${Number(value(threads)) === n ? 'active' : ''}`} onClick={() => set(threads, String(n))}>
                  {n}
                </button>
              ))}
            <button className="chip" onClick={() => set(threads, String(Math.max(1, cores - 1)))} title="All cores but one">
              Max
            </button>
            {control(threads)}
            {Number(value(threads)) > cores - 1 && cores > 1 && <p className="muted small">4Knights uses {cores - 1} at most: one core stays free, so that the screen keeps up.</p>}
          </div>
        </div>
      )}
      {hash && (
        <div className="setting-row">
          <span>{MAIN.Hash}</span>
          <div className="chips">
            {HASH_STEPS.filter((n) => n <= (hash.max ?? 1 << 20)).map((n) => (
              <button key={n} className={`chip ${Number(value(hash)) === n ? 'active' : ''}`} onClick={() => set(hash, String(n))}>
                {n >= 1024 ? `${n / 1024} GB` : `${n} MB`}
              </button>
            ))}
            {control(hash)}
          </div>
        </div>
      )}

      {!compact && main.filter((o) => o.name !== 'Threads' && o.name !== 'Hash').length > 0 && (
        <div className="option-grid">
          {main
            .filter((o) => o.name !== 'Threads' && o.name !== 'Hash')
            .map((o) => (
              <label key={o.name} className="option">
                <span>{MAIN[o.name] ?? o.name}</span>
                {control(o)}
              </label>
            ))}
        </div>
      )}

      {!compact && rest.length > 0 && (
        <details className="all-options">
          <summary>All other options ({rest.length})</summary>
          <div className="option-grid">
            {rest.map((o) => (
              <label key={o.name} className="option">
                <span>{o.name}</span>
                {control(o)}
              </label>
            ))}
          </div>
        </details>
      )}

      <p>
        <button className="button ghost small" onClick={() => store.resetOptions(path)} disabled={Object.keys(mine).length === 0}>
          Back to the engine&rsquo;s defaults
        </button>
      </p>
    </div>
  );
}

/** Depth, speed, hash use and tablebase hits of the engine's current line. */
export function EngineStats({ line }: { line: { depth: number; seldepth?: number; nodes: number; nps?: number; hashfull?: number; tbhits?: number; time?: number } }) {
  const items: [string, string][] = [
    ['Depth', line.seldepth ? `${line.depth}/${line.seldepth}` : String(line.depth)],
    ['Nodes', formatCount(line.nodes)],
  ];
  if (line.nps) items.push(['Speed', `${formatCount(line.nps)}/s`]);
  if (line.time) items.push(['Time', `${(line.time / 1000).toFixed(1)} s`]);
  if (line.hashfull) items.push(['Hash', `${(line.hashfull / 10).toFixed(0)}%`]);
  if (line.tbhits) items.push(['TB hits', formatCount(line.tbhits)]);
  return (
    <dl className="engine-stats">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function formatCount(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}
