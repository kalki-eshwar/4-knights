// A dialog to change what a database is called and what it is for. The kind
// sets its icon everywhere (the list of databases, its tab, the top bar).

import { useState } from 'react';
import type { Shell } from '../App';
import { inMobileApp, onWebsite } from '../api';
import { KINDS, MAX_NAME, cleanName, folderMatches, kindOf, nameOf, type DbKind, type KnownDb } from '../shell/databases';
import { RIcon } from './Art';
import { useCatalog } from './BundledDatabases';
import { Modal } from './Modal';

interface Props {
  shell: Shell;
  db: KnownDb;
  onClose: () => void;
}

export function EditDatabase({ shell, db, onClose }: Props) {
  const [name, setName] = useState(nameOf(db));
  const [kind, setKind] = useState<DbKind>(kindOf(db));
  const [saving, setSaving] = useState(false);
  const clean = cleanName(name);
  // The program finds these by their folder, so only their name changes.
  const fixed = useCatalog().list.some((e) => e.path === db.path) || inMobileApp;
  // Also for a name from before renaming reached the folder.
  const rename = !!clean && (clean !== nameOf(db) || (!!db.label && !fixed && !folderMatches(db.path, clean)));

  const save = async () => {
    if (!clean || saving) return;
    setSaving(true);
    const path = rename ? await shell.renameDatabase(db.path, clean) : db.path;
    setSaving(false);
    if (path === null) return;
    shell.editDatabase(path, { kind });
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
          <button className="button primary" onClick={() => void save()} disabled={!clean || saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form
        className="edit-database-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field-row">
          <span>Name</span>
          <input value={name} maxLength={MAX_NAME} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <p className="muted small">
          {!clean
            ? 'Give the database a name.'
            : onWebsite
              ? 'It gets the new name on your other devices too.'
              : fixed
                ? 'The folder keeps its name, as 4Knights finds this database by it.'
                : rename
                  ? 'The folder on disk is renamed too. Your notes and open tabs stay with it.'
                  : 'Renaming it renames the folder on disk too.'}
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
          Folder:{' '}
          {db.path}
        </p>
      </form>
    </Modal>
  );
}
