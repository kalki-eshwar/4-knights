/**
 * Android draws the app edge to edge, under the status and navigation bars,
 * but its web view (before version 136 or so) reports no safe-area insets.
 * The Android activity exposes the real insets as `AndroidSafeArea`, and
 * this copies them into the CSS variables the layout uses.
 */
type NativeSafeArea = { top(): number; bottom(): number; left?(): number; right?(): number };

export function applyNativeSafeArea(): void {
  const native = (window as unknown as { AndroidSafeArea?: NativeSafeArea }).AndroidSafeArea;
  if (!native) return;
  const root = document.documentElement;
  const set = (name: string, read: (() => number) | undefined) => {
    if (!read) return;
    // A bridge call can throw (the activity going away) or return junk;
    // either way keep what the stylesheet has rather than stop the app
    // starting, which this runs before.
    try {
      const px = Number(read.call(native));
      if (Number.isFinite(px) && px >= 0) root.style.setProperty(name, `${px}px`);
    } catch {
      // Keep the current value.
    }
  };
  const apply = () => {
    set('--safe-top', native.top);
    // Includes the on-screen keyboard while it is open, so the page
    // shrinks above it instead of being covered.
    set('--safe-bottom', native.bottom);
    set('--safe-left', native.left);
    set('--safe-right', native.right);
  };
  apply();
  window.addEventListener('safeareachange', apply);
  window.addEventListener('resize', apply);
}
