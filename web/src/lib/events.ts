import { parseDeviceTarget } from "@/lib/device-target";
import { buildApiUrl } from "@/lib/http";
import { DEFAULT_LOCALE, getMessages, type Locale } from "@/lib/i18n";
import type { DashboardHours } from "@/lib/time-range";
import type { ReloginEvent, ReloginEventSummary } from "@/lib/types";

export const EVENT_FILTERS = [
  "all",
  "auto_disconnect",
  "daily_schedule",
  "manual",
  "failed",
] as const;
export type EventFilter = (typeof EVENT_FILTERS)[number];

export function isEventFilter(value: string): value is EventFilter {
  return EVENT_FILTERS.some((filter) => filter === value);
}

// Use the same validation for query parameters, the line selector and jumps.
export const LINE_TAG = /^(?=.*\S)[^\p{Cc}]{1,128}$/u;
export const EVENT_PAGE_SIZE = 10;

/** An unknown trigger is shown as stored. Only the poller records causes. */
export function describeTrigger(
  trigger: string,
  locale: Locale = DEFAULT_LOCALE,
  reason?: ReloginEvent["reason"],
) {
  const { events, common } = getMessages(locale);
  switch (trigger) {
    case "auto_disconnect":
      return {
        label:
          reason === "no_public_ip"
            ? events.noPublicIp
            : reason === "disconnect"
              ? events.disconnect
              : events.automatic,
        tone: "accent",
      } as const;
    case "daily_schedule":
      return { label: events.filters.daily_schedule, tone: "neutral" } as const;
    case "manual":
      return { label: events.filters.manual, tone: "outline" } as const;
    default:
      return { label: trigger || common.unknown, tone: "neutral" } as const;
  }
}

export interface EventLine {
  tag: string;
  device_ip?: string;
  device_name?: string;
}

export function eventLineKey(line: EventLine): string {
  return JSON.stringify([line.device_ip, line.tag]);
}

export function eventLineLabel(line: EventLine, locale: Locale) {
  const { events } = getMessages(locale);
  if (!line.device_ip) return events.combinedLine(line.tag);
  const { device_name: name, device_ip: ip } = line;
  const device = name && name !== ip ? `${name} · ${ip}` : ip;
  return events.deviceLine(device, line.tag);
}

/** Keep explicit device choices even when the names and tags both match. */
export function eventLines(
  summary: ReloginEventSummary,
  allDevices: boolean,
): EventLine[] {
  if (!allDevices) return summary.lines.map((tag) => ({ tag }));
  const choices = summary.lineOptions ?? [];
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { tag } of choices) {
    if (seen.has(tag)) repeated.add(tag);
    seen.add(tag);
  }
  // A cached response from an older server only has the combined tags.
  const combined = summary.lines.filter(
    (tag) => repeated.has(tag) || !seen.has(tag),
  );
  return [...choices, ...combined.map((tag) => ({ tag }))];
}

export interface EventSelection {
  filter: EventFilter;
  line?: EventLine;
  bucket?: number;
  page: number;
  asOf?: number;
}

export function eventPageUrl(
  device: string,
  hours: DashboardHours,
  { filter, line, bucket, page, asOf }: EventSelection,
): string | null {
  if (
    page === 1 &&
    filter === "all" &&
    !line &&
    bucket === undefined &&
    asOf === undefined
  ) {
    return null; // The dashboard already fetched this view and its markers.
  }
  return buildApiUrl("/api/relogin-events", {
    device,
    hours,
    page,
    limit: EVENT_PAGE_SIZE,
    ...(filter !== "all" && { filter }),
    ...(line && { line: line.tag }),
    ...(line?.device_ip && { lineDevice: line.device_ip }),
    ...(bucket !== undefined && { bucket }),
    ...(asOf !== undefined && { asOf }),
  });
}

/** Never send an aggregate device ID or an unsupported tag to the line view. */
export function lineInspection(event: ReloginEvent) {
  const time = Date.parse(event.timestamp);
  if (!LINE_TAG.test(event.tag) || !Number.isFinite(time) || !event.device_ip) {
    return null;
  }
  try {
    const { deviceIp } = parseDeviceTarget(event.device_ip);
    return { device: deviceIp, tag: event.tag, time };
  } catch {
    return null;
  }
}
