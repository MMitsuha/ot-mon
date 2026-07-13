import { describe, expect, test } from "bun:test";
import {
  getYesterdayRange,
  resolveDeviceSelection,
  sortDevices,
} from "@/lib/dashboard";

describe("sortDevices", () => {
  test("sorts deterministically without mutating SWR data", () => {
    const devices = [
      { device_ip: "10.0.0.2", device_name: "Beta" },
      { device_ip: "10.0.0.3", device_name: "Alpha" },
      { device_ip: "10.0.0.1", device_name: "Alpha" },
    ];
    const snapshot = structuredClone(devices);

    expect(sortDevices(devices).map((device) => device.device_ip)).toEqual([
      "10.0.0.1",
      "10.0.0.3",
      "10.0.0.2",
    ]);
    expect(devices).toEqual(snapshot);
  });
});

describe("resolveDeviceSelection", () => {
  const devices = [
    { device_ip: "10.0.0.1", device_name: "One" },
    { device_ip: "10.0.0.2", device_name: "Two" },
  ];

  test("keeps a selection that still exists", () => {
    expect(resolveDeviceSelection(devices, "10.0.0.2")).toBe("10.0.0.2");
  });

  test("falls back to the first device when a selection disappears", () => {
    expect(resolveDeviceSelection(devices, "10.0.0.3")).toBe("10.0.0.1");
    expect(resolveDeviceSelection([], "10.0.0.3")).toBe("");
  });
});

describe("getYesterdayRange", () => {
  test("uses browser-local midnight boundaries", () => {
    const now = new Date(2026, 6, 14, 12, 30);
    expect(getYesterdayRange(now)).toEqual({
      start: new Date(2026, 6, 13).toISOString(),
      end: new Date(2026, 6, 14).toISOString(),
    });
  });
});
