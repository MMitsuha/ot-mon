"use client";

import { useState } from "react";
import {
  describeTrigger,
  EVENT_FILTERS,
  EVENT_PREVIEW_LIMIT,
  type EventFilter,
  filterEvents,
} from "@/lib/events";
import { formatDateTime } from "@/lib/format";
import type { ReloginEventsResponse } from "@/lib/types";
import Segmented from "./Segmented";
import section from "./Section.module.css";
import styles from "./EventsSection.module.css";

const FILTER_OPTIONS = EVENT_FILTERS.map((filter) => ({
  value: filter.key,
  label: filter.label,
}));

const TAG_CLASS = {
  accent: "tag tag-accent",
  neutral: "tag tag-neutral",
  outline: "tag tag-outline",
} as const;

interface EventsSectionProps {
  /** Undefined until the first response arrives. */
  response: ReloginEventsResponse | undefined;
  /** Identifies the device and range the response answers. */
  view: string;
  rangeLabel: string;
  /** The response interleaves every device. */
  allDevices: boolean;
  dry: boolean;
  disable: boolean;
  dimmed: boolean;
}

export default function EventsSection({
  response,
  view,
  rangeLabel,
  allDevices,
  dry,
  disable,
  dimmed,
}: EventsSectionProps) {
  const [filter, setFilter] = useState<EventFilter>("all");
  // "Show all" applies to the view it was chosen for; a new device, range
  // or filter collapses the table again.
  const [expandedView, setExpandedView] = useState<string | null>(null);
  const expandedKey = `${view}|${filter}`;
  const expanded = expandedView === expandedKey;

  const events = response?.events ?? [];
  const failed = events.filter((event) => !event.success).length;
  const shown = filterEvents(events, filter);
  const rows = expanded ? shown : shown.slice(0, EVENT_PREVIEW_LIMIT);

  let summary = "";
  if (response && events.length > 0) {
    summary = `${response.truncated ? "Latest " : ""}${events.length} in the last ${rangeLabel}${
      failed ? ` · ${failed} failed` : ""
    }`;
  }

  let emptyText = "";
  if (response && shown.length === 0) {
    if (disable && events.length === 0) {
      emptyText =
        "This device is disabled in the daemon's config: it is neither monitored nor relogged.";
    } else if (dry && events.length === 0) {
      emptyText =
        "This device runs in dry mode: it is monitored only and never relogged.";
    } else if (events.length === 0) {
      emptyText = allDevices
        ? `No relogins recorded on any device in the last ${rangeLabel}.`
        : `No relogins recorded in the last ${rangeLabel}.`;
    } else {
      emptyText = `No events match this filter in the last ${rangeLabel}.`;
    }
  }

  return (
    <section
      className={styles.section}
      aria-labelledby="events-title"
      data-dimmed={dimmed ? "" : undefined}
    >
      <div className={`${section.head} ${styles.head}`}>
        <h2 id="events-title" className={section.title}>
          Relogin Events
        </h2>
        {summary ? <span className={section.note}>{summary}</span> : null}
        <Segmented
          className={section.end}
          name="event-filter"
          label="Filter events"
          options={FILTER_OPTIONS}
          value={filter}
          onChange={setFilter}
        />
      </div>

      {emptyText ? <p className={section.empty}>{emptyText}</p> : null}

      {rows.length > 0 ? (
        <>
          <div className={styles.scroller}>
            <table
              className={`table ${styles.table}`}
              data-all={allDevices ? "" : undefined}
            >
              <thead>
                <tr>
                  <th scope="col" className={styles.time}>
                    Time
                  </th>
                  {allDevices ? (
                    <th scope="col" className={styles.device}>
                      Device
                    </th>
                  ) : null}
                  <th scope="col" className={styles.line}>
                    Line
                  </th>
                  <th scope="col" className={styles.trigger}>
                    Trigger
                  </th>
                  <th scope="col" className={styles.mac}>
                    New MAC
                  </th>
                  <th scope="col" className={styles.result}>
                    Result
                  </th>
                </tr>
              </thead>
              <tbody data-expanded={expanded ? "" : undefined}>
                {rows.map((event) => {
                  const trigger = describeTrigger(event.trigger);
                  return (
                    <tr key={event.id}>
                      <td className={`${styles.nowrap} ${styles.figures}`}>
                        {formatDateTime(Date.parse(event.timestamp))}
                      </td>
                      {allDevices ? (
                        <td className={styles.nowrap}>
                          {event.device_name || "—"}
                        </td>
                      ) : null}
                      <td className={`${styles.nowrap} ${styles.figures}`}>
                        {event.tag || "—"}
                      </td>
                      <td>
                        <span className={TAG_CLASS[trigger.tone]}>
                          {trigger.label}
                        </span>
                      </td>
                      <td
                        className={`${styles.nowrap} ${styles.figures} ${styles.macValue}`}
                      >
                        {event.macaddr || "—"}
                      </td>
                      {event.success ? (
                        <td className={styles.success}>Reconnected</td>
                      ) : (
                        <td className={styles.failure}>
                          Failed{event.error ? ` — ${event.error}` : ""}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {shown.length > EVENT_PREVIEW_LIMIT ? (
            <button
              type="button"
              className={`btn btn-ghost ${styles.more}`}
              aria-expanded={expanded}
              onClick={() => setExpandedView(expanded ? null : expandedKey)}
            >
              {expanded ? "Show fewer" : `Show all ${shown.length}`}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
