import { describe, expect, test } from "bun:test";
import {
  type EventFacets,
  eventsPipeline,
  eventsResponse,
  parseEventsQuery,
} from "@/lib/events-pipeline";
import { isoTimestamp, minuteBucket } from "@/lib/mongo-aggregation";
import { RELOGIN_EVENTS_LIMIT } from "@/lib/pipelines";
import { DASHBOARD_TIME_RANGES } from "@/lib/time-range";
import type { ReloginEvent } from "@/lib/types";

const now = Date.parse("2026-10-09T04:04:58.000Z");
const devices = ["192.0.2.11", "192.0.2.12"];
const event: ReloginEvent = {
  id: "test",
  timestamp: "2026-10-09T04:00:00.289Z",
  device_ip: devices[0],
  device_name: "Alpha",
  tag: "line10",
  trigger: "daily_schedule",
  success: true,
  macaddr: "",
  error: null,
};

function parse(params: Record<string, string> = {}) {
  const query = parseEventsQuery(
    new URLSearchParams({ device: "all", ...params }),
    now,
  );
  if (!query.ok) throw new Error(query.error);
  return query.value;
}

function facets(total: number, failed = 0): EventFacets {
  return {
    events: [event],
    summary: [
      {
        total,
        failed,
        automatic: 0,
        daily: total,
        manual: 0,
        latest: new Date(event.timestamp),
      },
    ],
    lines: [
      {
        tag: "line10",
        device_name: "Alpha",
        device_ip: devices[0],
        count: total,
      },
    ],
    markers: [{ timestamp: event.timestamp, count: total, failed }],
  };
}

