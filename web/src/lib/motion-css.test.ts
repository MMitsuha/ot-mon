import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

describe("dialog CSS fallbacks", () => {
  test("keeps allow-discrete out of the base transition declarations", () => {
    const css = source("../components/SpeedSection.module.css");
    const supports = css.indexOf(
      "@supports (transition-behavior: allow-discrete)",
    );

    expect(supports).toBeGreaterThan(-1);
    expect(css.slice(0, supports)).not.toContain("allow-discrete");
  });

  test("reduces backdrop motion along with the other pseudo-elements", () => {
    const css = source("../app/globals.css");
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain("::backdrop");
  });
});

describe("event row motion", () => {
  test("fades the expanded tbody once instead of animating every new row", () => {
    const css = source("../components/EventsSection.module.css");
    const tsx = source("../components/EventsSection.tsx");

    expect(tsx).toContain("<tbody data-expanded={expanded ? \"\" : undefined}>");
    expect(css).toContain(".table tbody[data-expanded] {");
    expect(css).toContain(".table tbody[data-expanded] tr {");
    expect(css).toContain("animation: none;");
  });

  test("caps the stagger from row six onward", () => {
    const css = source("../components/EventsSection.module.css");
    expect(css).toContain(".table tbody tr:nth-child(n + 6) {");
    expect(css).not.toContain(".table tbody tr:nth-child(6) {");
  });
});

describe("compositor-friendly motion", () => {
  test("updates meter proportions with scaleX instead of width", () => {
    const css = source("../components/Section.module.css");
    const tsx = source("../components/Meter.tsx");

    expect(tsx).toContain("style={{ transform: `scaleX(${percent / 100})` }}");
    expect(tsx).not.toContain("style={{ width:");
    expect(css).not.toMatch(/transition:\s*width\b/);
    expect(css).toMatch(/transition:\s*transform\b/);
  });

  test("animates chart paths individually without remounting the SVG", () => {
    const css = source("../components/TimeChart.module.css");
    const tsx = source("../components/TimeChart.tsx");

    expect(tsx).not.toContain("key={model.series.map");
    expect(tsx).toContain("styles.series");
    expect(css).toContain(".series {");
  });
});
