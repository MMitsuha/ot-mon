export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "ot-mon-theme";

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
