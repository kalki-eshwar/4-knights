// Who sits across the 3D board when you play the engine. Part of the 3D board's settings.

import arjun from '../assets/people/arjun.webp';
import betty from '../assets/people/betty.webp';
import daisy from '../assets/people/daisy.webp';
import kofi from '../assets/people/kofi.webp';
import turk from '../assets/people/turk.webp';
import { type BoardPrefs, RIVALS, type RivalId } from '../boardTheme';
import { stageRetry, useStageProblem } from '../board3d/stage';
import { Icon } from './Icon';

const FACE: Record<RivalId, string> = { turk, kofi, arjun, betty, daisy };

export function RivalPicker({ prefs, onChange }: { prefs: BoardPrefs; onChange: (p: BoardPrefs) => void }) {
  const problem = useStageProblem();
  const now = problem ? 'none' : prefs.rival;
  const chosen = RIVALS.find((r) => r.id === now);
  return (
    <div className="rivals">
      <div className="rival-list" role="radiogroup" aria-label="Who sits across the board">
        {RIVALS.map((r) => (
          <button
            key={r.id}
            type="button"
            role="radio"
            aria-checked={now === r.id}
            className={`rival ${now === r.id ? 'active' : ''}`}
            onClick={() => {
              stageRetry();
              onChange({ ...prefs, rival: r.id });
            }}
          >
            <img src={FACE[r.id]} alt="" width={56} height={56} />
            <span>{r.name}</span>
          </button>
        ))}
        <button type="button" role="radio" aria-checked={now === 'none'} className={`rival ${now === 'none' ? 'active' : ''}`} onClick={() => onChange({ ...prefs, rival: 'none' })}>
          <span className="rival-none" aria-hidden>
            <Icon name="x" />
          </span>
          <span>Nobody</span>
        </button>
      </div>
      <span className="muted small">{problem ? `${problem} So nobody can sit there.` : chosen ? `${chosen.about}.` : 'The chair stays empty.'}</span>
    </div>
  );
}
