import { describe, expect, test } from "bun:test";
import { buildChart, locate, niceMax, type SeriesSpec } from "@/lib/chart";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = new Date(2026, 9, 9, 14, 20).getTime();

interface Point {
  ts: number;
  down: number | null;
  up?: number | null;
}

const SERIES: SeriesSpec<Point>[] = [
  {
    label: "Download",
    tone: "accent",
    fill: true,
    value: (p) => p.down,
    averagePrefix: "↓ ",
  },
  { label: "Upload", tone: "ink", value: (p) => p.up, averagePrefix: "↑ " },
];

/** One point per `stepMinutes` over the last `hours`, ending at NOW. */
function series(
  hours: number,
  stepMinutes: number,
  value: (index: number) => number,
): Point[] {
  const count = (hours * 60) / stepMinutes;
  return Array.from({ length: count }, (_, index) => ({
    ts: NOW - (count - 1 - index) * stepMinutes * MINUTE,
    down: value(index),
    up: value(index) / 10,
  }));
}

function chart(points: Point[], hours = 1, extra: object = {}) {
  return buildChart({
    points,
    time: (p) => p.ts,
    series: SERIES,
    hours,
    now: NOW,
    format: (v) => `${v.toFixed(1)}`,
    ...extra,
  });
}

describe("niceMax", () => {
  test.each([
    [102.6, 1, 120],
    [88.6, 1, 100],
    [23.5, 1, 24],
    [3, 1, 3.2],
    [0.29, 1, 0.32],
    [1050, 1, 1200],
    [7.5, 1, 8],
    [3 * 1024, 1024, 3.2 * 1024],
  ])("rounds %d (unit %d) up to %d", (value, unit, expected) => {
    expect(niceMax(value, unit)).toBeCloseTo(expected, 9);
  });

  test("falls back to one unit without a positive value", () => {
    expect(niceMax(0, 1024)).toBe(1024);
    expect(niceMax(Number.NaN)).toBe(1);
  });
});

