import { describe, expect, test } from "bun:test";
import type { HistoryQuery } from "@/lib/api";
import {
  disksDetailsPipeline,
  hardwareDetailsPipeline,
  speedDetailsPipeline,
} from "@/lib/pipelines";
import { speedHistory } from "@/lib/range-statistics";

const start = new Date("2026-12-01T00:00:00Z");
const query: HistoryQuery = {
  deviceIp: "192.0.2.1",
  startDate: start,
  hours: 1,
  intervalMinutes: 1,
};
const end = "2026-12-01T01:00:00.000Z";
const rates = {
  down: { average: 8, peak: 10, p95: 9 },
  up: { average: 18, peak: 20, p95: 19 },
};
const device = {
  _id: query.deviceIp,
  last: new Date("2026-12-01T00:59:00Z"),
  seconds: 3600,
  downBytes: 30_000,
  upBytes: 60_000,
  connected: 100,
  total: 100,
  current: { down: 7, up: 12, connected: 2, total: 2 },
};

describe("speed summary", () => {
  test("keeps samples of a stale member in history but out of current totals", () => {
    const stale = {
      ...device,
      _id: "192.0.2.2",
      last: new Date("2026-12-01T00:54:59Z"),
      seconds: 1800,
      connected: 0,
      total: 50,
    };
    const result = speedHistory(
      { ...query, deviceIp: "all" },
      {
        points: [],
        members: [stale, device],
        stats: [rates],
      },
    );
    expect(result.asOf).toBe(end);
    expect(result.summary?.onlineRate).toBeCloseTo((100 * 100) / 150);
    expect(result.summary?.coverage).toBe(75);
    expect(result.summary?.reporting).toEqual([device._id]);
    expect(result.summary?.latest).toEqual({
      timestamp: device.last.toISOString(),
      totalDownSpeed: 7,
      totalUpSpeed: 12,
      connectedLine: 2,
      totalLine: 2,
    });
    expect(result.summary?.up).toEqual({ ...rates.up, bytes: 120_000 });
  });

  test("separates current device faults from history-only readings", () => {
    const fleet = { ...query, deviceIp: "all" };
    const samples = {
      points: [],
      stats: [rates],
      members: [
        { ...device, current: { ...device.current, connected: 1 } },
        { ...device, _id: "removed" },
      ],
    };
    const live = speedHistory(fleet, samples, new Set([device._id])).summary;
    expect(live?.latest?.totalLine).toBe(2);
    expect(live?.reporting).toEqual([device._id]);
    expect(live?.interruptions).toEqual([{ device: device._id, count: 1 }]);
    expect(speedHistory(fleet, samples, new Set()).summary?.latest).toBeNull();
  });

  test("does not manufacture online readings when everything is stale or absent", () => {
    expect(speedHistory(query, { points: [], members: [], stats: [] })).toEqual(
      {
        asOf: end,
        points: [],
        summary: null,
      },
    );
    const result = speedHistory(query, {
      points: [],
      members: [{ ...device, last: start, total: 0 }],
      stats: [rates],
    });
    expect(result.summary?.onlineRate).toBeNull();
    expect(result.summary?.reporting).toEqual([]);
    expect(result.summary?.latest).toBeNull();
    expect(result.summary?.lastSample).toBe(start.toISOString());
  });
});

describe("statistics pipelines", () => {
  test.each([
    speedDetailsPipeline,
    hardwareDetailsPipeline,
    disksDetailsPipeline,
  ])("computes distributions before chart bucketing", (build) => {
    const pipeline = build({ ...query, hours: 720, intervalMinutes: 60 });
    expect(pipeline[0].$match.device_ip).toBe(query.deviceIp);
    const { points, stats } = pipeline.at(-1)!.$facet;
    expect(JSON.stringify(points)).toContain('"binSize":60');
    expect(JSON.stringify(stats)).not.toContain("$dateTrunc");
    expect(JSON.stringify(stats)).toContain('"p":[0.95]');
  });

  test("combines simultaneous fleet updates before measuring percentiles", () => {
    const pipeline = speedDetailsPipeline({ ...query, deviceIp: "all" });
    const { stats } = pipeline.at(-1)!.$facet;
    const stages = JSON.stringify(stats);
    expect(stages).toContain('"partitionBy":"$device_ip"');
    expect(stages).toContain('"documents":["unbounded","current"]');
    expect(stages.indexOf("$setWindowFields")).toBeLessThan(
      stages.indexOf("$percentile"),
    );
  });
});
