import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { queryRoute } from "@/lib/api";
import { trafficBoundaries, trafficTotal, uploadShares } from "@/lib/traffic";
import {
  parseTrafficQuery,
  trafficPipeline,
  trafficResponse,
  type TrafficRow,
} from "@/lib/traffic-api";

const NOW = new Date(2026, 0, 10, 12);
const DAYS = trafficBoundaries(NOW);
const IP = "10.0.0.1:8080";
const params = (device = "all", days = DAYS) =>
  new URLSearchParams({ device, days: days.join(",") });
function query(device = "all") {
  const result = parseTrafficQuery(params(device), NOW.getTime());
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("traffic calendar", () => {
  test("includes today and crosses the year boundary in local time", () => {
    expect(DAYS).toHaveLength(31);
    expect(DAYS[0]).toBe(new Date(2025, 11, 12).getTime());
    expect(DAYS[28]).toBe(new Date(2026, 0, 9).getTime());
    expect(DAYS[29]).toBe(new Date(2026, 0, 10).getTime());
    expect(DAYS[30]).toBe(new Date(2026, 0, 11).getTime());
    expect(query(IP).end).toEqual(NOW);
  });

  test("keeps both short and long local days across DST", () => {
    const previous = process.env.TZ;
    const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      process.env.TZ = "America/New_York";
      for (const [now, hours] of [
        [new Date(2026, 2, 9, 12), 23],
        [new Date(2026, 10, 2, 12), 25],
      ] as const) {
        const days = trafficBoundaries(now);
        expect(days[29] - days[28]).toBe(hours * 3_600_000);
        expect(days.every((t) => new Date(t).getHours() === 0)).toBeTrue();
        const parsed = parseTrafficQuery(params(IP, days), now.getTime());
        if (!parsed.ok) throw new Error(parsed.error);
        const row = { ...sample(IP, 28, 100), coveredSec: hours * 3600 };
        expect(
          trafficResponse(parsed.value, [row], []).days[28].partial,
        ).toBeFalse();
      }
    } finally {
      // In Bun, just deleting TZ leaves Date using the last assigned zone.
      process.env.TZ = previous ?? localZone;
      if (previous === undefined) delete process.env.TZ;
    }
  });

  test("rejects stale, oversized, malformed and unordered day lists", () => {
    const invalid = [
      DAYS.slice(1),
      [...DAYS, DAYS[30] + 86_400_000],
      DAYS.with(3, NaN),
      DAYS.with(8, DAYS[7]),
      DAYS.with(8, DAYS[6]),
      DAYS.with(8, DAYS[8] + 1),
      DAYS.with(8, DAYS[8] + 3 * 3_600_000),
      DAYS.map((time, i) => time - (30 - i) * 3_600_000),
      DAYS.map((time) => time - 86_400_000),
      DAYS.map((time) => time + 86_400_000),
    ];
    for (const days of invalid) {
      expect(parseTrafficQuery(params(IP, days), NOW.getTime()).ok).toBeFalse();
    }
    const duplicate = params();
    duplicate.append("days", DAYS.join(","));
    expect(parseTrafficQuery(duplicate, NOW.getTime()).ok).toBeFalse();
  });

  test("validates the device and date window before loading traffic", async () => {
    const get = queryRoute(
      (search) => parseTrafficQuery(search, NOW.getTime()),
      async ({ deviceIp }) => ({ deviceIp }),
    );
    const request = (search: URLSearchParams) =>
      get(new NextRequest(`http://localhost/api/traffic?${search}`));
    for (const device of [IP, "all"]) {
      expect(await (await request(params(device))).json()).toEqual({
        deviceIp: device,
      });
    }
    const duplicate = params();
    duplicate.append("device", IP);
    for (const search of [
      params(""),
      params("http://10.0.0.1"),
      params("127.0.0.1"),
      duplicate,
    ]) {
      expect((await request(search)).status).toBe(400);
    }
  });
});

