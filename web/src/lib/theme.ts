import { crossFade } from "@/lib/motion";

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "ot-mon-theme";

/** Toggles at application time, so queued transitions cannot reuse stale state. */
export function toggleTheme(
  root: Pick<HTMLElement, "dataset">,
  storage?: Pick<Storage, "setItem">,
  transition: (update: () => void) => void = crossFade,
): void {
  transition(() => {
    const theme: Theme = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = theme;
    try {
      (storage ?? localStorage).setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Without storage the choice lasts until the page reloads.
    }
  });
}

/**
 * Runs in <head> before the first paint: applies the stored theme, or the
 * system preference when none is stored, so the page never flashes the other
 * theme.
 */
export const THEME_BOOTSTRAP_SCRIPT = `(() => {
  let theme = "light";
  try {
    const stored = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
    theme = stored === "light" || stored === "dark"
      ? stored
      : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {}
  document.documentElement.dataset.theme = theme;
})();`;
