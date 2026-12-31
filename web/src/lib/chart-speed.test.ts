import { describe, expect, test } from "bun:test";
import { buildChart, cursorAtTime, cursorStops, cursorTime } from "@/lib/chart";
import { speedAnnotations } from "@/lib/chart-speed";
import { DASHBOARD_TIME_RANGES } from "@/lib/time-range";
import type { SpeedDataPoint } from "@/lib/types";

const NOW = Date.UTC(2026, 2, 15, 12);
const iso = (time: number) => new Date(time).toISOString();
const point = (time: number, connectedLine: number): SpeedDataPoint => ({
  timestamp: iso(time),
  totalDownSpeed: 12,
  totalUpSpeed: 5,
  connectedLine,
  totalLine: 4,
});

function speedChart(points: SpeedDataPoint[], hours: number, now = NOW) {
  return buildChart({
    points,
    time: (p) => Date.parse(p.timestamp),
    series: [
      { tone: "ink", label: "Download", value: (p) => p.totalDownSpeed },
    ],
    hours,
    now,
    format: String,
  });
}

describe("speed annotations", () => {
  test("a failed speed request does not label event-only buckets as missing samples", () => {
    const model = speedChart([], 1);
    const events = [{ timestamp: iso(NOW), count: 1, failed: 0 }];
    const failed = speedAnnotations(model, undefined, events, "zh");
    const empty = speedAnnotations(model, [], events, "zh");
    expect(failed.markers).toEqual(empty.markers);
    expect(failed.details(NOW).map(({ value }) => value)).toEqual([
      "不可用",
      "1",
    ]);
    expect(empty.details(NOW).map(({ value }) => value)).toEqual([
      "无采样",
      "1",
    ]);
  });

  test("distinguishes an unavailable events response from zero relogins", () => {
    const points = [point(NOW, 2)];
    const model = speedChart(points, 1);
    expect(
      speedAnnotations(model, points, undefined).details(NOW)[1].value,
    ).toBe("Unavailable");
    expect(speedAnnotations(model, points, []).details(NOW)[1].value).toBe("0");
  });

  for (const { hours, intervalMinutes, label } of DASHBOARD_TIME_RANGES) {
    test(`matches ${label} relogins and line counts by bucket, including gaps`, () => {
      const bucket = intervalMinutes * 60_000;
      const earlier = NOW - 2 * bucket;
      const missing = NOW - bucket;
      const points = [point(NOW, 0), point(earlier, 3)];
      const model = speedChart(points, hours);
      const { details, markers } = speedAnnotations(model, points, [
        { timestamp: iso(earlier), count: 2, failed: 1 },
        { timestamp: iso(missing), count: 1, failed: 0 },
      ]);

      expect(details(earlier)).toEqual([
        { label: "Connected", value: "3 / 4" },
        { label: "Relogins", value: "2 · 1 failed" },
      ]);
      expect(details(NOW).map((row) => row.value)).toEqual(["0 / 4", "0"]);
      expect(markers.map((item) => item.warning)).toEqual([true, false]);
      expect(markers[0].x).toBe(model.samples[0].x);
      expect(cursorTime(model, markers[1].x)).toBe(missing);
      expect(cursorAtTime(model, missing)?.sample).toBeNull();
      expect(details(missing).map((row) => row.value)).toEqual([
        "No sample",
        "1",
      ]);
      expect(cursorStops(model, markers)).toEqual([earlier, missing, NOW]);
      expect(cursorStops(model)).toEqual([earlier, NOW]);
    });
  }

  test("ignores invalid and out-of-range markers and combines a repeated bucket", () => {
    const points = [point(NOW, 4)];
    const model = speedChart(points, 1);
    const { markers, details } = speedAnnotations(model, points, [
      { timestamp: "bad", count: 7, failed: 0 },
      { timestamp: iso(NOW + 60_000), count: 7, failed: 0 },
      { timestamp: iso(NOW - 3_660_000), count: 7, failed: 0 },
      { timestamp: iso(NOW), count: 1, failed: 0 },
      { timestamp: iso(NOW), count: 2, failed: 2 },
    ]);
    expect(markers).toEqual([{ time: NOW, x: 100, warning: true }]);
    expect(details(NOW)[1].value).toBe("3 · 2 failed");
  });

  test("keeps an independent sorted event track with no invented speed values", () => {
    const model = speedChart([], 1);
    const earlier = NOW - 1_800_000;
    const { markers, details } = speedAnnotations(
      model,
      [],
      [
        { timestamp: iso(NOW), count: 3, failed: 1 },
        { timestamp: iso(earlier), count: 1, failed: 0 },
        { timestamp: iso(earlier), count: 2, failed: 0 },
        { timestamp: iso(NOW - 60_000), count: 0, failed: 0 },
        { timestamp: iso(NOW - 3_660_000), count: 4, failed: 2 },
      ],
    );
    expect(model.empty).toBe(true);
    expect(model.samples).toEqual([]);
    expect(markers).toEqual([
      { time: earlier, x: 50, warning: false },
      { time: NOW, x: 100, warning: true },
    ]);
    expect(details(earlier).map(({ value }) => value)).toEqual([
      "No sample",
      "3",
    ]);
    expect(details(NOW)[1].value).toBe("3 · 1 failed");
    expect(cursorStops(model, markers)).toEqual([earlier, NOW]);
    expect(cursorAtTime(model, earlier, markers)).toEqual({
      time: earlier,
      x: 50,
      sample: null,
    });
    expect(cursorAtTime(model, earlier + 60_000, markers)).toBeNull();
  });

  test("retains a relogin in a partially covered first bucket", () => {
    const points = [point(NOW, 4)];
    const model = speedChart(points, 1, NOW + 30_000);
    const { markers, details } = speedAnnotations(model, points, [
      { timestamp: iso(NOW - 3_600_000), count: 2, failed: 0 },
    ]);
    expect(markers[0].x).toBe(0);
    expect(markers[0].time).toBe(NOW - 3_600_000);
    expect(cursorTime(model, 0, markers)).toBe(markers[0].time);
    expect(cursorAtTime(model, markers[0].time, markers)).toEqual({
      time: NOW - 3_600_000,
      x: 0,
      sample: null,
    });
    expect(details(markers[0].time)[1].value).toBe("2");
  });

  test("a missing rate cannot hide independently sampled connected counts or relogins", () => {
    const points = [{ ...point(NOW, 0), totalDownSpeed: Number.NaN }];
    const model = speedChart(points, 24);
    const { details, markers } = speedAnnotations(
      model,
      points,
      [{ timestamp: iso(NOW), count: 2, failed: 1 }],
      "zh",
    );
    expect(model.empty).toBe(true);
    expect(cursorStops(model, markers)).toEqual([NOW]);
    expect(details(NOW).map((row) => row.value)).toEqual([
      "0 / 4",
      "2 次 · 1 次失败",
    ]);
  });

  test("does not turn missing line counts into zero", () => {
    const points = [point(NOW, Number.NaN)];
    const { details } = speedAnnotations(speedChart(points, 1), points, []);
    expect(details(NOW)[0].value).toBe("No sample");
  });
});
