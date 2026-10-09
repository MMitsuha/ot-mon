import { formatAxisTime } from "@/lib/format";
import { getBucketMinutes } from "@/lib/time-range";

/**
 * The time charts plot into a 1000×300 SVG viewBox stretched over the plot
 * area; everything else (ticks, gaps, averages, hover) is placed in percent.
 */
export const VIEW_WIDTH = 1000;
export const VIEW_HEIGHT = 300;

/** A series' color: the design's gold accent, or the quieter ink. */
export type SeriesTone = "accent" | "ink";

export interface SeriesSpec<T> {
  label: string;
  tone: SeriesTone;
  /** Washes the area under the line. */
  fill?: boolean;
  value: (point: T) => number | null | undefined;
  /** Precedes the value in the average label, e.g. "↓ ". */
  averagePrefix?: string;
}

export interface ChartSpec<T> {
  points: readonly T[];
  time: (point: T) => number;
  series: readonly SeriesSpec<T>[];
  /** The selected range, which also sets the bucket width. */
  hours: number;
  /** End of the range: when the data was fetched. */
  now: number;
  /** A fixed top for the scale, such as 100 for percentages. */
  max?: number;
  /**
   * Units the scale's top is rounded in, smallest first. The largest unit
   * that does not exceed the data's peak is used; the scale never drops
   * below four of the smallest unit.
   */
  units?: readonly number[];
  /** Formats values for the tooltip and average labels. */
  format: (value: number) => string;
  /** Formats y-axis labels; defaults to `format`. */
  formatTick?: (value: number) => string;
}

export interface ChartSeries {
  label: string;
  tone: SeriesTone;
  fill: boolean;
  /** SVG path data in viewBox units; empty when the series has no values. */
  line: string;
  area: string;
  average: number | null;
}

export interface ChartTick {
  /** Percent from the top (y ticks) or from the left (x ticks). */
  position: number;
  label: string;
}

/** A stretch of the range without samples. */
export interface ChartGap {
  start: number;
  end: number;
  /** Percent from the left. */
  left: number;
  width: number;
}

export interface ChartAverage {
  tone: SeriesTone;
  /** Percent from the top. */
  position: number;
  label: string;
  /** The first series labels its average on the right, the second on the left. */
  side: "left" | "right";
}

export interface ChartSample {
  time: number;
  /** Percent from the left. */
  x: number;
  /** One value per series; null where the sample lacks it. */
  values: (number | null)[];
  /** Percent from the top, per series. */
  y: (number | null)[];
}

export interface ChartModel {
  empty: boolean;
  series: ChartSeries[];
  yTicks: ChartTick[];
  xTicks: ChartTick[];
  gaps: ChartGap[];
  averages: ChartAverage[];
  samples: ChartSample[];
  format: (value: number) => string;
}

/** Consecutive samples further apart than this many buckets leave a gap. */
const GAP_BUCKETS = 2.5;
const SCALE_HEADROOM = 1.08;
const NICE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const Y_TICK_FRACTIONS = [0.25, 0.5, 0.75, 1];
const X_TICK_FRACTIONS = [0, 0.25, 0.5, 0.75, 1];

/**
 * Rounds a scale's top up so that each of its four ticks lands on a clean
 * multiple of `unit` (1, 1.2, 1.5, 2, … × 10ⁿ): 25/50/75/100, never 6.3/12.5.
 */
export function niceMax(value: number, unit = 1): number {
  if (!(value > 0)) return unit;
  const ticks = Y_TICK_FRACTIONS.length;
  const step = value / ticks / unit;
  const power = 10 ** Math.floor(Math.log10(step));
  const nice = NICE_STEPS.find(
    (candidate) => candidate * power >= step * (1 - 1e-9),
  );
  return (nice ?? 10) * power * unit * ticks;
}

