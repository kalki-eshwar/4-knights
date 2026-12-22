// A dialog to choose the columns of the game list and their order.

import { COLUMNS, columnInfo, moved, toggled, USUAL, type ColumnId } from '../shell/columns';
import { Modal } from './Modal';

export function ColumnsDialog({ shown, onChange, onClose }: { shown: ColumnId[]; onChange: (ids: ColumnId[] | null) => void; onClose: () => void }) {
  const rest = COLUMNS.filter((c) => !shown.includes(c.id));
  return (
    <Modal
      title="Columns"
      onClose={onClose}
      className="columns-dialog"
      footer={
        <>
          <button className="button ghost" onClick={() => onChange(null)} disabled={shown.join() === USUAL.join()}>
            Usual columns
          </button>
          <span className="spacer" />
          <button className="button primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <ul className="column-list">
        {shown.map((id, i) => {
          const { label } = columnInfo(id);
          return (
            <li key={id}>
              <label>
                <input type="checkbox" checked disabled={shown.length === 1} onChange={() => onChange(toggled(shown, id))} /> {label}
              </label>
              <button className="button ghost small" disabled={i === 0} onClick={() => onChange(moved(shown, id, -1))} aria-label={`Move ${label} left`} title="Further left">
                ↑
              </button>
              <button className="button ghost small" disabled={i === shown.length - 1} onClick={() => onChange(moved(shown, id, 1))} aria-label={`Move ${label} right`} title="Further right">
                ↓
              </button>
            </li>
          );
        })}
        {rest.map((c) => (
          <li key={c.id} className="off">
            <label>
              <input type="checkbox" checked={false} onChange={() => onChange(toggled(shown, c.id))} /> {c.label}
            </label>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
