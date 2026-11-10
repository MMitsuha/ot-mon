import { describe, expect, test } from "bun:test";
import {
  formatAxisTime,
  formatBytes,
  formatClock,
  formatDateTime,
  formatKbps,
  formatMs,
  formatPercent,
  formatSpeed,
  formatWholePercent,
  splitMetric,
} from "@/lib/format";

describe("format helpers", () => {
  test("formats representative metric values", () => {
    expect(formatSpeed(2 * 1_048_576, "bytes")).toBe("2.0 MB/s");
    expect(formatBytes(2 * 1_073_741_824)).toBe("2.0 GB");
    expect(formatKbps(2048)).toBe("2.0 MB/s");
    expect(formatMs(1500)).toBe("1.50s");
    expect(formatPercent(12.34)).toBe("12.3%");
    expect(formatWholePercent(75)).toBe("75%");
  });

  test.each([
    () => formatSpeed(Number.NaN, "bytes"),
    () => formatSpeed(Number.NaN, "bits"),
    () => formatBytes(Number.POSITIVE_INFINITY),
    () => formatKbps(Number.NaN),
    () => formatMs(Number.NaN),
    () => formatPercent(Number.NaN),
    () => formatWholePercent(Number.NaN),
    () => formatClock(Number.NaN),
    () => formatDateTime(Number.NaN),
  ])("does not render a non-finite metric", (format) => {
    expect(format()).toBe("-");
  });
});

describe("formatSpeed", () => {
  const MB = 1_048_576;

  test("counts bytes in 1024s, moving to GB/s at 1000 MB/s", () => {
    expect(formatSpeed(0, "bytes")).toBe("0.0 KB/s");
    expect(formatSpeed(512 * 1024, "bytes")).toBe("512.0 KB/s");
    expect(formatSpeed(MB, "bytes")).toBe("1.0 MB/s");
    expect(formatSpeed(999 * MB, "bytes")).toBe("999.0 MB/s");
    expect(formatSpeed(1000 * MB, "bytes")).toBe("1.0 GB/s");
    expect(formatSpeed(3 * 1024 * MB, "bytes")).toBe("3.0 GB/s");
  });

  test("counts bits in 1000s, as line rates are quoted", () => {
    expect(formatSpeed(0, "bits")).toBe("0.0 Kbps");
    expect(formatSpeed(64_000, "bits")).toBe("512.0 Kbps");
    expect(formatSpeed(125_000, "bits")).toBe("1.0 Mbps");
    // A 100 Mbps line moves 11.9 MB/s, not 12.5.
    expect(formatSpeed(12_500_000, "bits")).toBe("100.0 Mbps");
    expect(formatSpeed(12_500_000, "bytes")).toBe("11.9 MB/s");
    expect(formatSpeed(124_875_000, "bits")).toBe("999.0 Mbps");
  });

  test("keeps a second decimal from a gigabit up", () => {
    expect(formatSpeed(125_000_000, "bits")).toBe("1.00 Gbps");
    expect(formatSpeed(156_250_000, "bits")).toBe("1.25 Gbps");
  });
});

describe("splitMetric", () => {
  test("separates the number from its unit", () => {
    expect(splitMetric("12.3 MB/s")).toEqual({ value: "12.3", unit: "MB/s" });
    expect(splitMetric("98.4 Mbps")).toEqual({ value: "98.4", unit: "Mbps" });
    expect(splitMetric("41.5%")).toEqual({ value: "41.5", unit: "%" });
    expect(splitMetric("-")).toEqual({ value: "-", unit: "" });
  });
});

describe("time labels", () => {
  const timestamp = new Date(2026, 9, 9, 4, 5).getTime();

  test("use local, zero-padded wall-clock time", () => {
    expect(formatClock(timestamp)).toBe("04:05");
    expect(formatDateTime(timestamp)).toBe("10/09 04:05");
  });

  test("label the axis by time of day up to a day, then by date", () => {
    expect(formatAxisTime(timestamp, 24)).toBe("04:05");
    expect(formatAxisTime(timestamp, 168)).toBe("10/09");
  });
});
