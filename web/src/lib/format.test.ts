import { describe, expect, test } from "bun:test";
import {
  formatBytes,
  formatKbps,
  formatMs,
  formatPercent,
  formatSpeed,
  formatTime,
} from "@/lib/format";

describe("format helpers", () => {
  test("formats representative metric values", () => {
    expect(formatSpeed(2 * 1_048_576)).toBe("2.0 MB/s");
    expect(formatBytes(2 * 1_073_741_824)).toBe("2.0 GB");
    expect(formatKbps(2048)).toBe("2.0 MB/s");
    expect(formatMs(1500)).toBe("1.50s");
    expect(formatPercent(12.34)).toBe("12.3%");
  });

  test.each([
    () => formatSpeed(Number.NaN),
    () => formatBytes(Number.POSITIVE_INFINITY),
    () => formatKbps(Number.NaN),
    () => formatMs(Number.NaN),
    () => formatPercent(Number.NaN),
    () => formatTime("invalid"),
  ])("does not render a non-finite metric", (format) => {
    expect(format()).toBe("-");
  });
});
