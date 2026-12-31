import { buildChart, type ChartModel, type SeriesSpec } from "@/lib/chart";
import {
  formatBytes,
  formatKbps,
  formatMs,
  formatPercent,
  formatWholePercent,
} from "@/lib/format";
import { DEFAULT_LOCALE, getMessages, type Locale } from "@/lib/i18n";
import { averageBy, usagePercent } from "@/lib/metrics";
import type { DiskDataPoint, DiskSummary, PerDiskSeries } from "@/lib/types";

export type DiskSeriesKey =
  | "read"
  | "write"
  | "rAwait"
  | "wAwait"
  | "svctm"
  | "util"
  | "space";

export interface DiskSeriesSpec extends SeriesSpec<DiskDataPoint> {
  key: DiskSeriesKey;
}

/**
 * The series measured in one unit. Each unit gets a chart of its own, so
 * every line is read against its own axis.
 */
export interface DiskChartSpec {
  key: "throughput" | "latency" | "utilization";
  title: string;
  series: readonly DiskSeriesSpec[];
  /** Scale options, as for `buildChart`. */
  max?: number;
  units?: readonly number[];
  format: (value: number) => string;
  formatTick?: (value: number) => string;
}

export interface DiskChart {
  key: DiskChartSpec["key"];
  title: string;
  model: ChartModel;
}

export interface DiskView {
  utilContributors?: number;
  sn: string;
  /** "SSD", "HDD", or empty when the device does not say. */
  type: string;
  /** e.g. "2.7 TB of 4.0 TB" */
  capacity: string;
  percent: number;
  /** Range averages: read/write throughput, waits, service time, utilization. */
  metrics: readonly {
    label: string;
    value: string;
    peak?: string;
    p95?: string;
  }[];
  /** One chart per unit that has a shown series, in `DISK_CHARTS` order. */
  charts: readonly DiskChart[];
}

interface DiskRange {
  hours: number;
  now: number;
  allDevices?: boolean;
}

/** Latency ticks carry the precision they need: "0.25ms", "1.5ms", "2s". */
function formatLatencyTick(ms: number): string {
  const trim = (value: number) => String(Number(value.toFixed(2)));
  return ms >= 1000 ? `${trim(ms / 1000)}s` : `${trim(ms)}ms`;
}

/** Each chart lists accent, then ink, then blue, so the toggles line up. */
export const DISK_CHARTS: readonly DiskChartSpec[] = [
  {
    key: "throughput",
    title: "Throughput",
    series: [
      {
        key: "read",
        label: "Read",
        tone: "accent",
        fill: true,
        value: (point) => point.rkbs,
      },
      {
        key: "write",
        label: "Write",
        tone: "ink",
        value: (point) => point.wkbs,
      },
    ],
    // Disk throughput is KB/s.
    units: [1, 1024, 1024 ** 2],
    format: formatKbps,
  },
  {
    key: "latency",
    title: "Latency",
    series: [
      {
        key: "rAwait",
        label: "R await",
        tone: "accent",
        value: (point) => point.rAwait,
      },
      {
        key: "wAwait",
        label: "W await",
        tone: "ink",
        value: (point) => point.wAwait,
      },
      {
        key: "svctm",
        label: "Svctm",
        tone: "blue",
        value: (point) => point.svctm,
      },
    ],
    // Milliseconds: tenths for fast disks, whole seconds for stalled ones.
    units: [0.1, 1, 1000],
    format: formatMs,
    formatTick: formatLatencyTick,
  },
  {
    key: "utilization",
    title: "Utilization",
    series: [
      {
        // Washed in accent, like memory usage: the share of capacity in use.
        key: "space",
        label: "Space",
        tone: "accent",
        fill: true,
        value: (point) =>
          point.total > 0 ? usagePercent(point.used, point.total) : null,
      },
      {
        key: "util",
        label: "Util",
        tone: "ink",
        value: (point) => point.util,
      },
    ],
    max: 100,
    format: formatPercent,
    formatTick: formatWholePercent,
  },
];

/** Read and write throughput; the other series start hidden. */
export const DEFAULT_DISK_SERIES: ReadonlySet<DiskSeriesKey> = new Set([
  "read",
  "write",
]);

function seriesStats(key: DiskSeriesKey, stats?: DiskSummary) {
  if (!stats || key === "space") return undefined;
  return stats[key === "read" ? "rkbs" : key === "write" ? "wkbs" : key];
}

/**
 * One disk's charts: each unit with a shown series, plotting only the shown
 * series so that hiding one rescales the rest.
 */
export function buildDiskCharts(
  points: readonly DiskDataPoint[],
  shown: ReadonlySet<DiskSeriesKey>,
  range: DiskRange,
  stats?: DiskSummary,
  locale: Locale = DEFAULT_LOCALE,
): DiskChart[] {
  const messages = getMessages(locale);
  const { allDevices = false, ...timeRange } = range;
  return DISK_CHARTS.flatMap(({ key, series, ...scale }) => {
    const visible = series.filter((item) => shown.has(item.key));
    if (visible.length === 0) return [];
    // The fleet sums utilization across disks, so it can exceed 100%.
    const summedUtil = allDevices && key === "utilization" && shown.has("util");
    const model = buildChart({
      ...scale,
      ...(summedUtil ? { max: undefined } : {}),
      ...timeRange,
      points,
      time: (point) => Date.parse(point.timestamp),
      averageLabelPrefix: messages.common.avg,
      series: visible.map((item) => ({
        ...item,
        label:
          allDevices && item.key === "util"
            ? messages.disks.utilSum
            : messages.disks.series[item.key],
        average: seriesStats(item.key, stats)?.average,
      })),
    });
    return [{ key, title: messages.disks.charts[key], model }];
  });
}

/** Average every IO series, even when hidden. Space shows the latest reading. */
export function buildDiskView(
  disk: PerDiskSeries,
  shown: ReadonlySet<DiskSeriesKey>,
  range: DiskRange,
  locale: Locale = DEFAULT_LOCALE,
): DiskView {
  const messages = getMessages(locale);
  const latest = disk.data.at(-1);
  const total = disk.total || latest?.total || 0;
  const used = latest?.used ?? 0;
  const metrics = DISK_CHARTS.flatMap(({ key, series, format }) =>
    series
      .filter((item) => item.key !== "space")
      .map((item) => {
        const stats = seriesStats(item.key, disk.stats);
        const seriesLabel =
          range.allDevices && item.key === "util"
            ? messages.disks.utilSum
            : messages.disks.series[item.key];
        return {
          label:
            key === "throughput"
              ? messages.disks.throughputAvgLabel(seriesLabel)
              : seriesLabel,
          value:
            stats === null
              ? "—"
              : format(stats?.average ?? averageBy(disk.data, item.value)),
          ...(stats && { peak: format(stats.peak) }),
          ...(stats && item.key === "util" && { p95: format(stats.p95) }),
        };
      }),
  );
  return {
    sn: range.allDevices ? messages.disks.allDisks : disk.sn,
    utilContributors: disk.utilContributors,
    type: (disk.diskType ?? "").toUpperCase(),
    capacity: messages.disks.capacity(formatBytes(used), formatBytes(total)),
    percent: usagePercent(used, total),
    metrics,
    charts: buildDiskCharts(disk.data, shown, range, disk.stats, locale),
  };
}
