import type { TrafficDay, TrafficDevice, TrafficPeriod } from "@/lib/types";

/** Thirty day starts and tomorrow's midnight. Local days can change length. */
export function trafficBoundaries(now = new Date()): number[] {
  const first = now.getDate() - 29;
  return Array.from({ length: 31 }, (_, i) =>
    new Date(now.getFullYear(), now.getMonth(), first + i).getTime(),
  );
}

export function trafficTotal(days: readonly TrafficDay[]) {
  let downBytes = 0;
  let upBytes = 0;
  let sampleCount = 0;
  let partial = false;
  for (const day of days) {
    downBytes += day.downBytes;
    upBytes += day.upBytes;
    sampleCount += day.sampleCount;
    partial ||= day.partial || !day.sampleCount;
  }
  return { downBytes, upBytes, sampleCount, partial };
}

export function uploadShares(
  devices: readonly TrafficDevice[],
  period: TrafficPeriod,
) {
  const total = devices.reduce((sum, d) => sum + (d.uploads[period] ?? 0), 0);
  return devices
    .map(({ device_ip, device_name, uploads }) => {
      const bytes = uploads[period];
      return {
        device_ip,
        device_name,
        bytes,
        percent: bytes !== null && total > 0 ? (bytes / total) * 100 : null,
      };
    })
    .sort(
      (a, b) =>
        (b.bytes ?? -1) - (a.bytes ?? -1) ||
        a.device_name.localeCompare(b.device_name) ||
        a.device_ip.localeCompare(b.device_ip),
    );
}
