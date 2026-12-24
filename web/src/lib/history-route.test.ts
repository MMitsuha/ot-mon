import { expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { parseYesterdayQuery } from "@/lib/api";
import { historyRoute, queryRoute } from "@/lib/history-route";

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
  const url = "http://localhost/api/yesterday-total?device=all&start=2026-07-13T00:00Z";
  const request = (end: string) => new NextRequest(`${url}&end=${end}`);
  const valid = await get(request("2026-07-14T02:00Z"));
  expect(await valid.json()).toEqual({ hours: 26 });
  const tooLong = await get(request("2026-07-14T02:01Z"));
  expect(tooLong.status).toBe(400);
});
