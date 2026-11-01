import { ALL_DEVICES } from "@/lib/all-devices";
import { type DashboardHours, rangeParam } from "@/lib/time-range";
import type { DeviceInfo } from "@/lib/types";

export function sortDevices(devices: readonly DeviceInfo[]): DeviceInfo[] {
  return [...devices].sort(
    (a, b) =>
      a.device_name.localeCompare(b.device_name) ||
      a.device_ip.localeCompare(b.device_ip),
  );
}

/** The page title: the device's name when known, then the app's. */
export function pageTitle(deviceName?: string): string {
  return deviceName ? `${deviceName} · ot-mon` : "ot-mon";
}

/**
 * The selection while it is in the list (or is the fleet view), else the
 * first device, preferring one that is monitored over a disabled one.
 */
export function resolveDeviceSelection(
  devices: readonly DeviceInfo[],
  selection: string,
): string {
  if (selection === ALL_DEVICES) return ALL_DEVICES;
  if (devices.some((device) => device.device_ip === selection)) {
    return selection;
  }
  const fallback = devices.find((device) => !device.disable) ?? devices[0];
  return fallback?.device_ip ?? "";
}

export function getYesterdayRange(now = new Date()): {
  start: string;
  end: string;
} {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { start: start.toISOString(), end: end.toISOString() };
}

/** The dashboard's query string for a device and range, e.g. "?device=…&range=24h". */
export function dashboardSearch(
  deviceIp: string,
  hours: DashboardHours,
): string {
  const params = new URLSearchParams();
  if (deviceIp) params.set("device", deviceIp);
  params.set("range", rangeParam(hours));
  return `?${params.toString()}`;
}
