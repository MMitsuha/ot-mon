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

  test("keeps an empty speed chart empty", () => {
    const { markers } = speedAnnotations(
      speedChart([], 1),
      [],
      [{ timestamp: iso(NOW), count: 3, failed: 1 }],
    );
    expect(markers).toEqual([]);
  });

  test("retains a relogin in a partially covered first bucket", () => {
    const points = [point(NOW, 4)];
    const model = speedChart(points, 1, NOW + 30_000);
    const { markers, details } = speedAnnotations(model, points, [
      { timestamp: iso(NOW - 3_600_000), count: 2, failed: 0 },
    ]);
    expect(markers[0].x).toBe(0);
    expect(cursorTime(model, 0)).toBe(markers[0].time);
    expect(details(markers[0].time)[1].value).toBe("2");
  });

  test("does not turn missing line counts into zero", () => {
    const points = [point(NOW, Number.NaN)];
    const { details } = speedAnnotations(speedChart(points, 1), points, []);
    expect(details(NOW)[0].value).toBe("No sample");
  });
});
