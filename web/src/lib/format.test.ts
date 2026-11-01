import { describe, expect, test } from "bun:test";
import {
  formatAverageCount,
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
    expect(formatSpeed(2 * 1_048_576)).toBe("2.0 MB/s");
    expect(formatBytes(2 * 1_073_741_824)).toBe("2.0 GB");
    expect(formatKbps(2048)).toBe("2.0 MB/s");
    expect(formatMs(1500)).toBe("1.50s");
    expect(formatPercent(12.34)).toBe("12.3%");
    expect(formatWholePercent(75)).toBe("75%");
    expect(formatAverageCount(3)).toBe("3");
    expect(formatAverageCount(3.54)).toBe("3.5");
    expect(formatAverageCount(3.56)).toBe("3.6");
  });

  test.each([
    () => formatSpeed(Number.NaN),
    () => formatBytes(Number.POSITIVE_INFINITY),
    () => formatKbps(Number.NaN),
    () => formatMs(Number.NaN),
    () => formatPercent(Number.NaN),
    () => formatWholePercent(Number.NaN),
    () => formatAverageCount(Number.NaN),
    () => formatClock(Number.NaN),
    () => formatDateTime(Number.NaN),
  ])("does not render a non-finite metric", (format) => {
    expect(format()).toBe("-");
  });
});

describe("splitMetric", () => {
  test("separates the number from its unit", () => {
    expect(splitMetric("12.3 MB/s")).toEqual({ value: "12.3", unit: "MB/s" });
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
