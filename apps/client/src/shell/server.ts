// Which online play server the app talks to.

/** Where a server started on this computer answers. */
export const OWN_COMPUTER = 'ws://localhost:8165/ws';

/**
 * The server to use at the start, from the address stored earlier (null when
 * none) and the one built into the app. Versions without a built-in server
 * stored this computer's own address on the first connection; that was no
 * choice, so the built-in one replaces it.
 */
export function serverToUse(stored: string | null, preset: string | null): string {
  if (preset && (!stored || stored === OWN_COMPUTER)) return preset;
  return stored || OWN_COMPUTER;
}
