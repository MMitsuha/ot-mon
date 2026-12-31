import { describe, expect, test } from "bun:test";
import {
  bucketInterval,
  buildChart,
  chartInterval,
  chartKeyIndex,
  cursorAtTime,
  cursorTime,
  locate,
  markerTarget,
  niceMax,
  type SeriesSpec,
} from "@/lib/chart";
import { DASHBOARD_TIME_RANGES } from "@/lib/time-range";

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

  test("ignores timestamps without a finite value in the visible series", () => {
    const model = chart([
      { ts: NOW - 2 * MINUTE, down: null, up: Number.NaN },
      { ts: NOW - MINUTE, down: Number.POSITIVE_INFINITY, up: null },
      { ts: Number.NaN, down: 4, up: 5 },
    ]);
    expect(model.empty).toBe(true);
    expect(model.samples).toEqual([]);
    expect(model.yTicks).toEqual([]);
    expect(model.averages).toEqual([]);
    expect(cursorTime(model, 50)).toBeNull();
    expect(
      chart([{ ts: NOW, down: null, up: 9 }], 1, {
        series: [{ ...SERIES[0], average: 12 }],
      }).empty,
    ).toBe(true);
  });

  test("hatches contiguous missing buckets while retaining zero and partial samples", () => {
    const start = NOW - HOUR;
    const model = chart([
      { ts: start, down: null },
      { ts: start + MINUTE, down: 2 },
      { ts: start + 2 * MINUTE, down: null, up: null },
      { ts: start + 3 * MINUTE, down: Number.NaN },
      { ts: start + 4 * MINUTE, down: null, up: 0 },
      { ts: start + 5 * MINUTE, down: 0, up: null },
      { ts: start + 6 * MINUTE, down: null, up: null },
    ]);
    expect(model.empty).toBe(false);
    expect(model.samples.map(({ values }) => values)).toEqual([
      [2, null],
      [null, 0],
      [0, null],
    ]);
    expect(model.series.map(({ average }) => average)).toEqual([1, 0]);
    expect(model.gaps.map((gap) => [gap.start, gap.end])).toEqual([
      [start, start + MINUTE],
      [start + 2 * MINUTE, start + 4 * MINUTE],
      [start + 6 * MINUTE, NOW],
    ]);
    expect(model.series[0].line.match(/M/g)).toHaveLength(2);
    expect(model.series[0].area.match(/Z/g)).toHaveLength(2);
    expect(cursorTime(model, 5)).toBe(start + 3 * MINUTE);
  });

  test("a missing series cannot inflate the scale or invent an average", () => {
    const model = chart([{ ts: NOW, down: 0, up: null }], 1, {
      series: [SERIES[0], { ...SERIES[1], average: 999 }],
    });
    expect(model.series[1]).toMatchObject({
      line: "",
      area: "",
      average: null,
    });
    expect(model.yTicks.at(-1)?.label).toBe("4.0");
    expect(model.samples[0].y).toEqual([100, null]);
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

  test("uses range averages for both the reference and the scale", () => {
    const model = chart(
      series(1, 1, () => 5),
      1,
      {
        series: [
          { ...SERIES[0], average: 10 },
          { ...SERIES[1], average: 0 },
        ],
      },
    );
    expect(model.series.map((series) => series.average)).toEqual([10, 0]);
    expect(model.averages).toHaveLength(1);
    expect(model.averages[0].label).toBe("Avg ↓ 10.0");
    expect(model.averages[0].position).toBeCloseTo(100 - (10 / 12) * 100);
  });

  test("falls back to the sampled mean for an invalid average", () => {
    const model = chart(
      series(1, 1, () => 5),
      1,
      {
        series: [{ ...SERIES[0], average: Number.NaN }],
      },
    );
    expect(model.series[0].average).toBe(5);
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

  for (const { hours, intervalMinutes, label } of DASHBOARD_TIME_RANGES) {
    test(`breaks the line and fill at a single missing bucket in ${label}`, () => {
      const bucket = intervalMinutes * MINUTE;
      const points = series(hours, intervalMinutes, () => 5).filter(
        (point) => point.ts !== NOW - 3 * bucket,
      );
      const model = chart(points, hours);
      expect(model.gaps).toHaveLength(1);
      expect(model.gaps[0]).toMatchObject({
        start: NOW - 3 * bucket,
        end: NOW - 2 * bucket,
      });
      expect(model.series[0].line.match(/M/g)).toHaveLength(2);
      expect(model.series[0].area.match(/Z/g)).toHaveLength(2);
      const { left, width } = model.gaps[0];
      expect(locate(model, left)).toEqual({ kind: "gap", index: 0 });
      expect(locate(model, left + width)).toMatchObject({ kind: "sample" });
    });
  }
});

describe("locate", () => {
  const points = series(1, 1, () => 5).filter(
    (point) => NOW - point.ts < 20 * MINUTE || NOW - point.ts > 40 * MINUTE,
  );
  const model = chart(points);

  test("reads the containing interval all the way to its right edge", () => {
    expect(locate(model, 100)).toEqual({
      kind: "sample",
      index: model.samples.length - 1,
    });
    expect(locate(model, 0)).toEqual({ kind: "sample", index: 0 });
    const target = model.samples[5];
    expect(locate(model, target.x + 0.4)).toEqual({ kind: "sample", index: 5 });
    expect(locate(model, target.x + 1.6)).toEqual({ kind: "sample", index: 5 });
    expect(locate(model, model.samples[6].x)).toEqual({
      kind: "sample",
      index: 6,
    });
  });

  test("reports the gap under the pointer", () => {
    expect(model.gaps).toHaveLength(1);
    expect(locate(model, 50)).toEqual({ kind: "gap", index: 0 });
  });

  test("finds nothing on an empty chart", () => {
    expect(locate(chart([]), 50)).toBeNull();
  });
});

describe("chart intervals", () => {
  test("spells out both local dates when a bucket spans midnight", () => {
    const at = new Date(2026, 11, 31, 23, 55).getTime();
    expect(chartInterval(at, at + 5 * MINUTE)).toBe(
      "12/31 23:55 – 01/01 00:00",
    );
  });

  for (const { hours, intervalMinutes, label } of DASHBOARD_TIME_RANGES) {
    test(`${label} uses the API interval and labels partially queried buckets`, () => {
      const now = Date.UTC(2026, 9, 7, 12, 0, 30);
      const bucket = intervalMinutes * MINUTE;
      const last = now - 30_000;
      const first = last - hours * HOUR;
      const model = chart([{ ts: first, down: 1 }], hours, { now });
      const partial = (text: string) => `partial ${text}`;
      expect(bucketInterval(model, first, partial)).toBe(
        partial(chartInterval(first, first + bucket)),
      );
      expect(bucketInterval(model, first + bucket, partial)).toBe(
        chartInterval(first + bucket, first + 2 * bucket),
      );
      expect(bucketInterval(model, last, partial)).toBe(
        partial(chartInterval(last, last + bucket)),
      );
    });
  }

  test("marker targets meet at the nearest-neighbour boundary and cover both end diamonds", () => {
    const markers = [0, 47, 49, 100].map((x) => ({
      x,
      time: x,
      warning: false,
    }));
    expect(markerTarget(markers, 0).left).toContain("clamp(-8px");
    expect(markerTarget(markers, 3).right).toContain("clamp(-8px");
    expect(markerTarget(markers, 1).right).toStartWith("max(52%,");
    expect(markerTarget(markers, 2).left).toStartWith("max(48%,");
  });
});

describe("shared chart cursor", () => {
  test("sample and marker navigation share first, last and boundary behavior", () => {
    expect(chartKeyIndex("ArrowLeft", -1, 3)).toBe(2);
    expect(chartKeyIndex("ArrowRight", -1, 3)).toBe(2);
    expect(chartKeyIndex("ArrowLeft", 2, 3)).toBe(1);
    expect(chartKeyIndex("ArrowRight", 0, 3)).toBe(1);
    expect(chartKeyIndex("ArrowLeft", 0, 3)).toBe(0);
    expect(chartKeyIndex("ArrowRight", 2, 3)).toBe(2);
    expect(chartKeyIndex("Home", 1, 3)).toBe(0);
    expect(chartKeyIndex("End", 1, 3)).toBe(2);
    expect(chartKeyIndex("End", -1, 0)).toBeNull();
    for (const key of ["Escape", "Enter", " ", "Tab"]) {
      expect(chartKeyIndex(key, 1, 3)).toBeNull();
    }
  });

  test("projects real times across fetch offsets without borrowing another value", () => {
    const points = series(1, 1, (index) => index);
    const first = chart(points);
    const second = chart(points, 1, { now: NOW + MINUTE / 2 });
    const time = cursorTime(first, 50);
    expect(time).toBe(NOW - 30 * MINUTE);
    const other = cursorAtTime(second, time!);
    expect(other?.x).toBeCloseTo(50 - 50 / 60);
    expect(other?.sample?.values[0]).toBe(29);
    expect(cursorAtTime(second, time! + 1)?.sample).toBeNull();
  });

  test("keeps gap buckets selectable without inventing readings", () => {
    const points = series(1, 1, () => 7);
    const sparse = chart(points.filter((p) => p.ts !== NOW - 30 * MINUTE));
    const time = cursorTime(sparse, 50.7);
    expect(time).toBe(NOW - 30 * MINUTE);
    expect(cursorAtTime(sparse, time!)).toMatchObject({ x: 50, sample: null });
    expect(cursorAtTime(chart(points), time!)?.sample?.values[0]).toBe(7);
  });

  test("includes both edges of missing history and rejects out-of-range times", () => {
    const model = chart([{ ts: NOW - 30 * MINUTE, down: 1 }]);
    expect(locate(model, 0)).toEqual({ kind: "gap", index: 0 });
    expect(locate(model, 100)).toEqual({ kind: "gap", index: 1 });
    expect(cursorAtTime(model, NOW - HOUR - 1)).toBeNull();
    expect(cursorAtTime(model, NOW + 1)).toBeNull();
    expect(cursorAtTime(model, Number.NaN)).toBeNull();
    expect(cursorAtTime(chart([]), NOW)).toBeNull();
    expect(cursorTime(chart([]), 50)).toBeNull();
  });
});