function pickUnit(peak: number, units: readonly number[]): number {
  let unit = units[0];
  for (const candidate of units) {
    if (peak >= candidate) unit = candidate;
  }
  return unit;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const round = (value: number) => Math.round(value * 10) / 10;

export function buildChart<T>(spec: ChartSpec<T>): ChartModel {
  const samples = spec.points
    .map((point) => ({
      time: spec.time(point),
      values: spec.series.map((series) => finiteOrNull(series.value(point))),
    }))
    .filter((sample) => Number.isFinite(sample.time))
    .sort((a, b) => a.time - b.time);

  if (samples.length === 0) {
    return {
      empty: true,
      series: [],
      yTicks: [],
      xTicks: [],
      gaps: [],
      averages: [],
      samples: [],
      format: spec.format,
    };
  }

  const bucketMs = getBucketMinutes(spec.hours) * 60_000;
  const gapMs = bucketMs * GAP_BUCKETS;
  const first = samples[0].time;
  const last = samples[samples.length - 1].time;
  const start = Math.min(spec.now - spec.hours * 3_600_000, first);
  const end = Math.max(spec.now, last);
  const x = (time: number) => ((time - start) / (end - start)) * 100;

  let peak = 0;
  for (const sample of samples) {
    for (const value of sample.values) {
      if (value !== null && value > peak) peak = value;
    }
  }
  const units = spec.units ?? [1];
  const top =
    spec.max && spec.max > 0
      ? spec.max
      : Math.max(
          niceMax(peak * SCALE_HEADROOM, pickUnit(peak, units)),
          4 * units[0],
        );
  const y = (value: number) =>
    100 - Math.min(Math.max(value / top, 0), 1) * 100;

  const series = spec.series.map((seriesSpec, index): ChartSeries => {
    let line = "";
    let area = "";
    let count = 0;
    let total = 0;
    let segment: [number, number][] = [];
    const flush = () => {
      if (segment.length === 1) {
        // A lone sample still covers its bucket, so draw it that wide.
        const [[time, value]] = segment;
        segment.push([Math.min(time + bucketMs, end), value]);
      }
      if (segment.length > 1) {
        const points = segment.map(
          ([time, value]) =>
            `${round((x(time) * VIEW_WIDTH) / 100)} ${round((y(value) * VIEW_HEIGHT) / 100)}`,
        );
        const left = round((x(segment[0][0]) * VIEW_WIDTH) / 100);
        const right = round(
          (x(segment[segment.length - 1][0]) * VIEW_WIDTH) / 100,
        );
        line += `M${points.join("L")}`;
        area += `M${left} ${VIEW_HEIGHT}L${points.join("L")}L${right} ${VIEW_HEIGHT}Z`;
      }
      segment = [];
    };

    samples.forEach((sample, sampleIndex) => {
      const value = sample.values[index];
      const previous = samples[sampleIndex - 1];
      if (value === null || (previous && sample.time - previous.time > gapMs)) {
        flush();
      }
      if (value !== null) {
        segment.push([sample.time, value]);
        count += 1;
        total += value;
      }
    });
    flush();

    return {
      label: seriesSpec.label,
      tone: seriesSpec.tone,
      fill: seriesSpec.fill ?? false,
      line,
      area,
      average: count > 0 ? total / count : null,
    };
  });

  const gapRanges: [number, number][] = [];
  if (first - start > gapMs) gapRanges.push([start, first]);
  for (let index = 1; index < samples.length; index += 1) {
    if (samples[index].time - samples[index - 1].time > gapMs) {
      gapRanges.push([samples[index - 1].time, samples[index].time]);
    }
  }
  if (end - last > gapMs) gapRanges.push([last, end]);

  const formatTick = spec.formatTick ?? spec.format;

  return {
    empty: false,
    series,
    yTicks: Y_TICK_FRACTIONS.map((fraction) => ({
      position: 100 - fraction * 100,
      label: formatTick(top * fraction),
    })),
    xTicks: X_TICK_FRACTIONS.map((fraction) => ({
      position: fraction * 100,
      label: formatAxisTime(start + fraction * (end - start), spec.hours),
    })),
    gaps: gapRanges.map(([gapStart, gapEnd]) => ({
      start: gapStart,
      end: gapEnd,
      left: x(gapStart),
      width: x(gapEnd) - x(gapStart),
    })),
    averages: series.flatMap((item, index): ChartAverage[] =>
      item.average !== null && item.average > 0
        ? [
            {
              tone: item.tone,
              position: y(item.average),
              label: `Avg ${spec.series[index].averagePrefix ?? ""}${spec.format(item.average)}`,
              side: index === 0 ? "right" : "left",
            },
          ]
        : [],
    ),
    samples: samples.map((sample) => ({
      time: sample.time,
      x: x(sample.time),
      values: sample.values,
      y: sample.values.map((value) => (value === null ? null : y(value))),
    })),
    format: spec.format,
  };
}

/** What the pointer is over: the nearest sample, or a gap without samples. */
export type ChartFocus =
  | { kind: "sample"; index: number }
  | { kind: "gap"; index: number };

/** Resolves a horizontal position, in percent of the plot, to a focus. */
export function locate(model: ChartModel, x: number): ChartFocus | null {
  const { samples, gaps } = model;
  if (samples.length === 0) return null;

  const gap = gaps.findIndex(({ left, width }) => x > left && x < left + width);
  if (gap >= 0) return { kind: "gap", index: gap };

  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (samples[middle].x < x) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && x - samples[low - 1].x < samples[low].x - x) low -= 1;
  return { kind: "sample", index: low };
}
