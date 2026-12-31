import { describe, expect, test } from "bun:test";
import { overviewFigures, samplingStatus } from "@/lib/overview";
import type { SpeedSummary } from "@/lib/types";

const device = (ip: string, disable = false) => ({
  device_ip: ip,
  device_name: ip,
  disable,
  dry: false,
});
const timestamp = "2026-12-01T00:59:00.000Z";
const rate = { average: 0, peak: 1_048_576, p95: 500, bytes: 60_000 };
const summary: SpeedSummary = {
  lastSample: timestamp,
  up: rate,
  down: rate,
  onlineRate: 91,
  coverage: 90,
  reporting: ["a"],
  coverageByDevice: [{ device: "a", percent: 90 }],
  latest: {
    timestamp,
    totalDownSpeed: 0,
    totalUpSpeed: rate.peak,
    totalLine: 8,
    connectedLine: 7,
  },
};

describe("overview", () => {
  test("does not turn a missing CPU or memory sensor into a zero", () => {
    const cards = overviewFigures(
      summary,
      {
        asOf: timestamp,
        points: [],
        summary: { cpuUsage: null, memUsed: null },
        current: { cpuUsage: null, memUsed: null, memTotal: 0 },
      },
      "bytes",
    );
    expect(cards[3].value).toBeUndefined();
    expect(cards[3].sub).toBeUndefined();
    expect(cards[4].value).toBeUndefined();
    expect(cards[4].note).toBeUndefined();
  });

  test("keeps live zero, stale and unmeasured values distinct", () => {
    const [lines, down, up] = overviewFigures(summary, undefined, "bytes");
    expect(down.value).toBe("0.0 KB/s");
    expect(up.value).toBe("1.0 MB/s");
    expect(lines.note).toBe("1 not connected");
    expect(lines.value).toBe("91.0%");
    expect(lines.sub).toBe("7 / 8 connected now");
    const held = overviewFigures(
      { ...summary, latest: null },
      undefined,
      "bits",
    );
    expect(held[1].value).toBeUndefined();
    expect(held[2].note).toBe("Peak 8.4 Mbps");
    expect(held[3].value).toBeUndefined();
  });

  test("reflects entirely absent members and excludes disabled devices", () => {
    const devices = [
      device("a"),
      device("b"),
      device("c", true),
      { ...device("removed"), configured: false },
    ];
    expect(samplingStatus(summary, devices)).toEqual({
      monitored: 2,
      reporting: 1,
      missing: [device("b")],
      coverage: 45,
    });
    expect(samplingStatus(null, devices).coverage).toBe(0);
    expect(samplingStatus(summary, [device("a", true)]).coverage).toBeNull();
    const historical = {
      ...summary,
      coverage: 95,
      coverageByDevice: [
        ...summary.coverageByDevice,
        { device: "c", percent: 100 },
      ],
    };
    expect(samplingStatus(historical, devices).coverage).toBe(45);
  });
});
