import { describe, expect, test } from "bun:test";
import {
  DASHBOARD_TIME_RANGES,
  getBucketMinutes,
  parseRangeParam,
  rangeLabel,
  rangeParam,
} from "@/lib/time-range";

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

describe("range query values", () => {
  test("round-trip every dashboard range", () => {
    for (const { hours } of DASHBOARD_TIME_RANGES) {
      expect(parseRangeParam(rangeParam(hours))).toBe(hours);
    }
    expect(rangeParam(168)).toBe("7d");
    expect(rangeLabel(720)).toBe("30D");
  });

  test("accept either case and reject unknown ranges", () => {
    expect(parseRangeParam("24H")).toBe(24);
    expect(parseRangeParam(" 6h ")).toBe(6);
    expect(parseRangeParam("48h")).toBeNull();
    expect(parseRangeParam("")).toBeNull();
    expect(parseRangeParam(undefined)).toBeNull();
  });
});
