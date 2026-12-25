import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

describe("reduced motion and theme CSS invariants", () => {
  test("reduces backdrop and root view-transition motion under prefers-reduced-motion", () => {
    const css = source("../app/globals.css");
    const reducedIndex = css.indexOf(
      "@media (prefers-reduced-motion: reduce)",
    );

    expect(reducedIndex).toBeGreaterThan(-1);
    const reduced = css.slice(reducedIndex);
    expect(reduced).toContain("::backdrop");
    expect(reduced).toContain("::view-transition-old(root)");
    expect(reduced).toContain("::view-transition-new(root)");
  });

  test("binds Tailwind v4 dark variant to data-theme='dark' matching theme.ts", () => {
    const css = source("../app/globals.css");
    const themeTs = source("theme.ts");

    expect(css).toMatch(/@custom-variant\s+dark\b.*\[data-theme="dark"\]/);
    expect(themeTs).toContain("dataset.theme");
  });
});

describe("compositor-friendly motion", () => {
  test("updates Progress indicator with transform instead of width", () => {
    const tsx = source("../components/ui/progress.tsx");

    expect(tsx).toContain("transition-transform");
    expect(tsx).toMatch(/style=\{\{\s*transform:\s*`translateX\(/);
    expect(tsx).not.toContain("style={{ width:");
    expect(tsx).not.toContain("transition-[width]");
  });

  test("animates chart paths with .chart-ink-in without remounting the SVG", () => {
    const css = source("../app/globals.css");
    const tsx = source("../components/TimeChart.tsx");

    expect(css).toContain("@keyframes chart-ink-in");
    expect(css).toContain(".chart-ink-in {");
    expect(tsx).toContain("chart-ink-in");
    expect(tsx).not.toContain("key={model.series.map");
    expect(tsx).not.toMatch(/<svg[^>]*\bkey=/);
  });
});
