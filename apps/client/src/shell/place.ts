// Where a game was played, as shown to people. Games from the internet have
// the address of their page there, which can be longer than the moves: only
// the name of the site is shown.

export function placeText(site: string | null | undefined): string {
  const s = site?.trim() ?? '';
  if (!/^https?:\/\//i.test(s)) return s;
  try {
    return new URL(s).hostname.replace(/^www\./, '');
  } catch {
    return s;
  }
}
