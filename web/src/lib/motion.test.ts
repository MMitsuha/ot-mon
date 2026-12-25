import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { crossFade, prefersReducedMotion } from "@/lib/motion";

function withGlobals(
  overrides: { document?: unknown; window?: unknown },
  run: () => void,
): void {
  const globals = globalThis as Record<string, unknown>;
  const hasDocument = "document" in globals;
  const hasWindow = "window" in globals;
  const originalDocument = globals.document;
  const originalWindow = globals.window;

  try {
    if ("document" in overrides) {
      if (overrides.document === undefined) delete globals.document;
      else globals.document = overrides.document;
    }
    if ("window" in overrides) {
      if (overrides.window === undefined) delete globals.window;
      else globals.window = overrides.window;
    }
    run();
  } finally {
    if (hasDocument) globals.document = originalDocument;
    else delete globals.document;
    if (hasWindow) globals.window = originalWindow;
    else delete globals.window;
  }
}

describe("prefersReducedMotion", () => {
  test("returns false when window is unavailable", () => {
    withGlobals({ window: undefined }, () => {
      expect(prefersReducedMotion()).toBe(false);
    });
  });

  test("reflects the browser prefers-reduced-motion media query", () => {
    withGlobals(
      {
        window: {
          matchMedia: (query: string) => ({
            matches: query === "(prefers-reduced-motion: reduce)",
          }),
        },
      },
      () => {
        expect(prefersReducedMotion()).toBe(true);
      },
    );
  });
});

describe("crossFade", () => {
  test("uses the DOM View Transition declaration directly", () => {
    const source = readFileSync(new URL("motion.ts", import.meta.url), "utf8");
    expect(source).not.toContain("as unknown as");
    expect(source).toContain("document.startViewTransition(update)");
  });

  test("runs the update directly when document or startViewTransition is absent", () => {
    let calls = 0;
    withGlobals({ document: undefined, window: undefined }, () => {
      crossFade(() => {
        calls += 1;
      });
    });
    withGlobals({ document: {}, window: undefined }, () => {
      crossFade(() => {
        calls += 1;
      });
    });
    expect(calls).toBe(2);
  });

  test("delegates to document.startViewTransition when supported", () => {
    let transitioned = false;
    let updated = false;
    const fakeDoc = {
      startViewTransition(callback: () => void) {
        expect(this).toBe(fakeDoc);
        transitioned = true;
        callback();
      },
    };

    withGlobals({ document: fakeDoc, window: undefined }, () => {
      crossFade(() => {
        updated = true;
      });
    });

    expect(transitioned).toBe(true);
    expect(updated).toBe(true);
  });

  test("skips view transitions when reduced motion is preferred", () => {
    let transitioned = false;
    let updated = false;
    withGlobals(
      {
        document: {
          startViewTransition() {
            transitioned = true;
          },
        },
        window: {
          matchMedia: () => ({ matches: true }),
        },
      },
      () => {
        crossFade(() => {
          updated = true;
        });
      },
    );

    expect(transitioned).toBe(false);
    expect(updated).toBe(true);
  });

  test("still applies the update if startViewTransition throws", () => {
    let updated = false;
    withGlobals(
      {
        document: {
          startViewTransition() {
            throw new Error("transition aborted");
          },
        },
        window: undefined,
      },
      () => {
        crossFade(() => {
          updated = true;
        });
      },
    );

    expect(updated).toBe(true);
  });
});
