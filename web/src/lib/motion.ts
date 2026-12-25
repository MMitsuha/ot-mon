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
  if (
    typeof document === "undefined" ||
    prefersReducedMotion() ||
    typeof document.startViewTransition !== "function"
  ) {
    update();
    return;
  }
  // Called on its own object: the browser rejects it detached from `document`.
  try {
    document.startViewTransition(update);
  } catch {
    // A refused transition must not cancel the change it was wrapping.
    update();
  }
}
