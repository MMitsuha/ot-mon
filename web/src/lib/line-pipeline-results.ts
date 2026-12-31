import { FLEET_LOOKBACK_MS } from "@/lib/mongo-aggregation";
import type { LineBucket, LinesResponse, LineSummary } from "@/lib/types";

/** The null tag counts the device polls, including empty snapshots. */
export interface LineSamples {
  _id: string | null;
  latest: {
    id: string;
    timestamp: Date;
    value: Pick<LineSummary, "status" | "down" | "up"> | null;
  };
  downBytes: number;
  upBytes: number;
  sumDown: number;
  sumUp: number;
  countDown: number;
  countUp: number;
  peakDown: number | null;
  peakUp: number | null;
  buckets: (Pick<
    LineBucket,
    "timestamp" | "connected" | "connecting" | "offline"
  > & {
    seen: number;
  })[];
}

export interface LineRelogins {
  _id: string;
  relogins: number;
  lastRelogin: Date;
  buckets: Pick<LineBucket, "timestamp" | "relogins">[];
}

function percent(part: number, total: number) {
  return total > 0 ? (part / total) * 100 : null;
}

/**
 * A missing line, an unrecognized status and a gap in polling are distinct.
 * Keep every status count so even one failed poll survives a large bucket.
 */
function lineTimeline(
  device: Map<string, number>,
  line?: LineSamples,
  events?: LineRelogins,
): LineBucket[] {
  const counts = new Map(line?.buckets.map((b) => [b.timestamp, b]));
  const attempts = new Map(
    events?.buckets.map((b) => [b.timestamp, b.relogins]),
  );
  const timestamps = new Set([...device.keys(), ...attempts.keys()]);

  return [...timestamps].sort().map((timestamp) => {
    const samples = device.get(timestamp) ?? 0;
    const bucket = counts.get(timestamp);
    return {
      timestamp,
      samples,
      connected: bucket?.connected ?? 0,
      connecting: bucket?.connecting ?? 0,
      offline: bucket?.offline ?? 0,
      missing: samples - (bucket?.seen ?? 0),
      relogins: attempts.get(timestamp) ?? 0,
    };
  });
}

export function linesResponse(
  asOf: string,
  samples: LineSamples[],
  relogins: LineRelogins[],
): LinesResponse {
  const byTag = new Map<string, LineSamples>();
  let device: LineSamples | undefined;
  let totalUp = 0;
  for (const row of samples) {
    if (row._id === null) {
      device = row;
    } else {
      byTag.set(row._id, row);
      totalUp += row.upBytes;
    }
  }
  const eventsByTag = new Map(relogins.map((row) => [row._id, row]));
  const polls = new Map(device?.buckets.map((b) => [b.timestamp, b.seen]));
  const total = device?.buckets.reduce((sum, b) => sum + b.seen, 0) ?? 0;
  const tags = new Set([...byTag.keys(), ...eventsByTag.keys()]);
  const result: LinesResponse = { asOf, lines: [], timeline: [] };
  const stale =
    device &&
    Date.parse(asOf) - device.latest.timestamp.getTime() >= FLEET_LOOKBACK_MS;

  for (const tag of [...tags].sort()) {
    const line = byTag.get(tag);
    const events = eventsByTag.get(tag);
    const current =
      line && line.latest.id === device?.latest.id ? line.latest.value : null;
    let seen = 0;
    let online = 0;
    let valid = 0;
    for (const bucket of line?.buckets ?? []) {
      seen += bucket.seen;
      online += bucket.connected;
      valid += bucket.connected + bucket.connecting + bucket.offline;
    }

    result.timeline.push({ tag, buckets: lineTimeline(polls, line, events) });
    result.lines.push({
      tag,
      status: current && stale ? "stale" : (current?.status ?? null),
      lastSeen: line?.latest.timestamp.toISOString() ?? null,
      down: stale ? null : (current?.down ?? null),
      up: stale ? null : (current?.up ?? null),
      share: line?.countUp ? percent(line.upBytes, totalUp) : null,
      onlineRate: percent(online, valid),
      coverage: percent(seen, total) ?? 0,
      relogins: events?.relogins ?? 0,
      lastRelogin: events?.lastRelogin.toISOString() ?? null,
      downBytes: line?.countDown ? Math.round(line.downBytes) : null,
      upBytes: line?.countUp ? Math.round(line.upBytes) : null,
      avgDown: line?.countDown
        ? Math.round(line.sumDown / line.countDown)
        : null,
      avgUp: line?.countUp ? Math.round(line.sumUp / line.countUp) : null,
      peakDown: line?.countDown ? line.peakDown : null,
      peakUp: line?.countUp ? line.peakUp : null,
    });
  }
  return result;
}
