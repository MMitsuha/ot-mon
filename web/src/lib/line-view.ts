import { buildChart } from "@/lib/chart";
import { formatPercent, formatSpeed } from "@/lib/format";
import { DEFAULT_LOCALE, getMessages, htmlLang, type Locale } from "@/lib/i18n";
import { SPEED_UNIT_SIZES, type SpeedUnit } from "@/lib/speed-unit";
import { getBucketMinutes, type DashboardHours } from "@/lib/time-range";
import type {
  LineBucket,
  LineHistory,
  LinesResponse,
  LineSummary,
} from "@/lib/types";

export const LINE_COLUMNS = [
  { key: "tag", label: "Line" },
  { key: "status", label: "Status" },
  { key: "down", label: "Down" },
  { key: "up", label: "Up" },
  { key: "share", label: "Upload share" },
  { key: "onlineRate", label: "Online" },
  { key: "relogins", label: "Relogins" },
] as const;

export interface LineSort {
  key: (typeof LINE_COLUMNS)[number]["key"];
  direction: "ascending" | "descending";
}

const collators: Record<Locale, Intl.Collator> = {
  en: new Intl.Collator(htmlLang("en"), { numeric: true }),
  zh: new Intl.Collator(htmlLang("zh"), { numeric: true }),
};
const byName = collators.en;

export function lineStatus(status: string | null) {
  switch (status) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "disconnected":
    case "offline":
      return "Disconnected";
    case "stale":
      return "Stale";
    case null:
      return "Missing";
    default:
      return "Unknown";
  }
}

export function sortLines(
  lines: readonly LineSummary[],
  { key, direction }: LineSort,
  locale: Locale = DEFAULT_LOCALE,
) {
  const sign = direction === "ascending" ? 1 : -1;
  const collator = collators[locale];
  const statusLabels = getMessages(locale).lines.status;
  const value = (line: LineSummary) =>
    key === "status" && line.status !== null
      ? statusLabels[lineStatus(line.status)]
      : line[key];
  return [...lines].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    const tie = byName.compare(a.tag, b.tag);
    // Unknown readings always follow real values, including zero.
    if (left === null || right === null) {
      return Number(left === null) - Number(right === null) || tie;
    }
    const order =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : collator.compare(String(left), String(right));
    return sign * order || tie;
  });
}

export function buildLineChart(
  { asOf, points }: LineHistory,
  line: Pick<LineSummary, "avgDown" | "avgUp">,
  hours: DashboardHours,
  unit: SpeedUnit,
  locale: Locale = DEFAULT_LOCALE,
) {
  const messages = getMessages(locale);
  return buildChart({
    points: points.some((p) => p.down !== null || p.up !== null) ? points : [],
    time: (point) => Date.parse(point.timestamp),
    averageLabelPrefix: messages.common.avg,
    series: [
      {
        label: messages.common.download,
        tone: "ink",
        value: (point) => point.down,
        average: line.avgDown,
        averagePrefix: "↓ ",
      },
      {
        label: messages.common.upload,
        tone: "accent",
        fill: true,
        value: (point) => point.up,
        average: line.avgUp,
        averagePrefix: "↑ ",
      },
    ],
    hours,
    now: Date.parse(asOf),
    units: SPEED_UNIT_SIZES[unit],
    format: (value) => formatSpeed(value, unit),
  });
}

export const LINE_STATES = [
  "connected",
  "connecting",
  "offline",
  "missing",
  "unknown",
] as const;

function bucketStates(bucket: LineBucket) {
  const { samples, connected, connecting, offline, missing } = bucket;
  const unknown = samples - connected - connecting - offline - missing;
  return { connected, connecting, offline, missing, unknown };
}

/**
 * One horizontal unit per UTC bucket, one SVG path per state per row. The
 * column height is shared by the observed states, including brief outages.
 * An empty column leaves the hatched background visible.
 */
export function buildLineTimeline(
  { asOf, timeline }: LinesResponse,
  hours: DashboardHours,
) {
  const interval = getBucketMinutes(hours) * 60_000;
  const end = Date.parse(asOf);
  const start = Math.floor((end - hours * 3_600_000) / interval) * interval;
  const width = (end - start) / interval;

  const rows = timeline.map(({ tag, buckets }) => {
    const paths = {
      connected: "",
      connecting: "",
      offline: "",
      missing: "",
      unknown: "",
      relogins: "",
    };
    const samples = new Map<number, LineBucket>();
    for (const bucket of buckets) {
      const time = Date.parse(bucket.timestamp);
      if (!(time >= start && time < end)) continue;
      samples.set(time, bucket);
      const x = (time - start) / interval;
      if (bucket.relogins > 0) {
        // Keep the tick centered in the visible part of the final bucket.
        paths.relogins += `M${x + Math.min(1, width - x) / 2} -20V0`;
      }
      if (bucket.samples === 0) continue;
      const counts = bucketStates(bucket);
      let total = 0;
      let top = 0;
      for (const state of LINE_STATES) {
        if (!counts[state]) continue;
        total += counts[state];
        const bottom = Math.round((10_000 * total) / bucket.samples) / 100;
        paths[state] += `M${x} ${top}h1V${bottom}h-1Z`;
        top = bottom;
      }
    }
    return { tag, paths, samples };
  });
  rows.sort((a, b) => byName.compare(a.tag, b.tag));
  return { start, end, interval, width, rows };
}

/** Both inputs can land on the far edge, just past the last valid index. */
export function lineTimelinePosition(
  { start, interval, width, rows }: ReturnType<typeof buildLineTimeline>,
  column: number,
  row: number,
) {
  const x = Math.max(0, Math.min(Math.ceil(width) - 1, Math.floor(column)));
  const y = Math.max(0, Math.min(rows.length - 1, Math.floor(row)));
  return rows.length ? { tag: rows[y].tag, time: start + x * interval } : null;
}

export function describeLineBucket(
  bucket: LineBucket | undefined,
  locale: Locale = DEFAULT_LOCALE,
) {
  const { timeline } = getMessages(locale).lines;
  const events = timeline.reloginsCount(bucket?.relogins ?? 0);
  if (!bucket?.samples) return `${timeline.noDeviceSamples} · ${events}`;
  const { connected, connecting, offline, missing, unknown } =
    bucketStates(bucket);
  const valid = connected + connecting + offline;
  const online = valid ? formatPercent((connected / valid) * 100) : "—";
  return [
    timeline.bucketOnline(online),
    timeline.bucketConnected(connected),
    timeline.bucketConnecting(connecting),
    timeline.bucketDisconnected(offline),
    timeline.bucketMissing(missing),
    ...(unknown ? [timeline.bucketUnknown(unknown)] : []),
    events,
  ].join(" · ");
}

/** A cursor from a different chart specifies a time, but no individual line. */
export function timelineReadout(
  rows: ReturnType<typeof buildLineTimeline>["rows"],
  time: number,
  locale: Locale = DEFAULT_LOCALE,
) {
  const { timeline } = getMessages(locale).lines;
  let connected = 0;
  let valid = 0;
  let relogins = 0;
  let samples = 0;
  for (const row of rows) {
    const bucket = row.samples.get(time);
    if (!bucket) continue;
    samples += bucket.samples;
    connected += bucket.connected;
    valid += bucket.connected + bucket.connecting + bucket.offline;
    relogins += bucket.relogins;
  }
  const status = samples
    ? valid
      ? timeline.validOnline(connected, valid)
      : timeline.noKnownStates
    : timeline.noDeviceSamples;
  return `${status} · ${timeline.reloginsCount(relogins)}`;
}
