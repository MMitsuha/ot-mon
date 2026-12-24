import { SPEED_UNIT_SIZES, type SpeedUnit } from "@/lib/speed-unit";

/** A network speed, measured in bytes/s, in the reader's unit. */
export function formatSpeed(bytesPerSec: number, unit: SpeedUnit): string {
  if (!Number.isFinite(bytesPerSec)) return "-";
  const [kilo, mega, giga] = SPEED_UNIT_SIZES[unit];
  if (unit === "bits") {
    // Uplinks often pass a gigabit, so Gbps keeps a second decimal: "1.25".
    if (bytesPerSec >= giga) return `${(bytesPerSec / giga).toFixed(2)} Gbps`;
    if (bytesPerSec >= mega) return `${(bytesPerSec / mega).toFixed(1)} Mbps`;
    return `${(bytesPerSec / kilo).toFixed(1)} Kbps`;
  }
  const megabytes = bytesPerSec / mega;
  if (megabytes >= 1000) return `${(bytesPerSec / giga).toFixed(1)} GB/s`;
  if (megabytes >= 1) return `${megabytes.toFixed(1)} MB/s`;
  return `${(bytesPerSec / kilo).toFixed(1)} KB/s`;
}

const [KIB, MIB, GIB] = SPEED_UNIT_SIZES.bytes;
const TIB = GIB * 1024;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "-";
  if (bytes >= TIB) return `${(bytes / TIB).toFixed(1)} TB`;
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= MIB) return `${(bytes / MIB).toFixed(1)} MB`;
  return `${(bytes / KIB).toFixed(1)} KB`;
}

export function formatKbps(kbps: number): string {
  if (!Number.isFinite(kbps)) return "-";
  if (kbps >= 1024 ** 2) return `${(kbps / 1024 ** 2).toFixed(1)} GB/s`;
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${kbps.toFixed(0)} KB/s`;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "-";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${ms.toFixed(1)}ms`;
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "-";
  return `${value.toFixed(1)}%`;
}

/** A percentage without decimals, for axis labels: "25%". */
export function formatWholePercent(value: number): string {
  if (!Number.isFinite(value)) return "-";
  return `${value.toFixed(0)}%`;
}

/** Splits a formatted metric such as "12.3 MB/s" or "41.5%" into number and unit. */
export function splitMetric(text: string): { value: string; unit: string } {
  if (text.endsWith("%")) return { value: text.slice(0, -1), unit: "%" };
  const space = text.lastIndexOf(" ");
  return space < 0
    ? { value: text, unit: "" }
    : { value: text.slice(0, space), unit: text.slice(space + 1) };
}

const pad = (value: number) => String(value).padStart(2, "0");

const clock = (date: Date) =>
  `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const monthDay = (date: Date) =>
  `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;

/** Local time of day, e.g. "14:20". */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "-";
  return clock(date);
}

/** Local month and day, e.g. "10/09". */
export function formatMonthDay(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "-";
  return monthDay(date);
}

/** Local date and time of a sample or event, e.g. "10/09 14:20". */
export function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "-";
  return `${monthDay(date)} ${clock(date)}`;
}

/** Time axis label: the time of day for ranges up to a day, otherwise the date. */
export function formatAxisTime(timestamp: number, hours: number): string {
  return hours <= 24 ? formatClock(timestamp) : formatMonthDay(timestamp);
}
