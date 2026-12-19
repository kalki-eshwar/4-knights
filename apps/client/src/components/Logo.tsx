import { BRAND, logoSvg } from '../logo';

/** The logo, in the interface's own colours (the ink and the accent). */
export function Logo({ size = 28 }: { size?: number }) {
  const svg = logoSvg({ a: 'var(--text)', b: BRAND.accent, margin: 0 });
  // The drawing is made here from constants; it holds nothing from outside.
  return (
    <span
      className="logo"
      aria-hidden
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
