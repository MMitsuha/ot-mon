import { describe, expect, test } from "bun:test";
import {
  buildLineChart,
  buildLineTimeline,
  describeLineBucket,
  lineStatus,
  lineTimelinePosition,
  sortLines,
  timelineReadout,
} from "@/lib/line-view";
import { DASHBOARD_TIME_RANGES } from "@/lib/time-range";
import type { LineBucket, LinesResponse, LineSummary } from "@/lib/types";

const MINUTE = 60_000;
const asOf = "2026-10-09T14:00:00.000Z";
const end = Date.parse(asOf);
const ago = (minutes: number) => new Date(end - minutes * MINUTE).toISOString();
const line: LineSummary = {
  tag: "line2",
  status: "connected",
  lastSeen: ago(1),
  down: 0,
  up: 0,
  share: 0,
  onlineRate: 100,
  coverage: 100,
  relogins: 0,
  lastRelogin: null,
  downBytes: 0,
  upBytes: 0,
  avgDown: 0,
  avgUp: 0,
  peakDown: 0,
  peakUp: 0,
};

describe("line statistics", () => {
  test("sorts tags naturally without changing the response and keeps missing values last", () => {
    const lines = [
      { ...line, tag: "line10", share: 50 },
      { ...line, tag: "line1", share: null },
      line,
    ];
    const tags = (rows: LineSummary[]) => rows.map((row) => row.tag);
    expect(
      tags(sortLines(lines, { key: "tag", direction: "ascending" })),
    ).toEqual(["line1", "line2", "line10"]);
    expect(
      tags(sortLines(lines, { key: "share", direction: "ascending" })),
    ).toEqual(["line2", "line10", "line1"]);
    expect(
      tags(sortLines(lines, { key: "share", direction: "descending" })),
    ).toEqual(["line10", "line2", "line1"]);
    expect(tags(lines)).toEqual(["line10", "line1", "line2"]);
  });

  test("limits status text to known labels and separates unknown from missing", () => {
    expect(lineStatus("offline")).toBe("Disconnected");
    expect(lineStatus("unrecognized value")).toBe("Unknown");
    expect(lineStatus(null)).toBe("Missing");
  });

  test("keeps null speed gaps, true zeros, units and the raw range averages", () => {
    const points = [
      { timestamp: ago(3), down: 0, up: 125_000 },
      { timestamp: ago(2), down: null, up: null },
      { timestamp: ago(1), down: 125_000, up: 0 },
    ];
    const averages = { avgDown: 80_000, avgUp: 45_000 };
    const model = buildLineChart({ asOf, points }, averages, 1, "bits");
    expect(model.samples.map((p) => p.values)).toEqual([
      [0, 125_000],
      [125_000, 0],
    ]);
    expect(model.gaps).toContainEqual(
      expect.objectContaining({
        start: Date.parse(ago(2)),
        end: Date.parse(ago(1)),
      }),
    );
    expect(model.series[0].line.match(/M/g)).toHaveLength(2);
    expect(model.series.map((s) => s.average)).toEqual([80_000, 45_000]);
    expect(model.format(125_000)).toBe("1.0 Mbps");
    expect(
      buildLineChart({ asOf, points }, averages, 1, "bytes").format(1024),
    ).toBe("1.0 KB/s");
    expect(
      buildLineChart({ asOf, points: [points[1]] }, line, 1, "bits").empty,
    ).toBe(true);
    expect(buildLineChart({ asOf, points: [] }, line, 1, "bits").empty).toBe(
      true,
    );
  });
});

const bucket: LineBucket = {
  timestamp: ago(60),
  samples: 10,
  connected: 6,
  connecting: 1,
  offline: 1,
  missing: 1,
  relogins: 2,
};

function response(buckets: LineBucket[]): LinesResponse {
  return { asOf, lines: [line], timeline: [{ tag: line.tag, buckets }] };
}

describe("line timeline", () => {
  test("linked readings count only known states at the selected timestamp", () => {
    const { rows } = buildLineTimeline(response([bucket]), 1);
    expect(timelineReadout(rows, Date.parse(bucket.timestamp))).toBe(
      "6/8 valid line readings online · 2 relogins",
    );
    expect(timelineReadout(rows, end - MINUTE)).toBe(
      "No device samples · 0 relogins",
    );
  });

  test("allocates height to every state and counts only valid statuses for the online rate", () => {
    const { paths } = buildLineTimeline(response([bucket]), 1).rows[0];
    expect(paths.connected).toContain("M0 0h1V60");
    expect(paths.connecting).toContain("M0 60h1V70");
    expect(paths.offline).toContain("M0 70h1V80");
    expect(paths.missing).toContain("M0 80h1V90");
    expect(paths.unknown).toContain("M0 90h1V100");
    expect(paths.relogins).not.toBe("");
    expect(describeLineBucket(bucket)).toBe(
      "75.0% online · 6 connected · 1 connecting · 1 disconnected · 1 missing · 1 unknown · 2 relogins",
    );
  });

  test("separates no polling, missing lines and relogins during gaps", () => {
    const event = {
      ...bucket,
      samples: 0,
      connected: 0,
      connecting: 0,
      offline: 0,
      missing: 0,
      relogins: 1,
    };
    const missing = {
      ...event,
      timestamp: ago(58),
      samples: 3,
      missing: 3,
      relogins: 0,
    };
    const { paths, samples } = buildLineTimeline(response([event, missing]), 1)
      .rows[0];
    expect(paths.relogins).toContain("M0.5");
    expect(paths.missing).toBe("M2 0h1V100h-1Z");
    expect(describeLineBucket(samples.get(end - 60 * MINUTE))).toBe(
      "No device samples · 1 relogin",
    );
    expect(describeLineBucket(samples.get(end - 59 * MINUTE))).toBe(
      "No device samples · 0 relogins",
    );
    expect(describeLineBucket(missing)).toContain("— online");
    expect(describeLineBucket(missing)).toContain("3 missing");
  });

  test("has no focus when there are no lines", () => {
    const model = buildLineTimeline({ asOf, lines: [], timeline: [] }, 1);
    expect(lineTimelinePosition(model, 0, 0)).toBeNull();
  });

  for (const { label, hours, intervalMinutes } of DASHBOARD_TIME_RANGES) {
    test(`clamps both cursor edges and keeps partial UTC buckets for ${label}`, () => {
      const data = response([{ ...bucket, timestamp: asOf }]);
      const aligned = buildLineTimeline(data, hours);
      const start = end - hours * 60 * MINUTE;
      expect(lineTimelinePosition(aligned, -1, -1)?.time).toBe(start);
      expect(lineTimelinePosition(aligned, aligned.width, 1)?.time).toBe(
        end - intervalMinutes * MINUTE,
      );
      expect(aligned.rows[0].samples.size).toBe(0);
      const partial = buildLineTimeline(
        { ...data, asOf: ago(-intervalMinutes / 2) },
        hours,
      );
      expect(lineTimelinePosition(partial, 0, 0)?.time).toBe(start);
      expect(lineTimelinePosition(partial, partial.width, 0)?.time).toBe(end);
      expect(partial.rows[0].paths.relogins).toContain(
        `M${aligned.width + 0.25}`,
      );
    });
  }
});
