// A dialog to change what a database is called and what it is for. The kind
// sets its icon everywhere (the list of databases, its tab, the ribbon).

import { useState } from 'react';
import type { Shell } from '../App';
import { KINDS, MAX_NAME, cleanName, kindOf, nameOf, type DbKind, type KnownDb } from '../shell/databases';
import { RIcon } from './Art';
import { Modal } from './Modal';

interface Props {
  shell: Shell;
  db: KnownDb;
  onClose: () => void;
}

export function EditDatabase({ shell, db, onClose }: Props) {
  const [name, setName] = useState(db.label ?? '');
  const [kind, setKind] = useState<DbKind>(kindOf(db));
  const clean = cleanName(name);

  const save = () => {
    // Left empty (or the folder's own name), it goes back to the default name.
    shell.editDatabase(db.path, { label: clean && clean !== db.name ? clean : null, kind });
    onClose();
  };

  return (
    <Modal
      title="Edit database"
      onClose={onClose}
      className="edit-database"
      footer={
        <>
          <span className="spacer" />
          <button className="button ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <form
        className="edit-database-form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <label className="field-row">
          <span>Name</span>
          <input value={name} maxLength={MAX_NAME} placeholder={db.name} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <p className="muted small">
          {clean ? `Shown as “${clean}”.` : `Shown as “${db.name}”.`} Only the name in the app changes; the folder keeps its name.
        </p>

        <fieldset className="kind-picker">
          <legend>What it is for</legend>
          <div className="kind-grid" role="radiogroup" aria-label="Kind of database">
            {KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                role="radio"
                aria-checked={kind === k.id}
                className={`kind-option ${kind === k.id ? 'active' : ''}`}
                title={k.about}
                onClick={() => setKind(k.id)}
              >
                <RIcon name={k.icon} size={26} />
                <span>{k.label}</span>
              </button>
            ))}
          </div>
          <p className="muted small">{KINDS.find((k) => k.id === kind)?.about}</p>
        </fieldset>
        <p className="muted small" title={db.path}>
          {nameOf(db) !== db.name ? `Folder: ${db.name}. ` : ''}
          {db.path}
        </p>
      </form>
    </Modal>
  );
}
