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

/** CSS time lists repeat their last value when the other list is longer. */
function transitionTimes(value: string): number[] {
  return value.split(",").map((part) => {
    const time = Number.parseFloat(part);
    if (!Number.isFinite(time)) return 0;
    return part.trim().endsWith("ms") ? time : time * 1000;
  });
}

/** Longest duration-plus-delay pair in a computed transition style. */
export function transitionTimeMs(
  style: Pick<CSSStyleDeclaration, "transitionDuration" | "transitionDelay">,
): number {
  const durations = transitionTimes(style.transitionDuration);
  const delays = transitionTimes(style.transitionDelay);
  const count = Math.max(durations.length, delays.length, 1);
  let latest = 0;
  for (let index = 0; index < count; index += 1) {
    const duration = durations[index] ?? durations.at(-1) ?? 0;
    const delay = delays[index] ?? delays.at(-1) ?? 0;
    latest = Math.max(latest, duration + delay);
  }
  return latest;
}

/** Ignore bubbled child events and every property except the dialog's opacity. */
export function isOpacityTransitionEnd(event: {
  target: unknown;
  currentTarget: unknown;
  propertyName: string;
}): boolean {
  return event.target === event.currentTarget && event.propertyName === "opacity";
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
  if (typeof document.startViewTransition !== "function") {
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
