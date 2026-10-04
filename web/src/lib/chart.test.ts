import { describe, expect, test } from "bun:test";
import {
  buildTimeSeries,
  CHART_MARGIN,
  CHART_MARGIN_WITH_RIGHT_GUTTER,
  CHART_RIGHT_GUTTER_WIDTH,
  CHART_Y_AXIS_WIDTH,
  detectGaps,
  formatTickTime,
  getExpectedIntervalMs,
} from "@/lib/chart";

const MINUTE = 60_000;

describe("getExpectedIntervalMs", () => {
  test.each([
    [1, MINUTE],
    [6, 2 * MINUTE],
    [24, 5 * MINUTE],
    [168, 30 * MINUTE],
    [720, 60 * MINUTE],
  ])("spaces points of a %i hour range %i ms apart", (hours, interval) => {
    expect(getExpectedIntervalMs(hours)).toBe(interval);
  });
});

describe("chart layout", () => {
  test("aligns single- and dual-axis plot boundaries", () => {
    const singleAxisLeft =
      CHART_MARGIN_WITH_RIGHT_GUTTER.left + CHART_Y_AXIS_WIDTH;
    const dualAxisLeft = CHART_MARGIN.left + CHART_Y_AXIS_WIDTH;
    const singleAxisRight = CHART_MARGIN_WITH_RIGHT_GUTTER.right;
    const dualAxisRight =
      CHART_MARGIN.right + CHART_RIGHT_GUTTER_WIDTH;

    expect(singleAxisLeft).toBe(dualAxisLeft);
    expect(singleAxisRight).toBe(dualAxisRight);
  });
});

describe("formatTickTime", () => {
  const timestamp = Date.parse("2026-07-14T12:34:00.000Z");

  test("shows time for ranges up to one day", () => {
    expect(formatTickTime(timestamp, 24)).toBe(
      new Date(timestamp).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
  });

  test("shows dates for multi-day ranges", () => {
    expect(formatTickTime(timestamp, 720)).toBe(
      new Date(timestamp).toLocaleDateString([], {
        month: "short",
        day: "numeric",
      }),
    );
  });
});

describe("detectGaps", () => {
  test("handles an empty series", () => {
    expect(detectGaps([], 1, 10 * MINUTE)).toEqual({
      gaps: [],
      domainMax: 0,
      nullInsertIndices: new Set(),
    });
  });

  test("marks internal and trailing sampling gaps", () => {
    const result = detectGaps([0, MINUTE, 4 * MINUTE], 1, 7 * MINUTE);
    expect(result.gaps).toEqual([
      { x1: MINUTE, x2: 4 * MINUTE },
      { x1: 4 * MINUTE, x2: 7 * MINUTE },
    ]);
    expect(result.nullInsertIndices).toEqual(new Set([2]));
    expect(result.domainMax).toBe(7 * MINUTE);
  });
});

describe("buildTimeSeries", () => {
  test("sorts points, drops invalid timestamps, and inserts a null break", () => {
    const result = buildTimeSeries(
      [
        { timestamp: new Date(4 * MINUTE).toISOString(), value: 4 },
        { timestamp: "invalid", value: 99 },
        { timestamp: new Date(MINUTE).toISOString(), value: 1 },
      ],
      1,
      (point) => ({
        ts: new Date(point.timestamp).getTime(),
        value: point.value as number | null,
      }),
      (ts) => ({ ts, value: null }),
      4 * MINUTE,
    );

    expect(result.points).toEqual([
      { ts: MINUTE, value: 1 },
      { ts: MINUTE + 1, value: null },
      { ts: 4 * MINUTE, value: 4 },
    ]);
    expect(result.gaps).toEqual([{ x1: MINUTE, x2: 4 * MINUTE }]);
    expect(result.domainMin).toBe(MINUTE);
    expect(result.domainMax).toBe(4 * MINUTE);
  });

  test("returns a stable empty domain when no point is usable", () => {
    const result = buildTimeSeries(
      [{ timestamp: "invalid" }],
      24,
      (point) => ({ ts: new Date(point.timestamp).getTime(), value: 1 }),
      (ts) => ({ ts, value: null as number | null }),
    );
    expect(result).toEqual({
      points: [],
      gaps: [],
      domainMin: 0,
      domainMax: 1,
      ticks: [],
    });
  });

  test("gives a single point a non-degenerate time domain", () => {
    const result = buildTimeSeries(
      [{ timestamp: new Date(MINUTE).toISOString(), value: 1 }],
      1,
      (point) => ({
        ts: new Date(point.timestamp).getTime(),
        value: point.value,
      }),
      (ts) => ({ ts, value: null as number | null }),
      MINUTE,
    );
    expect(result.domainMin).toBe(MINUTE);
    expect(result.domainMax).toBe(2 * MINUTE);
    expect(new Set(result.ticks).size).toBeGreaterThan(1);
  });
});
