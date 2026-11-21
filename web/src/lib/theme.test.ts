import { describe, expect, test } from "bun:test";
import * as themeModule from "@/lib/theme";

describe("toggleTheme", () => {
  test("reads the current theme when each deferred update runs", () => {
    const root = { dataset: { theme: "light" } };
    const stored: [string, string][] = [];
    const updates: (() => void)[] = [];
    const storage = {
      setItem(key: string, value: string) {
        stored.push([key, value]);
      },
    };
    const transition = (update: () => void) => {
      updates.push(update);
    };

    expect(typeof themeModule.toggleTheme).toBe("function");
    themeModule.toggleTheme(root, storage, transition);
    themeModule.toggleTheme(root, storage, transition);

    expect(root.dataset.theme).toBe("light");
    updates.forEach((update) => update());
    expect(root.dataset.theme).toBe("light");
    expect(stored).toEqual([
      [themeModule.THEME_STORAGE_KEY, "dark"],
      [themeModule.THEME_STORAGE_KEY, "light"],
    ]);
  });

  test("applies the theme even when storage is unavailable", () => {
    const root = { dataset: { theme: "dark" } };
    const storage = {
      setItem() {
        throw new Error("storage disabled");
      },
    };

    themeModule.toggleTheme(root, storage, (update) => update());
    expect(root.dataset.theme).toBe("light");
  });
});
