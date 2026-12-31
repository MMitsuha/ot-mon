import type { Document } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
import {
  type ApiQueryResult,
  type HistoryQuery,
  parseHistoryQuery,
} from "@/lib/api";
import { parseDeviceTarget } from "@/lib/device-target";
import { type EventFilter, isEventFilter, LINE_TAG } from "@/lib/events";
import { isoTimestamp, minuteBucket } from "@/lib/mongo-aggregation";
import { RELOGIN_EVENTS_LIMIT, reloginEventsPipeline } from "@/lib/pipelines";
import { rangeEnd } from "@/lib/range-statistics";
import type {
  ReloginEvent,
  ReloginEventSummary,
  ReloginEventsResponse,
  ReloginMarker,
} from "@/lib/types";

type EventsQuery = HistoryQuery & {
  line?: string;
  lineDevice?: string;
  filter: EventFilter;
  bucket?: number;
  page: number;
  limit: number;
};

const byTag = new Intl.Collator("en", { numeric: true });
const MAX_SNAPSHOT_AGE = 30 * 24 * 3_600_000;

function positiveInteger(value: string): number {
  return /^[1-9]\d{0,12}$/.test(value) ? Number(value) : NaN;
}

export function parseEventsQuery(
  params: URLSearchParams,
  now = Date.now(),
): ApiQueryResult<EventsQuery> {
  for (const key of [
    "device",
    "hours",
    "line",
    "lineDevice",
    "filter",
    "bucket",
    "page",
    "limit",
    "asOf",
  ]) {
    if (params.getAll(key).length > 1) {
      return { ok: false, error: `duplicate ${key}` };
    }
  }
  // When paging, keep the window fixed even if a new event arrives.
  const end = params.has("asOf") ? positiveInteger(params.get("asOf")!) : now;
  if (!(end <= now && end >= now - MAX_SNAPSHOT_AGE)) {
    return { ok: false, error: "invalid event snapshot" };
  }
  const history = parseHistoryQuery(params, end);
  if (!history.ok) return history;
  const filter = params.get("filter") ?? "all";
  if (!isEventFilter(filter))
    return { ok: false, error: "invalid event filter" };

  const page = positiveInteger(params.get("page") ?? "1");
  const limit = positiveInteger(
    params.get("limit") ?? String(RELOGIN_EVENTS_LIMIT),
  );
  if (!(limit <= RELOGIN_EVENTS_LIMIT && (page - 1) * limit <= 2_147_483_647)) {
    return { ok: false, error: "invalid event page or limit" };
  }
  const query: EventsQuery = { ...history.value, filter, page, limit };
  const line = params.get("line");
  if (line !== null) {
    if (!LINE_TAG.test(line)) return { ok: false, error: "invalid line tag" };
    query.line = line;
  }
  const lineDevice = params.get("lineDevice");
  if (lineDevice !== null) {
    if (!line || query.deviceIp !== ALL_DEVICES) {
      return { ok: false, error: "lineDevice requires a fleet line filter" };
    }
    try {
      query.lineDevice = parseDeviceTarget(lineDevice).deviceIp;
    } catch {
      return { ok: false, error: "invalid line device" };
    }
  }

  if (params.has("bucket")) {
    // The first plotted marker can be clipped to the visible range boundary.
    const time = positiveInteger(params.get("bucket")!);
    const width = query.intervalMinutes * 60_000;
    const start = Math.floor(time / width) * width;
    if (!(time < end && start + width > query.startDate.getTime())) {
      return { ok: false, error: "invalid event bucket" };
    }
    query.bucket = start;
  }
  return { ok: true, value: query };
}

const failureCount = { $sum: { $cond: [{ $eq: ["$success", true] }, 0, 1] } };
const triggerCount = (trigger: string) => ({
  $sum: { $cond: [{ $eq: ["$trigger", trigger] }, 1, 0] },
});

function eventFilters(query: EventsQuery): Document[] {
  const match: Document = {};
  if (query.line) match.tag = query.line;
  if (query.lineDevice) match.device_ip = query.lineDevice;
  if (query.filter === "failed") match.success = { $ne: true };
  else if (query.filter !== "all") match.trigger = query.filter;
  if (query.bucket !== undefined) {
    match.timestamp = {
      $gte: new Date(query.bucket),
      $lt: new Date(query.bucket + query.intervalMinutes * 60_000),
    };
  }
  return Object.keys(match).length ? [{ $match: match }] : [];
}

