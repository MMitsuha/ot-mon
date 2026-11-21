import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as motion from "@/lib/motion";

describe("dialog motion", () => {
  test("uses the longest transition duration and delay pair", () => {
    expect(typeof motion.transitionTimeMs).toBe("function");
    expect(
      motion.transitionTimeMs({
        transitionDuration: "120ms, 1s",
        transitionDelay: "20ms, 0ms",
      }),
    ).toBe(1000);
    expect(
      motion.transitionTimeMs({
        transitionDuration: "100ms, 200ms",
        transitionDelay: "50ms",
      }),
    ).toBe(250);
  });

  test("accepts only the dialog's own opacity transition end", () => {
    const dialog = {};
    expect(typeof motion.isOpacityTransitionEnd).toBe("function");
    expect(
      motion.isOpacityTransitionEnd({
        target: dialog,
        currentTarget: dialog,
        propertyName: "opacity",
      }),
    ).toBe(true);
    expect(
      motion.isOpacityTransitionEnd({
        target: {},
        currentTarget: dialog,
        propertyName: "opacity",
      }),
    ).toBe(false);
    expect(
      motion.isOpacityTransitionEnd({
        target: dialog,
        currentTarget: dialog,
        propertyName: "transform",
      }),
    ).toBe(false);
  });

  test("keeps dialog timing tied to CSS rather than a duplicate constant", () => {
    const source = readFileSync(
      new URL("../components/SpeedSection.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toContain("EXIT_MS");
    expect(source).toContain("transitionTimeMs");
    expect(source).toContain("isOpacityTransitionEnd");
  });
});

describe("crossFade types", () => {
  test("uses the DOM View Transition declaration directly", () => {
    const source = readFileSync(new URL("motion.ts", import.meta.url), "utf8");
    expect(source).not.toContain("as unknown as");
    expect(source).toContain("document.startViewTransition(update)");
  });
});
