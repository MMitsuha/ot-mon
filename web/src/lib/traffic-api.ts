import type { Document } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
import {
  type ApiQueryResult,
  parseHistoryQuery,
  type YesterdayQuery,
} from "@/lib/api";
import { trafficDurationStages } from "@/lib/pipelines";
import type {
  TrafficDevice,
  TrafficResponse,
  DeviceInfo,
  YesterdayTotal,
} from "@/lib/types";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

interface TrafficQuery extends YesterdayQuery {
  boundaries: Date[];
}

export function parseTrafficQuery(
  params: URLSearchParams,
  now = Date.now(),
): ApiQueryResult<TrafficQuery> {
  const device = parseHistoryQuery(params, now);
  if (!device.ok) return device;
  if (params.getAll("device").length !== 1) {
    return { ok: false, error: "expected one device" };
  }

  // Only accept a fixed, recent calendar window. Bound both each day and the
  // cumulative offset change, allowing 23/25-hour days and half-hour DST.
  const raw = params.get("days") ?? "";
  if (
    params.getAll("days").length !== 1 ||
    !/^\d{13}(,\d{13}){30}$/.test(raw)
  ) {
    return { ok: false, error: "days must contain 31 midnight timestamps" };
  }
  const days = raw.split(",").map(Number);
  if (
    days[29] > now ||
    days[30] <= now ||
    days.some(
      (time, i) =>
        time % 60_000 !== 0 ||
        Math.abs(time - days[0] - i * DAY_MS) > 2 * HOUR_MS ||
        (i > 0 && Math.abs(time - days[i - 1] - DAY_MS) > 2 * HOUR_MS),
    )
  ) {
    return {
      ok: false,
      error: "expected 30 consecutive local days through today",
    };
  }
  const boundaries = days.map((time) => new Date(time));
  return {
    ok: true,
    value: {
      deviceIp: device.value.deviceIp,
      boundaries,
      start: boundaries[0],
      end: new Date(now),
    },
  };
}

/** The only data leaving MongoDB is one total per reporting device and date. */
export interface TrafficRow extends YesterdayTotal {
  deviceIp: string;
  day: number;
  coveredSec: number;
}

export function trafficPipeline(query: TrafficQuery): Document[] {
  const timestamp = { $gte: query.start, $lt: query.end };
  const ends = query.boundaries.slice(1);
  const midnight = { $arrayElemAt: [ends, "$device_ip.day"] };
  const day = {
    $switch: {
      branches: ends.slice(0, -1).map((end, index) => ({
        case: { $lt: ["$timestamp", end] },
        then: index,
      })),
      default: ends.length - 1,
    },
  };
  return [
    ...(query.deviceIp === ALL_DEVICES
      ? [{ $match: { timestamp } }, { $match: { device_ip: { $gt: "" } } }]
      : [{ $match: { device_ip: query.deviceIp, timestamp } }]),
    {
      $project: {
        _id: 0,
        timestamp: 1,
        // Reuse the duration window with a partition per device *and* day,
        // so every day's last sample gets the same cap as /yesterday-total.
        device_ip: { ip: "$device_ip", day },
        down: { $sum: "$multidial.downspeed" },
        up: { $sum: "$multidial.upspeed" },
      },
    },
    ...trafficDurationStages({ ...query, deviceIp: ALL_DEVICES }),
    {
      $set: {
        // The shared window clips at now. Earlier dates also stop at midnight.
        deltaSec: {
          $min: [
            "$deltaSec",
            { $divide: [{ $subtract: [midnight, "$timestamp"] }, 1000] },
          ],
        },
      },
    },
    {
      $group: {
        _id: "$device_ip",
        downBytes: { $sum: { $multiply: ["$down", "$deltaSec"] } },
        upBytes: { $sum: { $multiply: ["$up", "$deltaSec"] } },
        coveredSec: { $sum: "$deltaSec" },
        sampleCount: { $sum: 1 },
      },
    },
    {
      $project: {
        _id: 0,
        deviceIp: "$_id.ip",
        day: "$_id.day",
        downBytes: { $round: ["$downBytes", 0] },
        upBytes: { $round: ["$upBytes", 0] },
        coveredSec: 1,
        sampleCount: 1,
      },
    },
  ];
}

export function trafficResponse(
  query: TrafficQuery,
  rows: readonly TrafficRow[],
  devices: readonly DeviceInfo[],
): TrafficResponse {
  const days = query.boundaries.slice(0, -1).map((start) => ({
    start: start.getTime(),
    downBytes: 0,
    upBytes: 0,
    sampleCount: 0,
    partial: false,
  }));
  const fleet = query.deviceIp === ALL_DEVICES;
  const shares = new Map<string, TrafficDevice>();
  const active = new Set<string>();
  if (fleet) {
    for (const { device_ip, device_name, disable } of devices) {
      shares.set(device_ip, {
        device_ip,
        device_name,
        uploads: { 7: null, 30: null },
      });
      if (!disable) active.add(device_ip);
    }
  }
  const reporting = days.map(() => 0);
  for (const row of rows) {
    const day = days[row.day];
    day.downBytes += row.downBytes;
    day.upBytes += row.upBytes;
    day.sampleCount += row.sampleCount;
    const end = Math.min(
      query.boundaries[row.day + 1].getTime(),
      query.end.getTime(),
    );
    // Allow one normal poll at either edge of the day.
    day.partial ||= (end - day.start) / 1000 - row.coveredSec > 120;
    if (!fleet) continue;
    if (active.has(row.deviceIp)) reporting[row.day]++;
    const device = shares.get(row.deviceIp) ?? {
      device_ip: row.deviceIp,
      device_name: row.deviceIp,
      uploads: { 7: null, 30: null },
    };
    for (const period of [7, 30] as const) {
      if (row.day >= days.length - period) {
        device.uploads[period] = (device.uploads[period] ?? 0) + row.upBytes;
      }
    }
    shares.set(row.deviceIp, device);
  }
  days.forEach((day, i) => {
    day.partial ||= !day.sampleCount || reporting[i] < active.size;
  });
  return { days, devices: [...shares.values()] };
}
