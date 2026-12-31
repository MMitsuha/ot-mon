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

/** An empty result means an explicit target disappeared. Never retarget it. */
export function resolveDeviceSelection(
  devices: readonly DeviceInfo[],
  selection: string,
): string {
  if (!selection || selection === ALL_DEVICES) return ALL_DEVICES;
  return devices.some((device) => device.device_ip === selection)
    ? selection
    : "";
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
