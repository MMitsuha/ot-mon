import { expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { historyRoute } from "@/lib/history-route";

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
