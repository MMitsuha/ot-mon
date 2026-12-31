import type { Document } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
import type { HistoryQuery } from "@/lib/api";
import { FLEET_LOOKBACK_MS } from "@/lib/mongo-aggregation";
import type {
  DiskSummary,
  HardwareDataPoint,
  HardwareHistory,
  HardwareSummary,
  MetricSummary,
  PerDiskSeries,
  SpeedDataPoint,
  SpeedHistory,
} from "@/lib/types";

export function rangeEnd({ startDate, hours }: HistoryQuery) {
  return new Date(startDate.getTime() + hours * 3_600_000);
}

/**
 * Devices report asynchronously. Measure the fleet at each real sample time
 * by adding the new reading and subtracting the old one when replaced or
 * expired. Combining all changes at the same instant first avoids spurious
 * peaks. An expiry alone never counts as a new sample.
 */
function fleetReadings(
  metrics: readonly string[],
  disks: boolean,
  nullable: boolean,
): Document[] {
  // Track a running contributor count alongside each nullable metric. With
  // no contributors, the running sum is unknown rather than a measured 0.
  const presence = (f: string) => f + "Count";
  const fields = nullable ? [...metrics, ...metrics.map(presence)] : metrics;
  const eachField = (value: (field: string) => Document | string) =>
    Object.fromEntries(fields.map((field) => [field, value(field)]));
  const expiry = { $add: ["$timestamp", FLEET_LOOKBACK_MS] };
  return [
    // The hardware chart has many more fields than its distributions. Drop
    // them before sorting by device, particularly for a full 30-day window.
    {
      $project: {
        _id: 0,
        timestamp: 1,
        device_ip: 1,
        ...(disks && { sn: 1 }),
        ...Object.fromEntries(metrics.map((field) => [field, 1])),
      },
    },
    {
      $setWindowFields: {
        partitionBy: disks ? { device: "$device_ip", sn: "$sn" } : "$device_ip",
        sortBy: { timestamp: 1 },
        output: { next: { $shift: { output: "$timestamp", by: 1 } } },
      },
    },
    ...(nullable
      ? [
          {
            $set: Object.fromEntries(
              metrics.map((f) => [
                presence(f),
                { $cond: [{ $isNumber: "$" + f }, 1, 0] },
              ]),
            ),
          },
        ]
      : []),
    {
      $project: {
        _id: 0,
        changes: [
          { time: "$timestamp", reported: true, ...eachField((f) => "$" + f) },
          {
            time: { $min: [expiry, { $ifNull: ["$next", expiry] }] },
            reported: false,
            ...eachField((f) => ({ $multiply: [-1, "$" + f] })),
          },
        ],
      },
    },
    { $unwind: "$changes" },
    {
      $group: {
        _id: "$changes.time",
        reported: { $max: "$changes.reported" },
        ...eachField((f) => ({ $sum: "$changes." + f })),
      },
    },
    {
      $setWindowFields: {
        sortBy: { _id: 1 },
        output: eachField((f) => ({
          $sum: "$" + f,
          window: { documents: ["unbounded", "current"] },
        })),
      },
    },
    { $match: { reported: true } },
    ...(nullable
      ? [
          {
            $set: Object.fromEntries(
              metrics.map((f) => [
                f,
                { $cond: [{ $gt: ["$" + presence(f), 0] }, "$" + f, null] },
              ]),
            ),
          },
        ]
      : []),
  ];
}

/** Run on raw values in parallel with the chart aggregation, before bucketing. */
export function distributionStages(
  query: HistoryQuery,
  fields: readonly string[],
  { disks = false, nullable = false } = {},
): Document[] {
  const fleet = query.deviceIp === ALL_DEVICES;
  const group: Document = { _id: disks && !fleet ? "$sn" : null };
  const projection: Document = { _id: 0 };
  if (disks) projection.sn = fleet ? { $literal: "All disks" } : "$_id";
  for (const field of fields) {
    const value = "$" + field;
    group[field + "Avg"] = { $avg: value };
    group[field + "Peak"] = { $max: value };
    group[field + "P95"] = {
      $percentile: { input: value, p: [0.95], method: "approximate" },
    };
    const metric = {
      average: value + "Avg",
      peak: value + "Peak",
      p95: { $arrayElemAt: [value + "P95", 0] },
    };
    projection[field] = nullable
      ? { $cond: [{ $isNumber: metric.average }, metric, null] }
      : metric;
  }
  return [
    ...(fleet ? fleetReadings(fields, disks, nullable) : []),
    {
      $match: {
        [fleet ? "_id" : "timestamp"]: {
          $gte: query.startDate,
          $lt: rangeEnd(query),
        },
      },
    },
    { $group: group },
    { $project: projection },
  ];
}

export interface SpeedFacets {
  points: SpeedDataPoint[];
  stats: { down: MetricSummary; up: MetricSummary }[];
  members: {
    _id: string;
    last: Date;
    seconds: number;
    downBytes: number;
    upBytes: number;
    connected: number;
    total: number;
    current: { down: number; up: number; connected: number; total: number };
  }[];
}

export function speedHistory(
  query: HistoryQuery,
  { points, stats, members }: SpeedFacets,
  monitored?: ReadonlySet<string>,
): SpeedHistory {
  const end = rangeEnd(query);
  const asOf = end.toISOString();
  const [rates] = stats;
  if (!rates || !members.length) return { asOf, points, summary: null };

  const live = members.filter(
    (m) =>
      (!monitored || monitored.has(m._id)) &&
      end.getTime() - m.last.getTime() < FLEET_LOOKBACK_MS,
  );
  const lastSample = new Date(
    Math.max(...members.map((m) => m.last.getTime())),
  ).toISOString();
  const sum = (
    key: "connected" | "total" | "seconds" | "downBytes" | "upBytes",
  ) => members.reduce((total, m) => total + m[key], 0);
  const current = (key: keyof SpeedFacets["members"][number]["current"]) =>
    live.reduce((total, m) => total + m.current[key], 0);
  const lineSamples = sum("total");
  return {
    asOf,
    points,
    summary: {
      down: { ...rates.down, bytes: Math.round(sum("downBytes")) },
      up: { ...rates.up, bytes: Math.round(sum("upBytes")) },
      onlineRate:
        lineSamples > 0 ? (100 * sum("connected")) / lineSamples : null,
      coverage: Math.min(
        100,
        (100 * sum("seconds")) / (query.hours * 3600 * members.length),
      ),
      coverageByDevice: members.map(({ _id, seconds }) => ({
        device: _id,
        percent: Math.min(100, (100 * seconds) / (query.hours * 3600)),
      })),
      lastSample,
      reporting: live.map((m) => m._id),
      interruptions: live.flatMap(({ _id, current }) =>
        current.total > current.connected
          ? [{ device: _id, count: current.total - current.connected }]
          : [],
      ),
      latest: live.length
        ? {
            timestamp: lastSample,
            totalDownSpeed: current("down"),
            totalUpSpeed: current("up"),
            connectedLine: current("connected"),
            totalLine: current("total"),
          }
        : null,
    },
  };
}

export interface HardwareFacets {
  points: HardwareDataPoint[];
  stats: HardwareSummary[];
  current: NonNullable<HardwareHistory["current"]>[];
}

export interface DiskFacets {
  points: PerDiskSeries[];
  stats: (DiskSummary & { sn: string })[];
}

export function diskHistory({ points, stats }: DiskFacets): PerDiskSeries[] {
  const byDisk = new Map(stats.map(({ sn, ...summary }) => [sn, summary]));
  return points.map((disk) => ({ ...disk, stats: byDisk.get(disk.sn) }));
}
