import { DEFAULT_LOCALE, getMessages, type Locale } from "@/lib/i18n";
import type { ReloginEvent } from "@/lib/types";

const TRIGGERS = [
  { value: "auto_disconnect", label: "Disconnect", tone: "accent" },
  { value: "daily_schedule", label: "Daily", tone: "neutral" },
  { value: "manual", label: "Manual", tone: "outline" },
] as const;

export const EVENT_FILTERS = [
  { value: "all", label: "All" },
  ...TRIGGERS,
  { value: "failed", label: "Failed" },
] as const;

export type EventFilter = (typeof EVENT_FILTERS)[number]["value"];

/** Rows the events table shows before "Show all". */
export const EVENT_PREVIEW_LIMIT = 10;

/** The table label for a persisted trigger; unknown triggers show as stored. */
export function describeTrigger(
  trigger: string,
  locale: Locale = DEFAULT_LOCALE,
) {
  const messages = getMessages(locale);
  const match = TRIGGERS.find(({ value }) => value === trigger);
  return {
    label: match
      ? messages.events.filters[match.value]
      : trigger || messages.common.unknown,
    tone: match?.tone ?? "neutral",
  };
}

export function filterEvents(
  events: readonly ReloginEvent[],
  filter: EventFilter,
): ReloginEvent[] {
  if (filter === "all") return [...events];
  if (filter === "failed") return events.filter((event) => !event.success);
  return events.filter((event) => event.trigger === filter);
}