describe("relogin filters and pages", () => {
  test("matches the fleet allow-list before exact device, tag, trigger and bucket filters", () => {
    const line = "线路 1 & 2 · 🛜";
    const time = Date.parse(event.timestamp);
    const query = parse({
      line,
      lineDevice: devices[1],
      bucket: String(time),
      filter: "manual",
      page: "102",
      limit: "10",
    });
    const [fleet, { $facet }] = eventsPipeline(query, devices);
    expect(fleet.$match).toEqual({
      device_ip: { $in: devices },
      timestamp: { $gte: query.startDate, $lt: new Date(now) },
    });
    const match = {
      $match: {
        tag: line,
        device_ip: devices[1],
        trigger: "manual",
        timestamp: {
          $gte: new Date("2026-10-09T04:00:00Z"),
          $lt: new Date("2026-10-09T04:05:00Z"),
        },
      },
    };
    // The row limit and skip must not apply to any counts or chart markers.
    for (const field of ["events", "summary", "lines", "markers"]) {
      expect($facet[field][0]).toEqual(match);
    }
    expect($facet.events.slice(1, 4)).toEqual([
      { $sort: { timestamp: -1, _id: -1 } },
      { $skip: 1010 },
      { $limit: 11 },
    ]);
    expect($facet.range).toEqual([{ $count: "total" }]);
    expect($facet.lines[2].$group._id).toEqual({
      device: "$device_ip",
      tag: "$tag",
    });
    expect($facet.lines[4]).toEqual({ $limit: RELOGIN_EVENTS_LIMIT + 1 });
    expect($facet.summary[1].$group.failed).toEqual(
      $facet.markers[1].$group.failed,
    );
    expect(eventsPipeline(query, [])[0].$match.device_ip).toEqual({ $in: [] });
  });

  test("the explicit combined tag filter remains available across the fleet", () => {
    const [, { $facet }] = eventsPipeline(parse({ line: "wan 1" }), devices);
    expect($facet.events[0]).toEqual({ $match: { tag: "wan 1" } });
    expect($facet.summary[0]).toEqual($facet.events[0]);
  });

  test.each(["auto_disconnect", "daily_schedule", "manual", "failed"])(
    "filters %s on the server before any page cap",
    (filter) => {
      const [, { $facet }] = eventsPipeline(parse({ filter }));
      expect($facet.events[0].$match).toEqual(
        filter === "failed" ? { success: { $ne: true } } : { trigger: filter },
      );
      expect($facet.summary[0]).toEqual($facet.events[0]);
      expect($facet.events[2]).toEqual({ $limit: RELOGIN_EVENTS_LIMIT + 1 });
    },
  );

  test.each(DASHBOARD_TIME_RANGES)(
    "uses the correct interval and clips the first bucket for $label",
    (range) => {
      const params = { device: devices[0], hours: String(range.hours) };
      const query = parse(params);
      const [device, { $facet }] = eventsPipeline(query);
      expect(device.$match.device_ip).toBe(devices[0]);
      expect($facet.markers[0].$group._id).toEqual(
        minuteBucket(range.intervalMinutes),
      );
      expect($facet.markers[1]).toEqual({ $sort: { _id: 1 } });
      expect($facet.markers[2].$project.timestamp).toEqual(
        isoTimestamp("$_id"),
      );
      const width = range.intervalMinutes * 60_000;
      const start = Math.floor(query.startDate.getTime() / width) * width;
      const [first, bucket] = eventsPipeline(
        parse({ ...params, bucket: String(start) }),
      );
      expect(first.$match.timestamp.$gte).toEqual(query.startDate);
      expect(bucket.$facet.events[0].$match.timestamp).toEqual({
        $gte: new Date(start),
        $lt: new Date(start + width),
      });
    },
  );

  test("pins the whole range during pagination and preserves a zero-match total", () => {
    const end = now - 88_888;
    const query = parse({ asOf: String(end), page: "2", filter: "failed" });
    const [scope] = eventsPipeline(query);
    expect(scope.$match.timestamp).toEqual({
      $gte: new Date(end - 24 * 3_600_000),
      $lt: new Date(end),
    });
    const result = eventsResponse(
      {
        events: [],
        summary: [],
        lines: [],
        markers: [],
        range: [{ total: 4150 }],
      },
      query,
    );
    expect(result.asOf).toBe(new Date(end).toISOString());
    expect(result.rangeTotal).toBe(4150);
    expect(result.summary.total).toBe(0);
    expect(result.truncated).toBeFalse();
  });

  test.each([
    "line=",
    "line=%20",
    "line=wan%001",
    "line=one&line=two",
    "line=" + "a".repeat(129),
    "hours=2&line=wan",
    "hours=1&hours=6",
    "device=192.0.2.1",
    "lineDevice=192.0.2.1",
    "line=wan&lineDevice=all",
    "line=wan&lineDevice=192.0.2.11:0",
    "line=wan&lineDevice=invalid",
    "line=wan&lineDevice=192.0.2.11&lineDevice=192.0.2.12",
    "filter=constructor",
    "filter=",
    "filter=manual&filter=failed",
    "page=0",
    "page=1.2",
    "page=-2",
    "page=1e3",
    "page=99999999999",
    "page=2&page=3",
    "limit=0",
    "limit=1001",
    "limit=-2",
    "limit=2&limit=3",
    "bucket=not-a-date",
    "bucket=0",
    "bucket=" + now,
    "bucket=" + (now - 25 * 3_600_000),
    "bucket=" + (now - 1000) + "&bucket=" + (now - 2000),
    "asOf=",
    "asOf=" + (now + 1),
    "asOf=" + (now - 31 * 24 * 3_600_000),
  ])("rejects malformed queries (%s)", (suffix) => {
    expect(
      parseEventsQuery(new URLSearchParams("device=all&" + suffix), now).ok,
    ).toBeFalse();
  });

  test("rejects a second device on a single-device view and preserves valid IP ports", () => {
    expect(
      parseEventsQuery(
        new URLSearchParams({
          device: devices[0],
          lineDevice: devices[1],
          line: "wan",
        }),
        now,
      ).ok,
    ).toBeFalse();
    expect(
      parse({ line: "wan", lineDevice: "192.0.2.11:8080" }).lineDevice,
    ).toBe("192.0.2.11:8080");
  });
});

