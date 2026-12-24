// The mark that says where a database is, the same on every screen.

import type { KnownDb } from '../shell/databases';
import { usePlaces, WHERE, type Where } from '../shell/cloud/where';
import { RIcon } from './Art';

export function WhereMark({ where, short = false }: { where: Where; short?: boolean }) {
  const w = WHERE[where];
  return (
    <span className={`where-mark ${where}`} title={`${w.label}. ${w.about}`}>
      <RIcon name={where === 'here' ? 'laptop' : 'cloud'} size={14} />
      {!short && <span>{w.label}</span>}
    </span>
  );
}

/** The mark of a database of this device; nothing for people without cloud storage, for whom all of them are only here. */
export function WhereOf({ db, short }: { db: KnownDb | null | undefined; short?: boolean }) {
  const places = usePlaces();
  return db && places.cloud ? <WhereMark where={places.of(db)} short={short} /> : null;
}