export function eventsPipeline(
  query: EventsQuery,
  deviceIps?: readonly string[],
): Document[] {
  const [scope, ...rows] = reloginEventsPipeline(
    query,
    query.limit,
    deviceIps,
    (query.page - 1) * query.limit,
  );
  // Keep the fleet allow-list and rolling window outside the facets. A line
  // scope or partly visible chart bucket can only narrow that outer match.
  const filters = eventFilters(query);
  return [
    scope,
    {
      $facet: {
        ...(filters.length && { range: [{ $count: "total" }] }),
        events: [...filters, ...rows],
        summary: [
          ...filters,
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              failed: failureCount,
              automatic: triggerCount("auto_disconnect"),
              daily: triggerCount("daily_schedule"),
              manual: triggerCount("manual"),
              latest: { $max: "$timestamp" },
            },
          },
        ],
        lines: [
          ...filters,
          {
            $match: {
              tag: { $regex: LINE_TAG.source },
              $expr: { $eq: [{ $type: "$tag" }, "string"] },
            },
          },
          {
            $group: {
              _id: { device: "$device_ip", tag: "$tag" },
              device_name: {
                $top: {
                  sortBy: { timestamp: -1, _id: -1 },
                  output: { $ifNull: ["$device_name", ""] },
                },
              },
              count: { $sum: 1 },
            },
          },
          {
            $sort: { count: -1, device_name: 1, "_id.device": 1, "_id.tag": 1 },
          },
          { $limit: RELOGIN_EVENTS_LIMIT + 1 },
          {
            $project: {
              _id: 0,
              tag: "$_id.tag",
              device_ip: "$_id.device",
              device_name: 1,
              count: 1,
            },
          },
        ],
        markers: [
          ...filters,
          {
            $group: {
              _id: minuteBucket(query.intervalMinutes),
              count: { $sum: 1 },
              failed: failureCount,
            },
          },
          { $sort: { _id: 1 } },
          {
            $project: {
              _id: 0,
              timestamp: isoTimestamp("$_id"),
              count: 1,
              failed: 1,
            },
          },
        ],
      },
    },
  ];
}

export interface EventFacets {
  events: ReloginEvent[];
  range?: { total: number }[];
  summary: (Pick<
    ReloginEventSummary,
    "total" | "failed" | "automatic" | "daily" | "manual"
  > & { latest: Date })[];
  lines: (ReloginEventSummary["lineOptions"][number] & { count: number })[];
  markers: ReloginMarker[];
}

export function eventsResponse(
  result?: EventFacets,
  query?: EventsQuery,
): ReloginEventsResponse {
  const counts = result?.summary[0];
  const total = counts?.total ?? 0;
  const failed = counts?.failed ?? 0;
  const busiest = result?.lines[0];
  const lineOptions = (result?.lines ?? [])
    .slice(0, RELOGIN_EVENTS_LIMIT)
    .map(({ device_ip, device_name, tag }) => ({ device_ip, device_name, tag }))
    .sort(
      (a, b) =>
        byTag.compare(a.device_name, b.device_name) ||
        byTag.compare(a.device_ip, b.device_ip) ||
        byTag.compare(a.tag, b.tag),
    );
  const limit = query?.limit ?? RELOGIN_EVENTS_LIMIT;
  return {
    events: result?.events.slice(0, limit) ?? [],
    truncated: total > (query?.page ?? 1) * limit,
    rangeTotal: result?.range?.[0]?.total ?? total,
    ...(query && { asOf: rangeEnd(query).toISOString() }),
    summary: {
      total,
      succeeded: total - failed,
      failed,
      automatic: counts?.automatic ?? 0,
      daily: counts?.daily ?? 0,
      manual: counts?.manual ?? 0,
      latest: counts?.latest.toISOString() ?? null,
      busiest: busiest
        ? {
            device: busiest.device_name,
            device_ip: busiest.device_ip,
            tag: busiest.tag,
            count: busiest.count,
          }
        : null,
      lines: [...new Set(lineOptions.map((line) => line.tag))].sort(
        byTag.compare,
      ),
      lineOptions,
      ...((result?.lines.length ?? 0) > RELOGIN_EVENTS_LIMIT && {
        linesTruncated: true,
      }),
    },
    markers: result?.markers ?? [],
  };
}
