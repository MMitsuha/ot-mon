import {
  formatAxisTime,
  formatClock,
  formatDateTime,
  formatMonthDay,
} from "@/lib/format";
import { getBucketMinutes } from "@/lib/time-range";

/**
 * The time charts plot into a 1000×300 SVG viewBox stretched over the plot
 * area; everything else (ticks, gaps, averages, hover) is placed in percent.
 */
export const VIEW_WIDTH = 1000;
export const VIEW_HEIGHT = 300;

/** A series' color: the emerald accent, the quieter ink, or blue for a third. */
export type SeriesTone = "accent" | "ink" | "blue";

export interface SeriesSpec<T> {
  label: string;
  tone: SeriesTone;
  /** Washes the area under the line. */
  fill?: boolean;
  value: (point: T) => number | null | undefined;
  /** Range average in series units, if known independently of the buckets. */
  average?: number;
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
  /** Prefix before each reference average label; defaults to "Avg". */
  averageLabelPrefix?: string;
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
  /** Where along its line the label sits; see `AVERAGE_PLACEMENTS`. */
  side: "left" | "middle" | "right";
  /** Above the line, unless that would push the label out of the plot. */
  above: boolean;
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

export interface ChartMarker {
  time: number;
  x: number;
  warning: boolean;
}

export interface ChartModel {
  empty: boolean;
  /** Requested cutoff. The first plotted bucket can start before it. */
  rangeStart: number;
  start: number;
  end: number;
  bucketMs: number;
  series: ChartSeries[];
  yTicks: ChartTick[];
  xTicks: ChartTick[];
  gaps: ChartGap[];
  averages: ChartAverage[];
  samples: ChartSample[];
  format: (value: number) => string;
}

const SCALE_HEADROOM = 1.08;
const NICE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const Y_TICK_FRACTIONS = [0.25, 0.5, 0.75, 1];
const X_TICK_FRACTIONS = [0, 0.25, 0.5, 0.75, 1];
/**
 * Where each tone's average label sits, the same in every chart: accent at the
 * left, ink at the right, blue in the middle. A chart gives each series its
 * own tone, so close averages never cover each other's labels.
 */
const AVERAGE_PLACEMENTS: Record<
  SeriesTone,
  Pick<ChartAverage, "side" | "above">
> = {
  accent: { side: "left", above: false },
  ink: { side: "right", above: true },
  blue: { side: "middle", above: true },
};
/** Labels within this many percent of the plot's top or bottom turn inward. */
const AVERAGE_LABEL_EDGE = 12;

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

/** Plot position of a Unix timestamp in milliseconds. */
export function chartX(
  { start, end }: Pick<ChartModel, "start" | "end">,
  time: number,
): number {
  return ((time - start) / (end - start)) * 100;
}

/** The bars divide the full plot into equal cells, including both end cells. */
export function dayIndexAtX(x: number, width: number, days: number) {
  if (!Number.isFinite(x) || !Number.isFinite(width) || width <= 0 || days < 1)
    return null;
  return Math.max(0, Math.min(days - 1, Math.floor((x * days) / width)));
}

export function chartInterval(start: number, end: number): string {
  const sameDay = formatMonthDay(start) === formatMonthDay(end);
  return `${formatDateTime(start)} – ${sameDay ? formatClock(end) : formatDateTime(end)}`;
}

/** Keep the nominal bucket boundaries visible, including a partial live tail. */
export function bucketInterval(
  model: ChartModel,
  time: number,
  partial: (interval: string) => string,
) {
  const start = Math.floor(time / model.bucketMs) * model.bucketMs;
  const end = start + model.bucketMs;
  const interval = chartInterval(start, end);
  return start < model.rangeStart || end > model.end
    ? partial(interval)
    : interval;
}

/** Adjacent targets split at the midpoint so even dense markers are selectable. */
export function markerTarget(markers: readonly ChartMarker[], index: number) {
  const { x } = markers[index];
  const previous = markers[index - 1];
  const next = markers[index + 1];
  // At either edge, let the target extend 8px past the plot to include the
  // whole diamond and shift the rest of its 44px hit area inward.
  const inset = (position: number, limit?: number) => {
    const edge = `clamp(-8px, calc(${position}% - 22px), calc(100% - 36px))`;
    return limit === undefined ? edge : `max(${limit}%, ${edge})`;
  };
  return {
    left: inset(x, previous && (previous.x + x) / 2),
    right: inset(100 - x, next && 100 - (x + next.x) / 2),
  };
}

export function buildChart<T>(spec: ChartSpec<T>): ChartModel {
  const buckets = spec.points
    .map((point) => ({
      time: spec.time(point),
      values: spec.series.map((series) => finiteOrNull(series.value(point))),
    }))
    .filter((sample) => Number.isFinite(sample.time))
    .sort((a, b) => a.time - b.time);

  // An all-null bucket has no position on any visible curve. Excluding it
  // also lets adjacent missing buckets form one gap. Zero is a real reading.
  const samples = buckets.filter(({ values }) =>
    values.some((value) => value !== null),
  );
  const bucketMs = getBucketMinutes(spec.hours) * 60_000;
  const rangeStart = spec.now - spec.hours * 3_600_000;
  const first = samples[0]?.time ?? rangeStart;
  const last = samples.at(-1)?.time ?? spec.now;
  const start = Math.min(rangeStart, first);
  const end = Math.max(spec.now, last);
  const xTicks = X_TICK_FRACTIONS.map((fraction) => ({
    position: fraction * 100,
    label: formatAxisTime(start + fraction * (end - start), spec.hours),
  }));
  if (samples.length === 0) {
    return {
      empty: true,
      rangeStart,
      start,
      end,
      bucketMs,
      series: [],
      yTicks: [],
      xTicks,
      gaps: [],
      averages: [],
      samples: [],
      format: spec.format,
    };
  }

  const x = (time: number) => chartX({ start, end }, time);

  let peak = 0;
  for (const sample of samples) {
    sample.values.forEach((value, index) => {
      if (value === null) return;
      peak = Math.max(
        peak,
        value,
        finiteOrNull(spec.series[index].average) ?? 0,
      );
    });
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
  const plotX = (time: number) => round((x(time) * VIEW_WIDTH) / 100);
  const plotY = (value: number) => round((y(value) * VIEW_HEIGHT) / 100);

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
      if (segment.length === 0) return;
      const path = segment
        .map(([time, value]) => `${plotX(time)} ${plotY(value)}`)
        .join("L");
      const left = plotX(segment[0][0]);
      const right = plotX(segment[segment.length - 1][0]);
      line += `M${path}`;
      area += `M${left} ${VIEW_HEIGHT}L${path}L${right} ${VIEW_HEIGHT}Z`;
      segment = [];
    };

    samples.forEach((sample, sampleIndex) => {
      const value = sample.values[index];
      const previous = samples[sampleIndex - 1];
      if (
        value === null ||
        (previous && sample.time - previous.time > bucketMs)
      ) {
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
      average:
        count > 0 ? (finiteOrNull(seriesSpec.average) ?? total / count) : null,
    };
  });

  const gaps: ChartGap[] = [];
  function addGap(start: number, end: number) {
    if (end > start) {
      const left = x(start);
      gaps.push({ start, end, left, width: x(end) - left });
    }
  }
  // The first sample can be up to a bucket from the range boundary. Each
  // reported bucket then covers only its own interval, including lone points.
  if (first - start > bucketMs || buckets[0].time < first) addGap(start, first);
  for (let index = 1; index < samples.length; index++) {
    addGap(samples[index - 1].time + bucketMs, samples[index].time);
  }
  addGap(last + bucketMs, end);

  const formatTick = spec.formatTick ?? spec.format;

  return {
    empty: false,
    rangeStart,
    start,
    end,
    bucketMs,
    series,
    yTicks: Y_TICK_FRACTIONS.map((fraction) => ({
      position: 100 - fraction * 100,
      label: formatTick(top * fraction),
    })),
    xTicks,
    gaps,
    averages: series.flatMap((item, index): ChartAverage[] => {
      if (item.average === null || item.average <= 0) return [];
      const position = y(item.average);
      const placement = AVERAGE_PLACEMENTS[item.tone];
      const above = placement.above
        ? position >= AVERAGE_LABEL_EDGE
        : position > 100 - AVERAGE_LABEL_EDGE;
      return [
        {
          tone: item.tone,
          position,
          label: `${spec.averageLabelPrefix ?? "Avg"} ${spec.series[index].averagePrefix ?? ""}${spec.format(item.average)}`,
          side: placement.side,
          above,
        },
      ];
    }),
    samples: samples.map((sample) => ({
      time: sample.time,
      x: x(sample.time),
      values: sample.values,
      y: sample.values.map((value) => (value === null ? null : y(value))),
    })),
    format: spec.format,
  };
}

/** What the pointer is over: an aggregation interval or a gap. */
export type ChartFocus =
  | { kind: "sample"; index: number }
  | { kind: "gap"; index: number };

function nearestSample(samples: readonly ChartSample[], time: number): number {
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (samples[middle].time < time) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && time - samples[low - 1].time < samples[low].time - time) {
    low -= 1;
  }
  return low;
}

