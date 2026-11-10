import { describe, expect, test } from "bun:test";
import { buildChart } from "@/lib/chart";
import { formatSpeed } from "@/lib/format";
import {
  DEFAULT_SPEED_UNIT,
  parseSpeedUnit,
  SPEED_UNIT_OPTIONS,
  SPEED_UNIT_SIZES,
  type SpeedUnit,
} from "@/lib/speed-unit";

describe("parseSpeedUnit", () => {
  test("accepts every choice on offer", () => {
    for (const { value } of SPEED_UNIT_OPTIONS) {
      expect(parseSpeedUnit(value)).toBe(value);
    }
  });

  test("falls back to bytes without a choice it knows", () => {
    expect(DEFAULT_SPEED_UNIT).toBe("bytes");
    for (const value of [null, undefined, "", "Mbps", "BITS"]) {
      expect(parseSpeedUnit(value)).toBe("bytes");
    }
  });
});

describe("speed chart scale", () => {
  const MINUTE = 60_000;
  const NOW = new Date(2026, 9, 9, 14, 20).getTime();

  /** The y-axis of an hour at a steady speed, charted as the dashboard does. */
  function ticks(bytesPerSec: number, unit: SpeedUnit): string[] {
    return buildChart({
      points: Array.from({ length: 60 }, (_, index) => NOW - index * MINUTE),
      time: (time) => time,
      series: [{ label: "Download", tone: "ink", value: () => bytesPerSec }],
      hours: 1,
      now: NOW,
      units: SPEED_UNIT_SIZES[unit],
      format: (value) => formatSpeed(value, unit),
    }).yTicks.map((tick) => tick.label);
  }

  test("lands on clean figures in either unit", () => {
    // 90 Mbps, which is 10.7 MB/s.
    expect(ticks(11_250_000, "bytes")).toEqual([
      "3.0 MB/s",
      "6.0 MB/s",
      "9.0 MB/s",
      "12.0 MB/s",
    ]);
    expect(ticks(11_250_000, "bits")).toEqual([
      "25.0 Mbps",
      "50.0 Mbps",
      "75.0 Mbps",
      "100.0 Mbps",
    ]);
  });

  test("carries a bit rate past a gigabit", () => {
    expect(ticks(137_500_000, "bits")).toEqual([
      "300.0 Mbps",
      "600.0 Mbps",
      "900.0 Mbps",
      "1.20 Gbps",
    ]);
  });

  test("keeps a readable scale for an idle line", () => {
    expect(ticks(0, "bytes").at(-1)).toBe("4.0 KB/s");
    expect(ticks(0, "bits")).toEqual([
      "1.0 Kbps",
      "2.0 Kbps",
      "3.0 Kbps",
      "4.0 Kbps",
    ]);
  });
});
