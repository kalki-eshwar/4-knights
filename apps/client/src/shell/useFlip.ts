import { useEffect, useState } from 'react';

/**
 * Whether the board of a game is turned round, by the key or the tool for it
 * (`board.flip`), while its screen is `active`. Another game starts unturned.
 */
export function useFlip(active: boolean, game: string | number | undefined): boolean {
  const [turned, setTurned] = useState<string | number | null>(null);
  useEffect(() => {
    if (!active || game === undefined) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; handled: boolean }>).detail;
      if (d.id !== 'board.flip') return;
      d.handled = true;
      setTurned((t) => (t === game ? null : game));
    };
    window.addEventListener('sq-action', on);
    return () => window.removeEventListener('sq-action', on);
  }, [active, game]);
  return game !== undefined && turned === game;
}