function timeAtX({ start, end }: ChartModel, x: number): number {
  const fraction = Math.max(0, Math.min(x, 100)) / 100;
  return start + Math.round(fraction * (end - start));
}

/** Resolves a horizontal position, in percent of the plot, to a focus. */
export function locate(model: ChartModel, x: number): ChartFocus | null {
  if (model.empty || !Number.isFinite(x)) return null;
  const time = timeAtX(model, x);
  const index = nearestSample(model.samples, time);
  if (model.samples[index].time !== time) {
    const gap = model.gaps.findIndex(
      ({ start, end }) => time >= start && time <= end,
    );
    if (gap >= 0) return { kind: "gap", index: gap };
    // Use the interval containing the pointer, even close to its right edge.
    if (index > 0 && model.samples[index].time > time) {
      return { kind: "sample", index: index - 1 };
    }
  }
  return { kind: "sample", index };
}

/** A gap still has a real bucket time that other charts may have sampled. */
export function cursorTime(
  model: ChartModel,
  x: number,
  markers?: readonly ChartMarker[],
): number | null {
  const focus = locate(model, x);
  if (!focus) return null;
  if (focus.kind === "sample") return model.samples[focus.index].time;
  const time = timeAtX(model, x);
  const bucket = Math.floor(time / model.bucketMs) * model.bucketMs;
  if (bucket < model.start && markers?.some((marker) => marker.time === bucket))
    return bucket;
  return Math.max(model.gaps[focus.index].start, bucket);
}

