/** A size as people read it: 950 KB, 1.2 MB, 10 GB. */
export function bytes(n: number): string {
  if (n < 1000) return `${Math.round(n)} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1000;
  let i = 0;
  // 999.6 KB would be written as 1000 KB.
  while (v >= 999.5 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v < 10 ? Number(v.toFixed(1)) : Math.round(v)} ${units[i]}`;
}
