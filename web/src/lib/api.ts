import { DeviceTargetError, parseDeviceTarget } from "@/lib/device-target";

export const DASHBOARD_TIME_RANGES = [
  { label: "1H", hours: 1 },
  { label: "6H", hours: 6 },
  { label: "24H", hours: 24 },
  { label: "7D", hours: 168 },
  { label: "30D", hours: 720 },
] as const;

export type DashboardHours = (typeof DASHBOARD_TIME_RANGES)[number]["hours"];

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

/** Time bucket interval in minutes, matching chart's getExpectedIntervalMs */
export function getInterval(hours: number): number {
  if (hours <= 1) return 1;
  if (hours <= 6) return 2;
  if (hours <= 24) return 5;
  if (hours <= 168) return 30;
  return 60;
}

function parseDevice(
  searchParams: Pick<URLSearchParams, "get">,
): ApiQueryResult<string> {
  const rawDevice = searchParams.get("device");
  if (!rawDevice) return { ok: false, error: "device is required" };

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
      intervalMinutes: getInterval(hours),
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

export function buildApiUrl(
  path: string,
  query: Record<string, string | number>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    searchParams.set(key, String(value));
  }
  return `${path}?${searchParams.toString()}`;
}
