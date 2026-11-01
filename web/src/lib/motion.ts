/**
 * Motion helpers for the rare changes that need JavaScript. Everything
 * decorative lives in CSS, where the stylesheet can honor the same preference.
 */

/** Whether the reader asked the browser for less motion. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Applies a change behind a full-page cross-fade where the browser has view
 * transitions, and at once everywhere else. The change itself must never be
 * skipped: the animation is only a wrapper around it.
 */
export function crossFade(update: () => void): void {
  if (typeof document === "undefined" || prefersReducedMotion()) {
    update();
    return;
  }
  // Typed here rather than relied on from lib.dom: older type packages lack it.
  const target = document as unknown as {
    startViewTransition?: (update: () => void) => unknown;
  };
  if (typeof target.startViewTransition !== "function") {
    update();
    return;
  }
  // Called on its own object: the browser rejects it detached from `document`.
  try {
    target.startViewTransition(update);
  } catch {
    // A refused transition must not cancel the change it was wrapping.
    update();
  }
}