describe("buildChart", () => {
  test("reports an empty chart without samples", () => {
    const model = chart([]);
    expect(model.empty).toBe(true);
    expect(model.samples).toEqual([]);
    expect(model.yTicks).toEqual([]);
  });

  test("spans the selected range, ending at the fetch time", () => {
    const model = chart(series(1, 1, () => 5));
    expect(model.empty).toBe(false);
    expect(model.samples.at(-1)!.x).toBe(100);
    expect(model.xTicks.map((tick) => tick.label)).toEqual([
      "13:20",
      "13:35",
      "13:50",
      "14:05",
      "14:20",
    ]);
    expect(model.gaps).toEqual([]);
  });

  test("rounds the scale up in the unit that fits the peak", () => {
    const MB = 1_048_576;
    const fast = chart(
      series(1, 1, () => 95 * MB),
      1,
      { units: [1024, MB] },
    );
    expect(fast.yTicks.map((tick) => tick.label)).toEqual(
      [30, 60, 90, 120].map((mb) => (mb * MB).toFixed(1)),
    );

    const slow = chart(
      series(1, 1, () => 300 * 1024),
      1,
      { units: [1024, MB] },
    );
    expect(slow.yTicks.at(-1)!.label).toBe((400 * 1024).toFixed(1));
  });

  test("keeps a readable scale for an idle series and honours a fixed top", () => {
    const idle = chart(
      series(1, 1, () => 0),
      1,
      { units: [1, 1024] },
    );
    expect(idle.yTicks.map((tick) => tick.label)).toEqual([
      "1.0",
      "2.0",
      "3.0",
      "4.0",
    ]);

    const percent = chart(
      series(1, 1, () => 30),
      1,
      { max: 100 },
    );
    expect(percent.yTicks.map((tick) => tick.position)).toEqual([
      75, 50, 25, 0,
    ]);
    expect(percent.samples[0].y[0]).toBe(70);
  });

  test("labels each series average on its own side and skips zero averages", () => {
    const model = chart(series(1, 1, (index) => (index % 2 ? 4 : 6)));
    expect(model.averages).toEqual([
      {
        tone: "accent",
        position: 37.5,
        label: "Avg ↓ 5.0",
        side: "left",
        above: false,
      },
      {
        tone: "ink",
        position: 93.75,
        label: "Avg ↑ 0.5",
        side: "right",
        above: true,
      },
    ]);

    const silent = chart(series(1, 1, () => 0));
    expect(silent.averages).toEqual([]);
  });

  test("keeps each color's label on its own side whatever the series order", () => {
    const reversed = chart(
      series(1, 1, () => 5),
      1,
      {
        series: [...SERIES].reverse(),
      },
    );
    expect(reversed.averages.map(({ tone, side }) => ({ tone, side }))).toEqual(
      [
        { tone: "ink", side: "right" },
        { tone: "accent", side: "left" },
      ],
    );
  });

  test("gives each average label its own spot and keeps it in the plot", () => {
    const tones = ["ink", "accent", "blue"] as const;
    const shares = [1, 0.75, 0.5];
    const levels = (level: number) =>
      buildChart({
        points: series(1, 1, () => level),
        time: (p) => p.ts,
        series: shares.map(
          (share, index): SeriesSpec<Point> => ({
            label: `Series ${index}`,
            tone: tones[index],
            value: (p) => (p.down ?? 0) * share,
          }),
        ),
        hours: 1,
        now: NOW,
        max: 100,
        format: (v) => v.toFixed(0),
      }).averages.map(({ position, side, above }) => ({
        position,
        side,
        above,
      }));

    expect(levels(50)).toEqual([
      { position: 50, side: "right", above: true },
      { position: 62.5, side: "left", above: false },
      { position: 75, side: "middle", above: true },
    ]);
    // Averages crowded at the bottom all turn up, each at its own spot.
    expect(levels(2)).toEqual([
      { position: 98, side: "right", above: true },
      { position: 98.5, side: "left", above: true },
      { position: 99, side: "middle", above: true },
    ]);
    // A full scale would push the first label over the top.
    expect(levels(100)[0]).toEqual({
      position: 0,
      side: "right",
      above: false,
    });
  });

  test("marks stretches without samples, including before and after the data", () => {
    const points = series(6, 2, () => 5).filter((point) => {
      const age = NOW - point.ts;
      // Missing: the first hour, 3h–2h ago, and the last 20 minutes.
      return (
        age < 5 * HOUR &&
        (age < 2 * HOUR || age > 3 * HOUR) &&
        age > 20 * MINUTE
      );
    });
    const model = chart(points, 6);
    expect(model.gaps).toHaveLength(3);
    const [leading, middle, trailing] = model.gaps;
    expect(leading.left).toBe(0);
    expect(middle.end - middle.start).toBeGreaterThan(HOUR - 5 * MINUTE);
    expect(trailing.end).toBe(NOW);
    expect(trailing.left + trailing.width).toBeCloseTo(100, 9);
    // The line breaks at the middle gap: two subpaths.
    expect(model.series[0].line.match(/M/g)).toHaveLength(2);
  });

  test("draws a lone sample across its bucket and breaks a series at missing values", () => {
    const points: Point[] = [
      { ts: NOW - 30 * MINUTE, down: 4, up: 1 },
      { ts: NOW - 2 * MINUTE, down: 4, up: null },
      { ts: NOW - MINUTE, down: 4, up: 1 },
      { ts: NOW, down: 4, up: 1 },
    ];
    const model = chart(points);
    // Download: the lone sample 30 minutes ago, then one run of three.
    expect(model.series[0].line.match(/M/g)).toHaveLength(2);
    // 30 minutes into the hour, one 1-minute bucket wide; 4 on a 4.8-high scale.
    expect(model.series[0].line.startsWith("M500 50L516.7 50M")).toBe(true);
    // Upload: the missing value splits the recent run as well.
    expect(model.series[1].line.match(/M/g)).toHaveLength(2);
    expect(model.samples[1].values).toEqual([4, null]);
    expect(model.samples[1].y[1]).toBeNull();
  });
});

describe("locate", () => {
  const points = series(1, 1, () => 5).filter(
    (point) => NOW - point.ts < 20 * MINUTE || NOW - point.ts > 40 * MINUTE,
  );
  const model = chart(points);

  test("snaps to the nearest sample", () => {
    expect(locate(model, 100)).toEqual({
      kind: "sample",
      index: model.samples.length - 1,
    });
    expect(locate(model, 0)).toEqual({ kind: "sample", index: 0 });
    const target = model.samples[5];
    expect(locate(model, target.x + 0.4)).toEqual({ kind: "sample", index: 5 });
  });

  test("reports the gap under the pointer", () => {
    expect(model.gaps).toHaveLength(1);
    expect(locate(model, 50)).toEqual({ kind: "gap", index: 0 });
  });

  test("finds nothing on an empty chart", () => {
    expect(locate(chart([]), 50)).toBeNull();
  });
});
