// A dialog to change what is known about a game: the players, the event,
// the date, the result. The moves and notes are not touched.

import { useState } from 'react';
import { checkDetails, detailsOf, type Details } from '../shell/details';
import type { GameHeader } from '../types';
import { Modal } from './Modal';

interface Props {
  header?: GameHeader;
  /** Says where the change goes. */
  note: string;
  onClose: () => void;
  /** Takes the change; false keeps the dialog open (the reason has been shown). */
  onSave: (d: Details) => Promise<boolean>;
}

const FORM = 'game-details-form';

export function GameDetails({ header, note, onClose, onSave }: Props) {
  const [form, setForm] = useState(() => detailsOf(header));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    const got = checkDetails(form);
    if (typeof got === 'string') return setError(got);
    setError(null);
    setSaving(true);
    const ok = await onSave(got);
    setSaving(false);
    if (ok) onClose();
  };

  const field = (key: keyof typeof form, label: string, props: Record<string, unknown> = {}) => (
    <label className="field-row">
      <span>{label}</span>
      <input value={form[key]} maxLength={200} onChange={(e) => setForm({ ...form, [key]: e.target.value })} {...props} />
    </label>
  );

  return (
    <Modal
      title="Game details"
      onClose={onClose}
      className="game-details"
      footer={
        <>
          <span className="spacer" />
          <button className="button ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" type="submit" form={FORM} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form
        id={FORM}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {field('white', 'White', { autoFocus: true })}
        {field('white_elo', 'White’s Elo', { inputMode: 'numeric' })}
        {field('black', 'Black')}
        {field('black_elo', 'Black’s Elo', { inputMode: 'numeric' })}
        <label className="field-row">
          <span>Result</span>
          <select value={form.result} onChange={(e) => setForm({ ...form, result: e.target.value })}>
            <option value="1-0">1-0</option>
            <option value="1/2-1/2">½-½</option>
            <option value="0-1">0-1</option>
            <option value="*">Unknown or unfinished</option>
          </select>
        </label>
        {field('date', 'Date', { placeholder: 'e.g. 2024.05.17, 2024.05 or 2024' })}
        {field('event', 'Event')}
        {field('site', 'Site')}
        {field('round', 'Round')}
        {field('eco', 'ECO', { placeholder: 'e.g. B90' })}
        {error && (
          <p className="banner error" role="alert">
            {error}
          </p>
        )}
        <p className="muted small">{note}</p>
      </form>
    </Modal>
  );
}
