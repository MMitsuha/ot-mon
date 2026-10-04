import { describe, expect, test } from "bun:test";
import { getBucketMinutes } from "@/lib/time-range";

describe("getBucketMinutes", () => {
  test.each([
    [1, 1],
    [6, 2],
    [24, 5],
    [168, 30],
    [169, 60],
    [720, 60],
  ])("maps %i hours to a %i minute bucket", (hours, interval) => {
    expect(getBucketMinutes(hours)).toBe(interval);
  });
});