describe("eventsResponse", () => {
  test("retains the legacy row limit, complete summary and all marker counts", () => {
    const total = RELOGIN_EVENTS_LIMIT + 8;
    const data = facets(total, 3);
    data.events = Array(RELOGIN_EVENTS_LIMIT + 1).fill(event);
    const result = eventsResponse(data);
    expect(result.events).toHaveLength(RELOGIN_EVENTS_LIMIT);
    expect(result.truncated).toBeTrue();
    expect(result.markers).toEqual(data.markers);
    expect(result.summary.total).toBe(total);
    expect(result.summary.failed).toBe(3);
    expect(result.summary.succeeded).toBe(total - 3);
    expect(result.summary.latest).toBe(event.timestamp);
    expect(result.rangeTotal).toBe(total);
  });

  test("uses matched totals for page boundaries, including failures beyond the old limit", () => {
    const data = facets(1010, 1010);
    data.events = Array(11).fill({ ...event, success: false });
    data.range = [{ total: 5000 }];
    const response = (page: string) =>
      eventsResponse(data, parse({ page, limit: "10", filter: "failed" }));
    expect(response("100").truncated).toBeTrue();
    const final = response("101");
    expect(final.events).toHaveLength(10);
    expect(final.truncated).toBeFalse();
    expect(final.rangeTotal).toBe(5000);
    expect(final.summary.total).toBe(1010);
    expect(final.summary.succeeded).toBe(0);
  });

  test("preserves both device identities and ranks the busiest device/tag pair", () => {
    const data = facets(9);
    data.lines = [
      { device_name: "Alpha", device_ip: devices[1], tag: "line10", count: 5 },
      { device_name: "Alpha", device_ip: devices[0], tag: "line2", count: 3 },
      { device_name: "Alpha", device_ip: devices[0], tag: "line10", count: 1 },
    ];
    const result = eventsResponse(data);
    expect(result.summary.lines).toEqual(["line2", "line10"]);
    expect(
      result.summary.lineOptions.map((line) => [line.device_ip, line.tag]),
    ).toEqual([
      [devices[0], "line2"],
      [devices[0], "line10"],
      [devices[1], "line10"],
    ]);
    expect(result.summary.busiest).toEqual({
      device: "Alpha",
      device_ip: devices[1],
      tag: "line10",
      count: 5,
    });
  });

  test("caps the option list separately from the matching events", () => {
    const data = facets(2000);
    data.lines = Array.from({ length: RELOGIN_EVENTS_LIMIT + 1 }, (_, i) => ({
      ...data.lines[0],
      tag: String(i),
    }));
    const result = eventsResponse(data);
    expect(result.summary.lineOptions).toHaveLength(RELOGIN_EVENTS_LIMIT);
    expect(result.summary.linesTruncated).toBeTrue();
  });

  test("keeps untagged events at the exact cap without inventing a line", () => {
    const data = facets(RELOGIN_EVENTS_LIMIT);
    data.lines = [];
    const result = eventsResponse(data);
    expect(result.truncated).toBeFalse();
    expect(result.summary.lines).toEqual([]);
    expect(result.summary.busiest).toBeNull();
  });

  test("returns the complete empty shape without any event history", () => {
    expect(
      eventsResponse({ events: [], summary: [], lines: [], markers: [] }),
    ).toEqual(eventsResponse());
    expect(eventsResponse()).toEqual({
      events: [],
      rangeTotal: 0,
      truncated: false,
      markers: [],
      summary: {
        total: 0,
        succeeded: 0,
        failed: 0,
        automatic: 0,
        daily: 0,
        manual: 0,
        latest: null,
        busiest: null,
        lines: [],
        lineOptions: [],
      },
    });
  });
});
