import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import {
  historyRoute,
  parseHistoryQuery,
  parseYesterdayQuery,
  queryRoute,
} from "@/lib/api";

describe("dashboard API query parsing", () => {
  test("parses a valid history query", () => {
    const now = Date.parse("2026-07-14T12:00:00.000Z");
    const result = parseHistoryQuery(
      new URLSearchParams({ device: "10.0.0.1:8080", hours: "6" }),
      now,
    );

    expect(result).toEqual({
      ok: true,
      value: {
        deviceIp: "10.0.0.1:8080",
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

  test("accepts the fleet view in place of a device", () => {
    const history = parseHistoryQuery(
      new URLSearchParams({ device: "all", hours: "6" }),
      0,
    );
    expect(history.ok && history.value.deviceIp).toBe("all");

    const yesterday = parseYesterdayQuery(
      new URLSearchParams({
        device: "all",
        start: "2026-07-13T00:00:00.000Z",
        end: "2026-07-14T00:00:00.000Z",
      }),
    );
    expect(yesterday.ok && yesterday.value.deviceIp).toBe("all");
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

describe("dashboard API route wrappers", () => {
  test("keeps history responses compatible unless stats are requested", async () => {
    const get = historyRoute(async (_, stats) => stats);
    const url = "http://localhost/api/speed?device=all";
    expect(await (await get(new NextRequest(url))).json()).toBeFalse();
    expect(
      await (await get(new NextRequest(url + "&stats=1"))).json(),
    ).toBeTrue();
  });

  test("rejects invalid history requests before loading data", async () => {
    const get = historyRoute(async () => {
      throw new Error("unexpected database query");
    });
    const response = await get(new NextRequest("http://localhost/api/speed"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "device is required" });
  });

  test("passes the selected device and bucket size through to the loader", async () => {
    const get = historyRoute(async ({ deviceIp, intervalMinutes }) => [
      { deviceIp, intervalMinutes },
    ]);
    const response = await get(
      new NextRequest("http://localhost/api/speed?device=all&hours=6"),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { deviceIp: "all", intervalMinutes: 2 },
    ]);
  });

  test("validates yesterday totals before passing dates to the loader", async () => {
    const get = queryRoute(parseYesterdayQuery, async ({ start, end }) => ({
      hours: (end.getTime() - start.getTime()) / 3_600_000,
    }));
    const url =
      "http://localhost/api/yesterday-total?device=all&start=2026-07-13T00:00Z";
    const request = (end: string) => new NextRequest(`${url}&end=${end}`);
    const valid = await get(request("2026-07-14T02:00Z"));
    expect(await valid.json()).toEqual({ hours: 26 });
    const tooLong = await get(request("2026-07-14T02:01Z"));
    expect(tooLong.status).toBe(400);
  });
});
