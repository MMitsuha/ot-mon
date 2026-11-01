import { ALL_DEVICES } from "@/lib/all-devices";
import { DeviceTargetError, parseDeviceTarget } from "@/lib/device-target";
import { DASHBOARD_TIME_RANGES, getBucketMinutes } from "@/lib/time-range";

const ALLOWED_HISTORY_HOURS = new Set<number>(
  DASHBOARD_TIME_RANGES.map(({ hours }) => hours),
);

export type ApiQueryResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface HistoryQuery {
  deviceIp: string;
  hours: number;
  intervalMinutes: number;
  startDate: Date;
}

export interface YesterdayQuery {
  deviceIp: string;
  start: Date;
  end: Date;
}

function parseDevice(
  searchParams: Pick<URLSearchParams, "get">,
): ApiQueryResult<string> {
  const rawDevice = searchParams.get("device");
  if (!rawDevice) return { ok: false, error: "device is required" };
  if (rawDevice.trim() === ALL_DEVICES) {
    return { ok: true, value: ALL_DEVICES };
  }

  try {
    return { ok: true, value: parseDeviceTarget(rawDevice).deviceIp };
  } catch (error) {
    const detail =
      error instanceof DeviceTargetError ? error.message : "unknown error";
    return { ok: false, error: `invalid device: ${detail}` };
  }
}

export function parseHistoryQuery(
  searchParams: Pick<URLSearchParams, "get">,
  now = Date.now(),
): ApiQueryResult<HistoryQuery> {
  const device = parseDevice(searchParams);
  if (!device.ok) return device;

  const rawHours = searchParams.get("hours") ?? "24";
  const hours = Number(rawHours);
  if (!Number.isInteger(hours) || !ALLOWED_HISTORY_HOURS.has(hours)) {
    return {
      ok: false,
      error: `hours must be one of: ${[...ALLOWED_HISTORY_HOURS].join(", ")}`,
    };
  }

  return {
    ok: true,
    value: {
      deviceIp: device.value,
      hours,
      intervalMinutes: getBucketMinutes(hours),
      startDate: new Date(now - hours * 3_600_000),
    },
  };
}

export function parseYesterdayQuery(
  searchParams: Pick<URLSearchParams, "get">,
): ApiQueryResult<YesterdayQuery> {
  const device = parseDevice(searchParams);
  if (!device.ok) return device;

  const start = new Date(searchParams.get("start") ?? "");
  const end = new Date(searchParams.get("end") ?? "");
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    start.getTime() >= end.getTime() ||
    end.getTime() - start.getTime() > 26 * 3_600_000
  ) {
    return {
      ok: false,
      error: "start/end must be a valid ascending range of at most 26 hours",
    };
  }

  return { ok: true, value: { deviceIp: device.value, start, end } };
}
