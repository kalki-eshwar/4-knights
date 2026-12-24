// The sounds of the board: which, how loud, and a way to hear them.

import { setPref, usePref } from '../shell/prefs';
import { playSound } from '../sound/play';
import type { SoundName, SoundSet } from '../sound/knocks';

const SETS: { id: SoundSet | 'off'; label: string }[] = [
  { id: 'wood', label: 'Wood' },
  { id: 'club', label: 'Club' },
  { id: 'soft', label: 'Soft' },
  { id: 'off', label: 'Off' },
];
const TRY: { name: SoundName; label: string }[] = [
  { name: 'move', label: 'Move' },
  { name: 'capture', label: 'Capture' },
  { name: 'castle', label: 'Castling' },
  { name: 'promote', label: 'Promotion' },
];

export function SoundSettings() {
  const sound = usePref('sound');
  const volume = usePref('volume');
  return (
    <div className="sound-settings">
      <div className="segmented small" role="radiogroup" aria-label="Sounds">
        {SETS.map((s) => (
          <button
            key={s.id}
            role="radio"
            aria-checked={sound === s.id}
            className={sound === s.id ? 'active' : ''}
            onClick={() => {
              setPref('sound', s.id);
              if (s.id !== 'off') void playSound('move', s.id);
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
      {sound !== 'off' && (
        <>
          <label className="sound-volume">
            <span className="small">Volume</span>
            <input type="range" min={5} max={100} step={5} value={volume} onChange={(e) => setPref('volume', Number(e.target.value))} onPointerUp={() => void playSound('move')} onKeyUp={() => void playSound('move')} />
          </label>
          <div className="chips" aria-label="Hear them">
            {TRY.map((t) => (
              <button key={t.name} className="chip" onClick={() => void playSound(t.name)}>
                {t.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
