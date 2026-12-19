// How large a PGN file a phone, tablet or browser tab may import. Those
// read the whole file in the interface and pass it to the app as text, so
// the file is held several times over at once: as text here, as the copy
// sent to the app, as the app's own copy, and as the index built from it.
// Roughly five times its size, which is what a small device cannot spare.

const MB = 1024 * 1024;

/** Used when the device does not say how much memory it has (iPhones and
 *  iPads never do). */
const UNKNOWN_MEMORY_LIMIT = 64 * MB;

/**
 * The largest file, in bytes, to import on a device with `memoryGb` of
 * memory (`navigator.deviceMemory`, which is rounded and tops out at 8):
 * 32 MB for each GB, from 32 MB up to 256 MB.
 */
export function importLimitBytes(memoryGb: number | undefined): number {
  if (typeof memoryGb !== 'number' || !Number.isFinite(memoryGb) || memoryGb <= 0) {
    return UNKNOWN_MEMORY_LIMIT;
  }
  return Math.min(256 * MB, Math.max(32 * MB, Math.round(memoryGb * 32) * MB));
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB` : `${Math.round(bytes / MB)} MB`;
}

/** Why `file` cannot be imported on this device, or null if it can. */
export function importRefusal(file: { name: string; size: number }, limit: number): string | null {
  if (/\.(zst|gz)$/i.test(file.name)) {
    return `${file.name} is compressed. Unpack it first, or import it in the desktop app.`;
  }
  if (file.size > limit) {
    return (
      `${file.name} is ${sizeText(file.size)}, more than this device can import at once ` +
      `(${sizeText(limit)}). Import it on a computer, or split it into smaller PGN files.`
    );
  }
  return null;
}
