import { useEffect, useState } from 'react';

/** A phone-sized screen: narrow, or a phone held sideways (too short for the bars). */
const QUERY = '(max-width: 760px), (orientation: landscape) and (max-height: 520px)';

export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(QUERY).matches);
  useEffect(() => {
    const q = window.matchMedia(QUERY);
    const on = () => setPhone(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return phone;
}
