import { describe, expect, test } from "bun:test";
import { averageBy, maximum, usagePercent } from "@/lib/metrics";

describe("averageBy", () => {
  test("averages finite values only", () => {
    expect(
      averageBy(
        [{ value: 2 }, { value: Number.NaN }, { value: 4 }],
        (item) => item.value,
      ),
    ).toBe(3);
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

describe("maximum", () => {
  test("ignores non-finite values", () => {
    expect(maximum([2, Number.NaN, 5, Number.POSITIVE_INFINITY])).toBe(5);
  });

  test("uses the fallback for an empty series", () => {
    expect(maximum([], 1)).toBe(1);
  });
});
