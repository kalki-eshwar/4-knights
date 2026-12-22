// When a line of the repertoire should be practised again. A line played
// without a mistake comes back after a longer and longer time; a line with a
// mistake starts again and comes back the same day. (Spaced repetition: a
// line is seen again just before it would be forgotten.)

/** Days until a line comes back, after it was clean once, twice, ... in a row. */
export const INTERVALS = [1, 3, 7, 16, 35, 75, 160];

/** What is known about how well a line has been learned. */
export interface Learned {
  tries: number;
  correct: number;
  /** How many times in a row it was clean when it was due. */
  level?: number;
  /** When to practise it next (ms since 1970); missing for a line never practised. */
  due?: number;
}

/** The start of the day `days` after the one `now` is in, by the clock here. */
export function dayStart(now: number, days = 0): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

export const isNew = (l: Learned): boolean => l.due === undefined;
export const isDue = (l: Learned, now = Date.now()): boolean => l.due === undefined || l.due <= now;

/** The line after it was played, without a mistake or not. */
export function practised<T extends Learned>(l: T, clean: boolean, now = Date.now()): T {
  const next = { ...l, tries: l.tries + 1, correct: l.correct + (clean ? 1 : 0) };
  if (!clean) return { ...next, level: 0, due: now };
  // Played ahead of time, it says little about whether it will be remembered.
  if (!isDue(l, now)) return next;
  const level = Math.min((l.level ?? 0) + 1, INTERVALS.length);
  return { ...next, level, due: dayStart(now, INTERVALS[level - 1]) };
}

/** The lines to practise now: those seen before, the longest overdue first, then the new ones. */
export function dueLines<T extends Learned>(lines: T[], now = Date.now()): T[] {
  return lines.filter((l) => isDue(l, now)).sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || 0);
}

/** The next line to practise; not `last` again while there is another. */
export function nextDue<T extends Learned & { id: string }>(lines: T[], last: string | null, now = Date.now()): T | null {
  const due = dueLines(lines, now);
  return due.find((l) => l.id !== last) ?? due[0] ?? null;
}

/** When the next line comes up that is not due yet, or null. */
export function nextTime(lines: Learned[], now = Date.now()): number | null {
  const later = lines.flatMap((l) => (l.due !== undefined && l.due > now ? [l.due] : []));
  return later.length ? Math.min(...later) : null;
}

/** A due time in words: "today", "tomorrow", "in 5 days". */
export function whenText(due: number, now = Date.now()): string {
  const days = Math.round((dayStart(due) - dayStart(now)) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : days < 60 ? `in ${days} days` : `in ${Math.round(days / 30)} months`;
}

/** How well a line is known, from 0 (new) to 1. */
export const strength = (l: Learned): number => Math.min(l.level ?? 0, INTERVALS.length) / INTERVALS.length;
