import type { XAxisProps } from "recharts";
import { getBucketMinutes } from "@/lib/time-range";

export interface Gap {
  x1: number;
  x2: number;
}

export interface ChartDomain {
  domainMin: number;
  domainMax: number;
  ticks: number[];
}

export interface TimeSeries<TPoint> extends ChartDomain {
  points: TPoint[];
  gaps: Gap[];
}

// Keep every chart's plotting rectangle on the same horizontal guides.
// Charts without a visible right axis reserve the same width as the disk chart.
export const CHART_Y_AXIS_WIDTH = 85;
export const CHART_RIGHT_GUTTER_WIDTH = 52;

export const CHART_MARGIN = {
  top: 5,
  right: 5,
  bottom: 5,
  left: 5,
} as const;

export const CHART_MARGIN_WITH_RIGHT_GUTTER = {
  ...CHART_MARGIN,
  right: CHART_MARGIN.right + CHART_RIGHT_GUTTER_WIDTH,
} as const;

export function formatTickTime(ts: number, hours = 24): string {
  const date = new Date(ts);
  return hours > 24
    ? date.toLocaleDateString([], { month: "short", day: "numeric" })
    : date.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
}

export function formatTooltipTime(ts: number): string {
  return new Date(ts).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function generateTicks(
  start: number,
  end: number,
  count: number,
): number[] {
  const step = (end - start) / count;
  return Array.from({ length: count + 1 }, (_, i) =>
    Math.round(start + step * i),
  );
}

export function getTickCount(hours: number): number {
  if (hours <= 1) return 6;
  if (hours <= 6) return 6;
  if (hours <= 24) return 8;
  return 7;
}

/** Spacing between consecutive points, matching the API's aggregation bucket. */
export function getExpectedIntervalMs(hours: number): number {
  return getBucketMinutes(hours) * 60_000;
}

/**
 * Detect gaps in time-series data and insert null-break points.
 * Returns gap regions, domain max (extended to now if trailing gap),
 * and indices where null points should be inserted.
 */
export function detectGaps(
  timestamps: number[],
  hours: number,
  now = Date.now(),
): { gaps: Gap[]; domainMax: number; nullInsertIndices: Set<number> } {
  if (timestamps.length === 0) {
    return { gaps: [], domainMax: 0, nullInsertIndices: new Set() };
  }

  const threshold = getExpectedIntervalMs(hours) * 2.5;
  const gaps: Gap[] = [];
  const nullInsertIndices = new Set<number>();

  for (let i = 1; i < timestamps.length; i++) {
    const delta = timestamps[i] - timestamps[i - 1];
    if (delta > threshold) {
      gaps.push({ x1: timestamps[i - 1], x2: timestamps[i] });
      nullInsertIndices.add(i);
    }
  }

  const lastTs = timestamps[timestamps.length - 1];
  if (now - lastTs > threshold) {
    gaps.push({ x1: lastTs, x2: now });
  }

  const domainMax =
    gaps.length > 0 ? Math.max(lastTs, ...gaps.map((g) => g.x2)) : lastTs;

  return { gaps, domainMax, nullInsertIndices };
}

export function buildTimeSeries<T, TPoint extends { ts: number }>(
  data: readonly T[],
  hours: number,
  toPoint: (item: T) => TPoint,
  toGapPoint: (timestamp: number) => TPoint,
  now = Date.now(),
): TimeSeries<TPoint> {
  const raw = data
    .map(toPoint)
    .filter((point) => Number.isFinite(point.ts))
    .sort((a, b) => a.ts - b.ts);

  if (raw.length === 0) {
    return {
      points: [],
      gaps: [],
      domainMin: 0,
      domainMax: 1,
      ticks: [],
    };
  }

  const { gaps, domainMax, nullInsertIndices } = detectGaps(
    raw.map((point) => point.ts),
    hours,
    now,
  );

  const points: TPoint[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (nullInsertIndices.has(i)) {
      points.push(toGapPoint(raw[i - 1].ts + 1));
    }
    points.push(raw[i]);
  }

  return {
    points,
    gaps,
    ...computeDomain(raw[0].ts, domainMax, hours),
  };
}

export function computeDomain(
  firstTs: number,
  domainMax: number,
  hours: number,
): ChartDomain {
  const safeDomainMax =
    domainMax > firstTs ? domainMax : firstTs + getExpectedIntervalMs(hours);
  return {
    domainMin: firstTs,
    domainMax: safeDomainMax,
    ticks: generateTicks(firstTs, safeDomainMax, getTickCount(hours)),
  };
}

// Shared Recharts configuration. Spread these onto the Recharts elements
// themselves; the elements must stay direct children of their chart.

export const CHART_GRID_PROPS = {
  strokeDasharray: "3 3",
  stroke: "var(--chart-grid)",
  vertical: false,
} as const;

export function chartAxisProps(fontSize: number) {
  return {
    stroke: "var(--chart-axis)",
    tick: { fill: "var(--chart-tick)", fontSize },
  };
}

/** A time X axis spanning a series' domain, labelled for the selected range. */
export function timeAxisProps(domain: ChartDomain, hours: number): XAxisProps {
  return {
    dataKey: "ts",
    type: "number",
    scale: "time",
    domain: [domain.domainMin, domain.domainMax],
    ticks: domain.ticks,
    tickFormatter: (timestamp: number) => formatTickTime(timestamp, hours),
  };
}

export const TOOLTIP_PROPS = {
  contentStyle: {
    backgroundColor: "var(--chart-tooltip-bg)",
    border: "1px solid var(--chart-tooltip-border)",
    borderRadius: 8,
    color: "var(--text-primary)",
  },
  labelFormatter: (label: unknown) => formatTooltipTime(Number(label)),
} as const;

/** Hatched band drawn over a sampling gap; `fill` references a GapPattern. */
export const GAP_AREA_PROPS = {
  fillOpacity: 1,
  stroke: "var(--chart-gap-border)",
  strokeDasharray: "4 2",
} as const;

export const AVERAGE_LINE_PROPS = {
  strokeDasharray: "6 4",
  strokeOpacity: 0.5,
} as const;
