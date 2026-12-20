// A feature the ribbon names that is not built yet: what it will do, what it
// still needs, and the nearest thing that works today.

import type { Shell } from '../App';
import { RIcon } from '../components/Art';
import { FEATURES } from '../shell/sections';

export function Soon({ shell, feature }: { shell: Shell; feature: string | null }) {
  const f = feature ? FEATURES[feature] : undefined;
  if (!f) {
    return (
      <div className="page narrow">
        <h1>Not built yet</h1>
        <button className="button" onClick={() => shell.go('home')}>
          Back to Home
        </button>
      </div>
    );
  }
  return (
    <div className="page narrow">
      <div className="soon-head">
        <span className="soon-icon">
          <RIcon name={f.icon} size={34} />
        </span>
        <div>
          <span className="badge">Not built yet</span>
          <h1>{f.title}</h1>
        </div>
      </div>
      <p className="lead">{f.summary}</p>
      <h2>What it needs</h2>
      <ul className="soon-needs">
        {f.needs.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      {f.meanwhile && (
        <p>
          <button className="button primary" onClick={() => shell.go(f.meanwhile!.module)}>
            {f.meanwhile.label}
          </button>
          <span className="muted small"> is the closest thing that works today.</span>
        </p>
      )}
    </div>
  );
}
