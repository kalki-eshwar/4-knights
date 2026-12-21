// The filters and the order of a list of games, in a dialog of their own:
// change them, then Apply. Used on the analysis board's Games pane.

import { useState } from 'react';
import { NO_FILTERS, SORTS, filtersActive, type PaneFilters } from '../gameFilters';
import { Modal } from './Modal';

interface Props {
  filters: PaneFilters;
  onApply: (f: PaneFilters) => void;
  onClose: () => void;
}

export function FiltersDialog({ filters, onApply, onClose }: Props) {
  const [f, setF] = useState<PaneFilters>(filters);
  const apply = () => {
    onApply(f);
    onClose();
  };
  return (
    <Modal
      title="Filter and sort the games"
      onClose={onClose}
      className="filters-dialog"
      footer={
        <>
          <button className="button ghost" onClick={() => setF(NO_FILTERS)} disabled={!filtersActive(f) && !f.sort}>
            Clear everything
          </button>
          <span className="spacer" />
          <button className="button ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={apply}>
            Apply
          </button>
        </>
      }
    >
      <form
        className="filters-form"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <label className="field-row">
          <span>Player</span>
          <input type="search" value={f.player} placeholder="Either colour" onChange={(e) => setF({ ...f, player: e.target.value })} autoFocus />
        </label>
        <label className="field-row">
          <span>Result</span>
          <select value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}>
            <option value="">Any result</option>
            <option value="1-0">White won (1-0)</option>
            <option value="0-1">Black won (0-1)</option>
            <option value="1/2-1/2">Drawn (½-½)</option>
          </select>
        </label>
        <label className="field-row">
          <span>Lowest rating</span>
          <input inputMode="numeric" value={f.min_elo} placeholder="Both players at least…" onChange={(e) => setF({ ...f, min_elo: e.target.value })} />
        </label>
        <div className="field-row">
          <span>Played in</span>
          <div className="range-pair">
            <input inputMode="numeric" aria-label="From year" placeholder="From year" value={f.year_from} onChange={(e) => setF({ ...f, year_from: e.target.value })} />
            <span className="muted">to</span>
            <input inputMode="numeric" aria-label="To year" placeholder="To year" value={f.year_to} onChange={(e) => setF({ ...f, year_to: e.target.value })} />
          </div>
        </div>
        <label className="field-row">
          <span>Sort by</span>
          <select value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value, order: SORTS.find((o) => o.key === e.target.value)?.first ?? 'asc' })}>
            {SORTS.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <div className="field-row">
          <span>Order</span>
          <div className="segmented small" role="radiogroup" aria-label="Order">
            {(
              [
                ['desc', 'Largest or latest first'],
                ['asc', 'Smallest or first first'],
              ] as const
            ).map(([o, text]) => (
              <button type="button" key={o} role="radio" aria-checked={f.order === o} className={f.order === o ? 'active' : ''} disabled={!f.sort} onClick={() => setF({ ...f, order: o })}>
                {text}
              </button>
            ))}
          </div>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
