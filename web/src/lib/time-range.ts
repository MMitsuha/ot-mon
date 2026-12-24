export const DASHBOARD_TIME_RANGES = [
  { label: "1H", hours: 1, intervalMinutes: 1 },
  { label: "6H", hours: 6, intervalMinutes: 2 },
  { label: "24H", hours: 24, intervalMinutes: 5 },
  { label: "7D", hours: 168, intervalMinutes: 30 },
  { label: "30D", hours: 720, intervalMinutes: 60 },
] as const;

export type DashboardHours = (typeof DASHBOARD_TIME_RANGES)[number]["hours"];

export const DEFAULT_HOURS: DashboardHours = 24;

/**
 * Width of one aggregation bucket for a history range. The API groups samples
 * into buckets of this size and the charts expect points this far apart.
 */
export function getBucketMinutes(hours: number): number {
  const range = DASHBOARD_TIME_RANGES.find((range) => hours <= range.hours);
  return (range ?? DASHBOARD_TIME_RANGES.at(-1)!).intervalMinutes;
}

export function rangeLabel(hours: DashboardHours): string {
  return DASHBOARD_TIME_RANGES.find((range) => range.hours === hours)!.label;
}

/** The `range` query value for a range, e.g. "24h". */
export function rangeParam(hours: DashboardHours): string {
  return rangeLabel(hours).toLowerCase();
}

export function parseRangeParam(
  value: string | null | undefined,
): DashboardHours | null {
  const normalized = value?.trim().toUpperCase();
  return (
    DASHBOARD_TIME_RANGES.find((range) => range.label === normalized)?.hours ??
    null
  );
}
