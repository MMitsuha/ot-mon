export const DASHBOARD_TIME_RANGES = [
  { label: "1H", hours: 1 },
  { label: "6H", hours: 6 },
  { label: "24H", hours: 24 },
  { label: "7D", hours: 168 },
  { label: "30D", hours: 720 },
] as const;

export type DashboardHours = (typeof DASHBOARD_TIME_RANGES)[number]["hours"];

export const DEFAULT_HOURS: DashboardHours = 24;

/**
 * Width of one aggregation bucket for a history range. The API groups samples
 * into buckets of this size and the charts expect points this far apart.
 */
export function getBucketMinutes(hours: number): number {
  if (hours <= 1) return 1;
  if (hours <= 6) return 2;
  if (hours <= 24) return 5;
  if (hours <= 168) return 30;
  return 60;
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
