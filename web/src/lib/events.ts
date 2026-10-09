import type { ReloginEvent } from "@/lib/types";

export const EVENT_FILTERS = [
  { key: "all", label: "All" },
  { key: "auto_disconnect", label: "Disconnect" },
  { key: "daily_schedule", label: "Daily" },
  { key: "manual", label: "Manual" },
  { key: "failed", label: "Failed" },
] as const;

export type EventFilter = (typeof EVENT_FILTERS)[number]["key"];

/** Rows the events table shows before "Show all". */
export const EVENT_PREVIEW_LIMIT = 10;

export type TriggerTone = "accent" | "neutral" | "outline";

const TRIGGERS = new Map<string, { label: string; tone: TriggerTone }>([
  ["auto_disconnect", { label: "Disconnect", tone: "accent" }],
  ["daily_schedule", { label: "Daily", tone: "neutral" }],
  ["manual", { label: "Manual", tone: "outline" }],
]);

/** The table label for a persisted trigger; unknown triggers show as stored. */
export function describeTrigger(trigger: string): {
  label: string;
  tone: TriggerTone;
} {
  return (
    TRIGGERS.get(trigger) ?? { label: trigger || "Unknown", tone: "neutral" }
  );
}

export function filterEvents(
  events: readonly ReloginEvent[],
  filter: EventFilter,
): ReloginEvent[] {
  if (filter === "all") return [...events];
  if (filter === "failed") return events.filter((event) => !event.success);
  return events.filter((event) => event.trigger === filter);
}
