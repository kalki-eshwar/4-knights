// Where a database is: on this device only, here and in the cloud, or only in
// the cloud. Every screen that lists databases says it with these words.

import { useEffect, useState } from 'react';
import type { KnownDb, DbKind } from '../databases';
import { kindOf } from '../databases';
import { bringHere, cloudMemory, useAccount } from './account';
import { keptInCloud, type Memory } from './sync';

export type Where = 'here' | 'both' | 'waiting' | 'cloud';

export const WHERE: Record<Where, { label: string; about: string }> = {
  here: { label: 'This device only', about: 'It is on this device and nowhere else.' },
  both: { label: 'In the cloud', about: 'It is on this device and in your cloud, encrypted, and the same on all your devices.' },
  waiting: { label: 'On its way to the cloud', about: 'It is stored in the cloud with the next sync.' },
  cloud: { label: 'Only in the cloud', about: 'It is in your cloud, and is fetched to this device when you open it.' },
};

export interface CloudOnly {
  uid: string;
  label: string;
  kind: DbKind;
}

/** Where a database of this device is, going by what syncing remembers. */
export function whereIs(d: Pick<KnownDb, 'path' | 'name' | 'kind' | 'games'>, memory: Memory | null): Where {
  if (!memory) return 'here';
  const there = Object.values(memory.dbs).find((x) => x.path === d.path);
  if (there) return there.version > 0 ? 'both' : 'waiting';
  return keptInCloud(memory, { path: d.path, kind: kindOf(d), games: d.games }) ? 'waiting' : 'here';
}

/** The databases in the cloud that are not among those of this device; also one that was just taken off its list, which syncing notices later. */
export const onlyInCloud = (memory: Memory | null, known: { path: string }[]): CloudOnly[] =>
  Object.entries(memory?.root.list.dbs ?? {})
    .filter(([uid]) => !known.some((d) => d.path === memory!.dbs[uid]?.path))
    .map(([uid, c]) => ({ uid, label: c.label, kind: c.kind }));

export interface Places {
  /** Signed in, with cloud storage. */
  cloud: boolean;
  of: (d: KnownDb) => Where;
  only: CloudOnly[];
}

export function usePlaces(known: KnownDb[] = []): Places {
  const { session, ended, invited, round } = useAccount();
  const cloud = !!session && !ended && invited === true;
  const [memory, setMemory] = useState<Memory | null>(null);
  useEffect(() => {
    if (!cloud) return setMemory(null);
    let on = true;
    cloudMemory().then(
      (m) => on && setMemory(m),
      () => undefined,
    );
    return () => void (on = false);
  }, [cloud, round]);
  return { cloud, of: (d) => whereIs(d, memory), only: onlyInCloud(memory, known) };
}

/** Fetches a database that is only in the cloud; gives its folder here. */
export async function fetchFromCloud(uid: string): Promise<string> {
  await bringHere(uid);
  const path = (await cloudMemory())?.dbs[uid]?.path;
  if (!path) throw new Error('It could not be fetched from the cloud. Try again when you are online.');
  return path;
}
