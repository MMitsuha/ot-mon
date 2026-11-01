import { describe, expect, test } from "bun:test";
import { ALL_DEVICES } from "@/lib/all-devices";
import {
  dashboardSearch,
  getYesterdayRange,
  pageTitle,
  resolveDeviceSelection,
  sortDevices,
} from "@/lib/dashboard";

describe("sortDevices", () => {
  test("sorts deterministically without mutating SWR data", () => {
    const devices = [
      {
        device_ip: "10.0.0.2",
        device_name: "Beta",
        dry: false,
        disable: false,
      },
      {
        device_ip: "10.0.0.3",
        device_name: "Alpha",
        dry: false,
        disable: true,
      },
      {
        device_ip: "10.0.0.1",
        device_name: "Alpha",
        dry: true,
        disable: false,
      },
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
  const device = (ip: string, disable = false) => ({
    device_ip: ip,
    device_name: ip,
    dry: false,
    disable,
  });
  const devices = [device("10.0.0.1"), device("10.0.0.2")];

  test("keeps a selection that still exists", () => {
    expect(resolveDeviceSelection(devices, "10.0.0.2")).toBe("10.0.0.2");
  });

  test("keeps the fleet view even though it is not a device", () => {
    expect(resolveDeviceSelection(devices, ALL_DEVICES)).toBe(ALL_DEVICES);
    expect(resolveDeviceSelection([], ALL_DEVICES)).toBe(ALL_DEVICES);
  });

  test("falls back to the first device when a selection disappears", () => {
    expect(resolveDeviceSelection(devices, "10.0.0.3")).toBe("10.0.0.1");
    expect(resolveDeviceSelection([], "10.0.0.3")).toBe("");
  });

  test("falls back to a monitored device ahead of disabled ones", () => {
    const fleet = [device("10.0.0.1", true), device("10.0.0.2")];
    expect(resolveDeviceSelection(fleet, "")).toBe("10.0.0.2");
    // A disabled device stays selectable on purpose.
    expect(resolveDeviceSelection(fleet, "10.0.0.1")).toBe("10.0.0.1");

    const allDisabled = [device("10.0.0.1", true), device("10.0.0.2", true)];
    expect(resolveDeviceSelection(allDisabled, "")).toBe("10.0.0.1");
  });
});

describe("pageTitle", () => {
  test("leads with the device name once it is known", () => {
    expect(pageTitle("0rays")).toBe("0rays · ot-mon");
    expect(pageTitle(undefined)).toBe("ot-mon");
    expect(pageTitle("")).toBe("ot-mon");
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

describe("dashboardSearch", () => {
  test("encodes the device and range", () => {
    expect(dashboardSearch("192.168.1.102", 168)).toBe(
      "?device=192.168.1.102&range=7d",
    );
    expect(dashboardSearch("", 24)).toBe("?range=24h");
  });
});
