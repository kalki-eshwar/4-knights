// What is known about a game besides its moves, as a form: read from its
// header, and checked before it is saved.

import type { GameHeader } from '../types';

export interface Details {
  white: string;
  black: string;
  white_elo: number | null;
  black_elo: number | null;
  event: string;
  site: string;
  date: string;
  round: string | null;
  result: string;
  eco: string | null;
}

export type DetailsForm = Record<keyof Details, string>;

const known = (s: string | null | undefined): string => (!s || s === '?' ? '' : s);

/** The form for a game; what is not known is empty. */
export function detailsOf(h?: GameHeader): DetailsForm {
  return {
    white: known(h?.white),
    black: known(h?.black),
    white_elo: h?.white_elo ? String(h.white_elo) : '',
    black_elo: h?.black_elo ? String(h.black_elo) : '',
    event: known(h?.event),
    site: known(h?.site),
    // "2024.05.??" is typed as "2024.05"; an odd date such as "????.05.??" stays whole.
    date: (h?.date ?? '').replace(/(\.\?\?)+$/, '').replace(/^\?{4}$/, ''),
    round: known(h?.round),
    result: h?.result || '*',
    eco: known(h?.eco),
  };
}

/** The date as PGN writes it ("2024.05.??"), or null if it is not one. */
export function pgnDate(text: string): string | null {
  const t = text.trim();
  if (!t) return '????.??.??';
  const m = /^(\d{4}|\?{4})(?:[.\-/](\d{1,2}|\?\?)(?:[.\-/](\d{1,2}|\?\?))?)?$/.exec(t);
  if (!m) return null;
  const [, y, mo = '??', d = '??'] = m;
  const ok = (s: string, max: number) => s === '??' || (Number(s) >= 1 && Number(s) <= max);
  if (!ok(mo, 12) || !ok(d, mo === '??' ? 31 : new Date(Date.UTC(y === '????' ? 2000 : Number(y), Number(mo), 0)).getUTCDate())) return null;
  return [y, mo.padStart(2, '0'), d.padStart(2, '0')].join('.');
}

/** The form as details to save, or what is wrong with it. */
export function checkDetails(f: DetailsForm): Details | string {
  const elo = (s: string, whose: string): number | null | string => {
    const t = s.trim();
    if (!t) return null;
    return /^\d{1,4}$/.test(t) && Number(t) > 0 ? Number(t) : `${whose}’s Elo must be a whole number, such as 2200, or empty.`;
  };
  const white_elo = elo(f.white_elo, 'White');
  if (typeof white_elo === 'string') return white_elo;
  const black_elo = elo(f.black_elo, 'Black');
  if (typeof black_elo === 'string') return black_elo;
  const date = pgnDate(f.date);
  if (date === null) return 'The date must be a year, a month or a day, such as 2024, 2024.05 or 2024.05.17.';
  const eco = f.eco.trim().toUpperCase();
  if (eco && !/^[A-E]\d\d/.test(eco)) return 'The ECO code must be a letter from A to E and two digits, such as B90.';
  const text = (s: string) => s.replace(/\s+/g, ' ').trim() || '?';
  return {
    white: text(f.white),
    black: text(f.black),
    white_elo,
    black_elo,
    event: text(f.event),
    site: text(f.site),
    date,
    round: f.round.trim() || null,
    result: f.result,
    eco: eco || null,
  };
}
