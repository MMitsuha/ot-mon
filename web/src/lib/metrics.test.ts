import { describe, expect, test } from "bun:test";
import { averageBy, usagePercent } from "@/lib/metrics";

describe("averageBy", () => {
  test("averages finite values only", () => {
    expect(
      averageBy(
        [{ value: 2 }, { value: Number.NaN }, { value: 4 }],
        (item) => item.value,
      ),
    ).toBe(3);
  });

  test("skips missing chart readings without counting them as zeros", () => {
    expect(averageBy([undefined, 2, null, 4], (value) => value)).toBe(3);
  });

  test("returns zero when no finite value exists", () => {
    expect(averageBy([Number.NaN], (value) => value)).toBe(0);
  });
});

describe("usagePercent", () => {
  test.each([
    [50, 100, 50],
    [-1, 100, 0],
    [120, 100, 100],
    [1, 0, 0],
    [Number.NaN, 100, 0],
  ])("maps %p of %p to %p percent", (used, total, expected) => {
    expect(usagePercent(used, total)).toBe(expected);
  });
});
