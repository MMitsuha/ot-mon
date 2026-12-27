import { type NextRequest, NextResponse } from "next/server";
import { ALL_DEVICES } from "@/lib/all-devices";
import { DeviceTargetError, parseDeviceTarget } from "@/lib/device-target";
import { DASHBOARD_TIME_RANGES, DEFAULT_HOURS } from "@/lib/time-range";

const HOUR_MS = 3_600_000;
type SearchParams = Pick<URLSearchParams, "get">;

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

function parseDevice(searchParams: SearchParams): ApiQueryResult<string> {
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
  searchParams: SearchParams,
  now = Date.now(),
): ApiQueryResult<HistoryQuery> {
  const device = parseDevice(searchParams);
  if (!device.ok) return device;

  const hours = Number(searchParams.get("hours") ?? DEFAULT_HOURS);
  const range = DASHBOARD_TIME_RANGES.find((range) => range.hours === hours);
  if (!range) {
    return {
      ok: false,
      error: `hours must be one of: ${DASHBOARD_TIME_RANGES.map((r) => r.hours).join(", ")}`,
    };
  }

  return {
    ok: true,
    value: {
      deviceIp: device.value,
      hours,
      intervalMinutes: range.intervalMinutes,
      startDate: new Date(now - hours * HOUR_MS),
    },
  };
}

export function parseYesterdayQuery(
  searchParams: SearchParams,
): ApiQueryResult<YesterdayQuery> {
  const device = parseDevice(searchParams);
  if (!device.ok) return device;

  const start = new Date(searchParams.get("start") ?? "");
  const end = new Date(searchParams.get("end") ?? "");
  const duration = end.getTime() - start.getTime();
  if (!Number.isFinite(duration) || duration <= 0 || duration > 26 * HOUR_MS) {
    return {
      ok: false,
      error: "start/end must be a valid ascending range of at most 26 hours",
    };
  }

  return { ok: true, value: { deviceIp: device.value, start, end } };
}

export function queryRoute<Q, T>(
  parse: (params: URLSearchParams) => ApiQueryResult<Q>,
  load: (query: Q, params: SearchParams) => Promise<T>,
) {
  return async function GET(request: NextRequest) {
    const query = parse(request.nextUrl.searchParams);
    if (!query.ok) {
      return NextResponse.json({ error: query.error }, { status: 400 });
    }
    return NextResponse.json(
      await load(query.value, request.nextUrl.searchParams),
    );
  };
}

/** Existing API clients get the original series unless they opt into statistics. */
export function historyRoute<T>(
  load: (query: HistoryQuery, stats: boolean) => Promise<T>,
) {
  return queryRoute(parseHistoryQuery, (query, params) =>
    load(query, params.get("stats") === "1"),
  );
}
