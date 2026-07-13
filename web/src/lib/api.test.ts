import { describe, expect, test } from "bun:test";
import {
  buildApiUrl,
  getInterval,
  parseHistoryQuery,
  parseYesterdayQuery,
} from "@/lib/api";

describe("dashboard API query parsing", () => {
  test("parses a valid history query", () => {
    const now = Date.parse("2026-07-14T12:00:00.000Z");
    const result = parseHistoryQuery(
      new URLSearchParams({ device: "router.lan:8080", hours: "6" }),
      now,
    );

    expect(result).toEqual({
      ok: true,
      value: {
        deviceIp: "router.lan:8080",
        hours: 6,
        intervalMinutes: 2,
        startDate: new Date("2026-07-14T06:00:00.000Z"),
      },
    });
  });

  test("defaults a valid device to the 24 hour range", () => {
    const result = parseHistoryQuery(
      new URLSearchParams({ device: "10.0.0.1" }),
      0,
    );
    expect(result.ok && result.value.hours).toBe(24);
  });

  test("parses the 30 day history range", () => {
    const now = Date.parse("2026-07-14T12:00:00.000Z");
    const result = parseHistoryQuery(
      new URLSearchParams({ device: "10.0.0.1", hours: "720" }),
      now,
    );

    expect(result).toEqual({
      ok: true,
      value: {
        deviceIp: "10.0.0.1",
        hours: 720,
        intervalMinutes: 60,
        startDate: new Date("2026-06-14T12:00:00.000Z"),
      },
    });
  });

  test.each([
    [{ hours: "24" }, "device is required"],
    [{ device: "http://10.0.0.1", hours: "24" }, "invalid device"],
    [{ device: "10.0.0.1", hours: "12" }, "hours must be one of"],
    [{ device: "10.0.0.1", hours: "24x" }, "hours must be one of"],
  ])("rejects an invalid history query", (query, message) => {
    const result = parseHistoryQuery(new URLSearchParams(query));
    expect(result.ok).toBeFalse();
    if (!result.ok) expect(result.error).toContain(message);
  });

  test("parses an ascending yesterday range", () => {
    const result = parseYesterdayQuery(
      new URLSearchParams({
        device: "10.0.0.1",
        start: "2026-07-13T00:00:00.000Z",
        end: "2026-07-14T00:00:00.000Z",
      }),
    );
    expect(result.ok).toBeTrue();
  });

  test.each([
    "device=10.0.0.1&start=invalid&end=2026-07-14T00%3A00%3A00Z",
    "device=10.0.0.1&start=2026-07-14T00%3A00%3A00Z&end=2026-07-13T00%3A00%3A00Z",
    "device=10.0.0.1&start=2026-07-01T00%3A00%3A00Z&end=2026-07-14T00%3A00%3A00Z",
    "start=2026-07-13T00%3A00%3A00Z&end=2026-07-14T00%3A00%3A00Z",
  ])("rejects an invalid yesterday query", (query) => {
    expect(parseYesterdayQuery(new URLSearchParams(query)).ok).toBeFalse();
  });
});

describe("dashboard API utilities", () => {
  test.each([
    [1, 1],
    [6, 2],
    [24, 5],
    [168, 30],
    [169, 60],
    [720, 60],
  ])("maps %i hours to a %i minute bucket", (hours, interval) => {
    expect(getInterval(hours)).toBe(interval);
  });

  test("encodes query values", () => {
    expect(
      buildApiUrl("/api/speed", {
        device: "router&lab:8080",
        hours: 24,
      }),
    ).toBe("/api/speed?device=router%26lab%3A8080&hours=24");
  });
});
