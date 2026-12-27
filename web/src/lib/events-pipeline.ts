import type { Document } from "mongodb";
import {
  type ApiQueryResult,
  type HistoryQuery,
  parseHistoryQuery,
} from "@/lib/api";
import { isoTimestamp, minuteBucket } from "@/lib/mongo-aggregation";
import { RELOGIN_EVENTS_LIMIT, reloginEventsPipeline } from "@/lib/pipelines";
import type {
  ReloginEvent,
  ReloginEventSummary,
  ReloginEventsResponse,
  ReloginMarker,
} from "@/lib/types";

type EventsQuery = HistoryQuery & { line?: string };

// Keep spaces and non-ASCII names intact. Exclude blank tags and controls
// from both the selector and the query it sends.
const LINE_TAG = /^(?=.*\S)[^\p{Cc}]{1,128}$/u;
const byTag = new Intl.Collator("en", { numeric: true });

export function parseEventsQuery(
  params: URLSearchParams,
): ApiQueryResult<EventsQuery> {
  const history = parseHistoryQuery(params);
  if (!history.ok) return history;
  const lines = params.getAll("line");
  if (!lines.length) return history;
  if (lines.length !== 1 || !LINE_TAG.test(lines[0])) {
    return { ok: false, error: "invalid line tag" };
  }
  return { ok: true, value: { ...history.value, line: lines[0] } };
}

const failureCount = { $sum: { $cond: [{ $eq: ["$success", true] }, 0, 1] } };
const triggerCount = (trigger: string) => ({
  $sum: { $cond: [{ $eq: ["$trigger", trigger] }, 1, 0] },
});

export function eventsPipeline(
  query: EventsQuery,
  deviceIps?: readonly string[],
): Document[] {
  // Share the existing device/range match. Only the rows use its sort and cap.
  const [match, ...events] = reloginEventsPipeline(
    query,
    RELOGIN_EVENTS_LIMIT,
    deviceIps,
  );
  return [
    match,
    ...(query.line ? [{ $match: { tag: query.line } }] : []),
    {
      $facet: {
        events,
        summary: [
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
          {
            $group: {
              // Distinguish devices even if their names or tags coincide.
              _id: { device: "$device_ip", tag: "$tag" },
              device: {
                $top: {
                  sortBy: { timestamp: -1 },
                  output: { $ifNull: ["$device_name", ""] },
                },
              },
              count: { $sum: 1 },
            },
          },
          {
            $match: {
              "_id.tag": { $regex: LINE_TAG.source },
              $expr: { $eq: [{ $type: "$_id.tag" }, "string"] },
            },
          },
          {
            $group: {
              _id: null,
              tags: { $addToSet: "$_id.tag" },
              busiest: {
                $top: {
                  sortBy: { count: -1, device: 1, "_id.tag": 1 },
                  output: {
                    device: "$device",
                    tag: "$_id.tag",
                    count: "$count",
                  },
                },
              },
            },
          },
        ],
        markers: [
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
  summary: (Pick<
    ReloginEventSummary,
    "total" | "failed" | "automatic" | "daily" | "manual"
  > & { latest: Date })[];
  lines: { tags: string[]; busiest: ReloginEventSummary["busiest"] }[];
  markers: ReloginMarker[];
}

export function eventsResponse(result?: EventFacets): ReloginEventsResponse {
  const counts = result?.summary[0];
  const total = counts?.total ?? 0;
  const failed = counts?.failed ?? 0;
  const lines = result?.lines[0];
  return {
    events: result?.events.slice(0, RELOGIN_EVENTS_LIMIT) ?? [],
    truncated: total > RELOGIN_EVENTS_LIMIT,
    summary: {
      total,
      succeeded: total - failed,
      failed,
      automatic: counts?.automatic ?? 0,
      daily: counts?.daily ?? 0,
      manual: counts?.manual ?? 0,
      latest: counts?.latest.toISOString() ?? null,
      busiest: lines?.busiest ?? null,
      lines: lines ? [...lines.tags].sort(byTag.compare) : [],
    },
    markers: result?.markers ?? [],
  };
}
