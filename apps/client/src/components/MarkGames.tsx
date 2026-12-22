// A dialog to give games stars and tags. With several games, a tag only some
// of them have is shown as such, and is left alone until it is clicked.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { changes, cleanLabel, labelState, MAX_LABEL, MAX_STARS, same, starsOf, SUGGESTED, type LabelUse, type MarkChange } from '../shell/marks';
import type { GameHeader } from '../types';
import { Modal } from './Modal';

interface Props {
  shell: Shell;
  path: string;
  ids: number[];
  /** The headers of those games, as far as they are known. */
  games: GameHeader[];
  onClose: () => void;
}

/** One to five stars to choose from; `value` null when the games differ. */
export function StarPicker({ value, onChange }: { value: number | null; onChange: (n: number) => void }) {
  return (
    <span className="star-picker" role="radiogroup" aria-label="Stars">
      {Array.from({ length: MAX_STARS }, (_, i) => i + 1).map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={n === 1 ? '1 star' : `${n} stars`} className={value !== null && n <= value ? 'on' : ''} onClick={() => onChange(value === n ? 0 : n)}>
          ★
        </button>
      ))}
      <button type="button" className="link small" onClick={() => onChange(0)} disabled={value === 0}>
        No stars
      </button>
    </span>
  );
}

export function MarkGames({ shell, path, ids, games, onClose }: Props) {
  const [used, setUsed] = useState<LabelUse[]>([]);
  /** What was clicked here: on for every game, or off. */
  const [wanted, setWanted] = useState<Map<string, boolean>>(new Map());
  const [stars, setStars] = useState<number | undefined>();
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let stopped = false;
    call<LabelUse[]>('list_labels', { path }).then(
      (l) => !stopped && setUsed(l),
      () => undefined,
    );
    return () => {
      stopped = true;
    };
  }, [path]);

  const labels: string[] = [];
  const offer = (l: string) => void (labels.some((x) => same(x, l)) || labels.push(l));
  used.forEach((l) => offer(l.label));
  games.forEach((g) => g.labels?.forEach(offer));
  [...wanted.keys()].forEach(offer);
  if (used.length < 4) SUGGESTED.forEach(offer);

  const stateOf = (l: string) => {
    const w = wanted.get(l);
    // With some headers not known, "all" cannot be told: click to give it to every game.
    return w === undefined ? (games.length < ids.length && labelState(games, l) === 'all' ? 'some' : labelState(games, l)) : w ? 'all' : 'none';
  };
  const click = (l: string) => setWanted((m) => new Map(m).set(l, stateOf(l) !== 'all'));
  function addTyped(m = wanted): Map<string, boolean> {
    const l = cleanLabel(text);
    if (!l) return m;
    const next = new Map(m).set(labels.find((x) => same(x, l)) ?? l, true);
    setWanted(next);
    setText('');
    return next;
  }

  async function save() {
    if (saving) return;
    // A tag typed but not added yet is meant, too.
    const all = addTyped();
    const change: MarkChange = {
      add: [...all].filter(([, on]) => on).map(([l]) => l),
      remove: [...all].filter(([, on]) => !on).map(([l]) => l),
      stars,
    };
    if (!changes(change)) return onClose();
    setSaving(true);
    const ok = await shell.markGames(path, ids, change);
    setSaving(false);
    if (ok) onClose();
  }

  return (
    <Modal
      title={ids.length === 1 ? 'Stars and tags' : `Stars and tags for ${ids.length.toLocaleString()} games`}
      onClose={onClose}
      className="mark-games"
      footer={
        <>
          <span className="spacer" />
          <button className="button ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="dialog-section">
        <h3>Stars</h3>
        <StarPicker value={stars ?? (games.length < ids.length ? null : starsOf(games))} onChange={setStars} />
      </div>
      <div className="dialog-section">
        <h3>Tags</h3>
        <div className="chips">
          {labels.map((l) => {
            const s = stateOf(l);
            return (
              <button key={l} type="button" className={`chip ${s === 'all' ? 'active' : ''} ${s === 'some' ? 'some' : ''}`} aria-pressed={s === 'all' ? true : s === 'some' ? 'mixed' : false} onClick={() => click(l)}>
                {l}
                {s === 'some' && <span className="muted"> · some</span>}
              </button>
            );
          })}
        </div>
        <form
          className="new-tag"
          onSubmit={(e) => {
            e.preventDefault();
            addTyped();
          }}
        >
          <input value={text} maxLength={MAX_LABEL} onChange={(e) => setText(e.target.value)} placeholder="New tag" aria-label="New tag" />
          <button className="button" disabled={!cleanLabel(text)}>
            Add
          </button>
        </form>
      </div>
    </Modal>
  );
}