describe("traffic aggregation", () => {
  test("one bounded window partitions even a single device by local day", () => {
    for (const device of [IP, "all"]) {
      const q = query(device);
      const pipeline = trafficPipeline(q);
      const timestamp = { $gte: q.start, $lt: NOW };
      expect(pipeline[0].$match).toEqual(
        device === "all" ? { timestamp } : { device_ip: IP, timestamp },
      );
      const projection = pipeline.find((stage) => stage.$project)!.$project;
      expect(projection.device_ip.ip).toBe("$device_ip");
      const day = projection.device_ip.day.$switch;
      expect(day.branches).toEqual(
        q.boundaries.slice(1, -1).map((end, i) => ({
          case: { $lt: ["$timestamp", end] },
          then: i,
        })),
      );
      expect(day.default).toBe(29);
      const windows = pipeline.filter((stage) => stage.$setWindowFields);
      expect(windows).toHaveLength(1);
      expect(windows[0].$setWindowFields.partitionBy).toBe("$device_ip");
      expect(pipeline.find((stage) => stage.$group)!.$group._id).toBe(
        "$device_ip",
      );
    }
  });

  test("caps polling gaps and clips each date's final sample at midnight or now", () => {
    const q = query();
    const pipeline = trafficPipeline(q);
    const final = pipeline.find((s) => s.$addFields?.effectiveNextTs)!;
    const limit = final.$addFields.effectiveNextTs.$cond[1].$min;
    expect(limit[0]).toEqual(NOW);
    expect(limit[1].$dateAdd.amount).toBe(60);
    const gap = pipeline.find((s) => s.$addFields?.deltaSec)!;
    expect(gap.$addFields.deltaSec.$max[1].$min[0]).toBe(120);
    const clip = pipeline.find((s) => s.$set)!.$set.deltaSec.$min;
    expect(clip[0]).toBe("$deltaSec");
    expect(clip[1].$divide).toEqual([
      {
        $subtract: [
          { $arrayElemAt: [q.boundaries.slice(1), "$device_ip.day"] },
          "$timestamp",
        ],
      },
      1000,
    ]);
    const group = pipeline.find((s) => s.$group)!.$group;
    expect(group.downBytes).toEqual({
      $sum: { $multiply: ["$down", "$deltaSec"] },
    });
    expect(group.upBytes).toEqual({
      $sum: { $multiply: ["$up", "$deltaSec"] },
    });
  });
});

function sample(deviceIp: string, day: number, upBytes: number): TrafficRow {
  return {
    deviceIp,
    day,
    upBytes,
    downBytes: 2 * upBytes,
    coveredSec: (Math.min(DAYS[day + 1], NOW.getTime()) - DAYS[day]) / 1000,
    sampleCount: 5,
  };
}

const devices = [
  { device_ip: IP, device_name: "A", dry: true, disable: false },
  { device_ip: "10.0.0.2", device_name: "B", dry: false, disable: false },
  { device_ip: "10.0.0.3", device_name: "C", dry: false, disable: true },
];

describe("traffic display data", () => {
  test("preserves empty days, sampled zeroes, gaps and today's elapsed time", () => {
    const result = trafficResponse(
      query(IP),
      [
        sample(IP, 29, 0),
        { ...sample(IP, 27, 300), coveredSec: 120 },
        sample(IP, 28, 100),
      ],
      [],
    );
    expect(result.devices).toEqual([]);
    expect(result.days).toHaveLength(30);
    expect(result.days[0]).toMatchObject({
      start: DAYS[0],
      sampleCount: 0,
      partial: true,
    });
    expect(result.days[27].partial).toBeTrue();
    expect(result.days[28].partial).toBeFalse();
    expect(result.days[29]).toMatchObject({
      upBytes: 0,
      sampleCount: 5,
      partial: false,
    });
    expect(trafficTotal(result.days.slice(-7))).toEqual({
      upBytes: 400,
      downBytes: 800,
      sampleCount: 15,
      partial: true,
    });
  });

  test("sums by device and period, counting dry reports and excluding disabled absences", () => {
    const other = devices[1].device_ip;
    const { days, devices: fleet } = trafficResponse(
      query(),
      [
        sample(other, 22, 600),
        sample(IP, 23, 100),
        sample(other, 29, 100),
        sample(IP, 29, 200),
      ],
      devices,
    );
    expect(days[29]).toMatchObject({
      upBytes: 300,
      downBytes: 600,
      partial: false,
    });
    expect(days[23].partial).toBeTrue();
    expect(trafficTotal(days.slice(-7)).upBytes).toBe(400);
    expect(trafficTotal(days).upBytes).toBe(1000);
    expect(
      uploadShares(fleet, 7).map((d) => [d.device_name, d.bytes, d.percent]),
    ).toEqual([
      ["A", 300, 75],
      ["B", 100, 25],
      ["C", null, null],
    ]);
    expect(uploadShares(fleet, 30)[0]).toMatchObject({
      device_name: "B",
      bytes: 700,
      percent: 70,
    });
  });

  test("empty fleets and zero uploads never invent percentages", () => {
    const empty = trafficResponse(query(), [], []);
    expect(empty.days.every((day) => day.sampleCount === 0)).toBeTrue();
    expect(uploadShares(empty.devices, 7)).toEqual([]);
    const zero = trafficResponse(query(), [sample(IP, 29, 0)], devices);
    expect(uploadShares(zero.devices, 30)[0]).toMatchObject({
      bytes: 0,
      percent: null,
    });
  });
});
