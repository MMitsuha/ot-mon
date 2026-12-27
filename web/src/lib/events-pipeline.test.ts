import { describe, expect, test } from "bun:test";
import {
  eventsPipeline,
  eventsResponse,
  parseEventsQuery,
} from "@/lib/events-pipeline";
import { isoTimestamp, minuteBucket } from "@/lib/mongo-aggregation";
import { RELOGIN_EVENTS_LIMIT } from "@/lib/pipelines";
import { DASHBOARD_TIME_RANGES } from "@/lib/time-range";
import type { ReloginEvent } from "@/lib/types";

const event: ReloginEvent = {
  id: "test",
  timestamp: "2026-10-09T04:00:00.000Z",
  device_name: "Alpha",
  tag: "line10",
  trigger: "daily_schedule",
  success: true,
  macaddr: "",
  error: null,
};

describe("relogin history", () => {
  test("restricts the whole fleet query to listed devices and one exact tag", () => {
    const line = "线路 1 & 2";
    const query = parseEventsQuery(
      new URLSearchParams({ device: "all", line }),
    );
    if (!query.ok) throw new Error(query.error);
    const devices = ["10.0.0.1", "10.0.0.2"];
    const [fleet, tag, { $facet }] = eventsPipeline(query.value, devices);
    expect(fleet.$match).toEqual({
      device_ip: { $in: devices },
      timestamp: {
        $gte: query.value.startDate,
        $lt: new Date(query.value.startDate.getTime() + 24 * 3_600_000),
      },
    });
    expect(tag.$match).toEqual({ tag: line });
    expect($facet.events[1]).toEqual({ $limit: RELOGIN_EVENTS_LIMIT + 1 });
    expect($facet.lines[0].$group._id).toEqual({
      device: "$device_ip",
      tag: "$tag",
    });
    const ranking = $facet.lines[2].$group;
    expect(ranking.tags).toEqual({ $addToSet: "$_id.tag" });
    expect(ranking.busiest.$top.sortBy.count).toBe(-1);
    expect($facet.summary[0].$group.failed).toEqual(
      $facet.markers[0].$group.failed,
    );
    expect(eventsPipeline(query.value, [])[0].$match.device_ip).toEqual({
      $in: [],
    });
  });

  test.each(DASHBOARD_TIME_RANGES)(
    "uses the chart bucket for $label",
    (range) => {
      const query = parseEventsQuery(
        new URLSearchParams({ device: "10.0.0.1", hours: String(range.hours) }),
      );
      if (!query.ok) throw new Error(query.error);
      const [device, { $facet }] = eventsPipeline(query.value);
      expect(device.$match.device_ip).toBe("10.0.0.1");
      expect($facet.markers[0].$group._id).toEqual(
        minuteBucket(range.intervalMinutes),
      );
      expect($facet.markers[1]).toEqual({ $sort: { _id: 1 } });
      expect($facet.markers[2].$project.timestamp).toEqual(
        isoTimestamp("$_id"),
      );
    },
  );

  test.each([
    "device=all&line=",
    "device=all&line=%20",
    "device=all&line=wan%001",
    "device=all&line=one&line=two",
    "device=all&line=" + "a".repeat(129),
    "device=all&hours=2&line=wan",
    "device=invalid&line=wan",
  ])("rejects malformed queries (%s)", (query) => {
    expect(parseEventsQuery(new URLSearchParams(query)).ok).toBeFalse();
  });
});

describe("eventsResponse", () => {
  test("keeps totals, markers and tags from outside the row limit", () => {
    const total = RELOGIN_EVENTS_LIMIT + 8;
    const markers = [{ timestamp: event.timestamp, count: total, failed: 3 }];
    const result = eventsResponse({
      events: Array(RELOGIN_EVENTS_LIMIT + 1).fill(event),
      summary: [
        {
          total,
          failed: 3,
          automatic: 2,
          daily: total - 5,
          manual: 3,
          latest: new Date(event.timestamp),
        },
      ],
      lines: [
        {
          tags: ["line10", "line2"],
          busiest: { device: "Alpha", tag: "line10", count: total - 7 },
        },
      ],
      markers,
    });
    expect(result.events).toHaveLength(RELOGIN_EVENTS_LIMIT);
    expect(result.truncated).toBeTrue();
    expect(result.markers).toEqual(markers);
    expect(result.summary).toEqual({
      total,
      failed: 3,
      succeeded: total - 3,
      automatic: 2,
      daily: total - 5,
      manual: 3,
      latest: event.timestamp,
      busiest: { device: "Alpha", tag: "line10", count: total - 7 },
      lines: ["line2", "line10"],
    });
  });

  test("counts untagged events at the exact cap without inventing a line", () => {
    const total = RELOGIN_EVENTS_LIMIT;
    const result = eventsResponse({
      events: Array(total).fill({ ...event, tag: "" }),
      summary: [
        {
          total,
          failed: 0,
          automatic: 0,
          daily: total,
          manual: 0,
          latest: new Date(event.timestamp),
        },
      ],
      lines: [],
      markers: [{ timestamp: event.timestamp, count: total, failed: 0 }],
    });
    expect(result.truncated).toBeFalse();
    expect(result.summary.succeeded).toBe(total);
    expect(result.summary.lines).toEqual([]);
    expect(result.summary.busiest).toBeNull();
  });

  test("returns the complete empty shape with no events or device history", () => {
    const empty = eventsResponse({
      events: [],
      summary: [],
      lines: [],
      markers: [],
    });
    expect(empty).toEqual(eventsResponse());
    expect(empty).toEqual({
      events: [],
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
      },
    });
  });
});