/** Only an exact timestamp match can supply a reading on a different plot. */
export function cursorAtTime(
  model: ChartModel,
  time: number,
  markers?: readonly ChartMarker[],
) {
  if (
    model.empty ||
    !Number.isFinite(time) ||
    time < model.start ||
    time > model.end
  ) {
    // An independent event track can outlive the speed samples. A partially
    // covered first bucket keeps its true timestamp at the left boundary.
    const marker = markers?.find((item) => item.time === time);
    return marker ? { time, x: marker.x, sample: null } : null;
  }
  const sample = model.samples[nearestSample(model.samples, time)];
  return {
    time,
    x: chartX(model, time),
    sample: sample.time === time ? sample : null,
  };
}

/** Markers inside a gap get a keyboard stop without adding a chart sample. */
export function cursorStops(
  model: ChartModel,
  markers?: readonly ChartMarker[],
) {
  const times = model.samples.map((sample) => sample.time);
  if (!markers?.length) return times;
  const stops = new Set(times);
  for (const marker of markers) stops.add(marker.time);
  return [...stops].sort((a, b) => a - b);
}

/** The first arrow starts at the newest reading. Home/End always jump. */
export function chartKeyIndex(key: string, current: number, count: number) {
  if (count < 1) return null;
  const last = count - 1;
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return last;
    case "ArrowLeft":
      return current < 0 ? last : Math.max(0, current - 1);
    case "ArrowRight":
      return current < 0 ? last : Math.min(last, current + 1);
    default:
      return null;
  }
}
