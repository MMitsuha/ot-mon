import { describe, expect, test } from "bun:test";
import {
  lineHistoryPipeline,
  lineReloginsPipeline,
  lineSamplesPipeline,
  parseLinesQuery,
} from "@/lib/line-pipeline";
import {
  type LineRelogins,
  type LineSamples,
  linesResponse,
} from "@/lib/line-pipeline-results";
import { minuteBucket } from "@/lib/mongo-aggregation";
import { trafficDurationStages } from "@/lib/pipelines";
import { DASHBOARD_TIME_RANGES } from "@/lib/time-range";

const DEVICE = "192.0.2.1:8080";
const AS_OF = "2026-07-14T12:00:00.123Z";
const NOW = Date.parse(AS_OF);

function query(hours: number) {
  const result = parseLinesQuery(
    new URLSearchParams({ device: DEVICE, hours: String(hours) }),
    NOW,
  );
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("lines query", () => {
  test.each([
    "",
    "device=all",
    "device=invalid",
    "device=192.0.2.1&device=192.0.2.2",
    "device=192.0.2.1&hours=3",
    "device=192.0.2.1&hours=1&hours=6",
    "device=192.0.2.1&line=",
    "device=192.0.2.1&line=%20",
    "device=192.0.2.1&line=wan%00",
    "device=192.0.2.1&line=wan1&line=wan2",
    "device=192.0.2.1&line=" + "a".repeat(129),
  ])("rejects %s", (search) => {
    expect(parseLinesQuery(new URLSearchParams(search)).ok).toBeFalse();
  });

  test("preserves firmware tags and defaults to 24h", () => {
    const line = "线路 A.1";
    expect(
      parseLinesQuery(new URLSearchParams({ device: DEVICE, line }), NOW),
    ).toEqual({ ok: true, value: { ...query(24), line } });
  });
});

describe("line aggregations", () => {
  test.each(DASHBOARD_TIME_RANGES)(
    "share the $label window and bucket",
    (range) => {
      const window = query(range.hours);
      const summaries = lineSamplesPipeline(window);
      const events = lineReloginsPipeline(window);
      const history = lineHistoryPipeline(window, "wan1");
      const bucket = minuteBucket(range.intervalMinutes);
      for (const pipeline of [summaries, events, history]) {
        expect(pipeline[0]).toEqual({
          $match: {
            device_ip: DEVICE,
            timestamp: {
              $gte: new Date(NOW - range.hours * 3_600_000),
              $lt: new Date(NOW),
            },
          },
        });
        expect(
          pipeline.some((stage) => stage.$facet || stage.$limit),
        ).toBeFalse();
        const id = pipeline.find((stage) => stage.$group)?.$group._id;
        expect(id.bucket ?? id).toEqual(bucket);
      }
    },
  );

  test("times polls before expansion and counts short outages before rollup", () => {
    const window = query(720);
    const stages = lineSamplesPipeline(window);
    const duration = trafficDurationStages(window);
    expect(stages.slice(1, duration.length + 1)).toEqual(duration);
    expect(stages.findIndex((stage) => stage.$unwind)).toBeGreaterThan(
      duration.length,
    );
    const [bucket, summary] = stages.filter((stage) => stage.$group);
    expect(bucket.$group.offline).toEqual({
      $sum: {
        $cond: [
          { $in: ["$reading.v.status", ["disconnected", "offline"]] },
          1,
          0,
        ],
      },
    });
    expect(bucket.$group.upBytes).toEqual({
      $sum: { $multiply: ["$reading.v.up", "$deltaSec"] },
    });
    expect(summary.$group._id).toBe("$_id.tag");
    expect(summary.$group.buckets.$push.offline).toBe("$offline");
  });

  test("falls back to lineid and treats a requested tag as a literal", () => {
    const window = query(1);
    const history = lineHistoryPipeline(window, "$tag");
    const events = lineReloginsPipeline(window);
    const filter = history[1].$project.line.$arrayElemAt[0].$filter;
    expect(filter.cond.$eq[1]).toEqual({ $literal: "$tag" });
    expect(JSON.stringify(filter.cond)).toContain(
      '"$toString":"$$dial.lineid"',
    );
    expect(JSON.stringify(events[1])).toContain('"$toString":"$lineid"');
    expect(Object.keys(history.at(-1)?.$project)).toEqual([
      "_id",
      "timestamp",
      "down",
      "up",
    ]);
    expect(
      history.some((stage) => stage.$setWindowFields || stage.$unwind),
    ).toBeFalse();
  });
});

const FIRST = "2026-07-14T08:00:00.000Z";
const GAP = "2026-07-14T09:00:00.000Z";
const LAST = "2026-07-14T11:00:00.000Z";
const ATTEMPT = new Date("2026-07-14T09:21:14.183Z");

function sample(
  tag: string | null,
  overrides: Partial<LineSamples> = {},
): LineSamples {
  return {
    _id: tag,
    latest: {
      id: "latest",
      timestamp: new Date(NOW - 5000),
      value: tag ? { status: "connected", down: 100, up: 20 } : null,
    },
    downBytes: 0,
    upBytes: 0,
    sumDown: 0,
    sumUp: 0,
    countDown: 0,
    countUp: 0,
    peakDown: null,
    peakUp: null,
    buckets: [
      { timestamp: LAST, seen: 1, connected: 0, connecting: 0, offline: 0 },
    ],
    ...overrides,
  };
}

const events: LineRelogins = {
  _id: "wan1",
  relogins: 1010,
  lastRelogin: ATTEMPT,
  buckets: [
    { timestamp: GAP, relogins: 6 },
    { timestamp: FIRST, relogins: 1004 },
  ],
};

describe("lines response", () => {
  test("a device that stopped reporting has history but no current rates", () => {
    const later = new Date(NOW + 5 * 60_000).toISOString();
    const result = linesResponse(later, [sample(null), sample("wan1")], []);
    expect(result.lines[0]).toMatchObject({
      status: "stale",
      down: null,
      up: null,
      coverage: 100,
    });
  });
  test("keeps empty ranges empty", () => {
    const empty = { asOf: AS_OF, lines: [], timeline: [] };
    expect(linesResponse(AS_OF, [], [])).toEqual(empty);
    expect(linesResponse(AS_OF, [sample(null)], [])).toEqual(empty);
  });

  test("distinguishes a missing line from no polls and counts a brief disconnect", () => {
    const device = sample(null, {
      buckets: [
        { timestamp: FIRST, seen: 59, connected: 0, connecting: 0, offline: 0 },
        { timestamp: LAST, seen: 1, connected: 0, connecting: 0, offline: 0 },
      ],
    });
    const wan1 = sample("wan1", {
      latest: {
        id: "earlier",
        timestamp: new Date(FIRST),
        value: { status: "connected", down: 120, up: 80 },
      },
      // One unrecognized status was seen, but contributes no online vote.
      buckets: [
        {
          timestamp: FIRST,
          seen: 57,
          connected: 54,
          connecting: 1,
          offline: 1,
        },
      ],
      downBytes: 800.25,
      upBytes: 300,
      sumDown: 6000,
      countDown: 50,
      sumUp: 2280,
      countUp: 57,
      peakDown: 250,
      peakUp: 80,
    });
    const wan2 = sample("wan2", { upBytes: 900, countUp: 1, sumUp: 20 });
    const response = linesResponse(AS_OF, [wan2, device, wan1], [events]);
    expect(response.lines[0]).toEqual({
      tag: "wan1",
      status: null,
      down: null,
      up: null,
      lastSeen: FIRST,
      onlineRate: (54 / 56) * 100,
      coverage: 95,
      share: 25,
      relogins: 1010,
      lastRelogin: ATTEMPT.toISOString(),
      downBytes: 800,
      upBytes: 300,
      avgDown: 120,
      avgUp: 40,
      peakDown: 250,
      peakUp: 80,
    });
    const empty = {
      samples: 0,
      connected: 0,
      connecting: 0,
      offline: 0,
      missing: 0,
      relogins: 0,
    };
    expect(response.timeline[0]).toEqual({
      tag: "wan1",
      buckets: [
        {
          timestamp: FIRST,
          samples: 59,
          connected: 54,
          connecting: 1,
          offline: 1,
          missing: 2,
          relogins: 1004,
        },
        { ...empty, timestamp: GAP, relogins: 6 },
        { ...empty, timestamp: LAST, samples: 1, missing: 1 },
      ],
    });
    expect(response.lines[1]).toMatchObject({
      tag: "wan2",
      status: "connected",
      down: 100,
      up: 20,
      share: 75,
      relogins: 0,
    });
    expect(response.timeline[1].buckets.map((b) => b.timestamp)).toEqual([
      FIRST,
      LAST,
    ]);
  });

  test("preserves zero speeds and distinguishes invalid status from absence", () => {
    const line = sample("wan1", {
      latest: {
        id: "latest",
        timestamp: new Date(LAST),
        value: { status: "unknown", down: 0, up: null },
      },
    });
    const response = linesResponse(AS_OF, [sample(null), line], []);
    expect(response.lines[0]).toMatchObject({
      status: "unknown",
      down: 0,
      up: null,
      coverage: 100,
      onlineRate: null,
      share: null,
      lastRelogin: null,
    });
    expect(response.timeline[0].buckets[0].missing).toBe(0);
  });

  test("keeps measured zero and absent direction stats separate", () => {
    const idle = sample("wan1", { countDown: 1, peakDown: 0 });
    const [line] = linesResponse(AS_OF, [sample(null), idle], []).lines;
    expect(line).toMatchObject({
      avgDown: 0,
      peakDown: 0,
      downBytes: 0,
      avgUp: null,
      peakUp: null,
      upBytes: null,
    });
  });

  test("distinguishes a measured zero share from an unknown upload", () => {
    const idle = sample("wan1", { countUp: 1 });
    const busy = sample("wan2", { countUp: 1, upBytes: 400 });
    const unknown = sample("wan3");
    const rows = [sample(null), idle, busy, unknown];
    expect(
      linesResponse(AS_OF, rows, []).lines.map((row) => row.share),
    ).toEqual([0, 100, null]);
    expect(
      linesResponse(AS_OF, [sample(null), idle], []).lines[0].share,
    ).toBeNull();
  });

  test("includes relogins even when no device poll survived", () => {
    const response = linesResponse(AS_OF, [], [events]);
    expect(response.lines[0]).toMatchObject({
      tag: "wan1",
      status: null,
      down: null,
      up: null,
      coverage: 0,
      onlineRate: null,
      share: null,
      relogins: 1010,
      lastRelogin: ATTEMPT.toISOString(),
      lastSeen: null,
    });
    expect(
      response.timeline[0].buckets.map((b) => [b.samples, b.relogins]),
    ).toEqual([
      [0, 1004],
      [0, 6],
    ]);
  });
});
