import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { describeTrigger, filterEvents } from "@/lib/events";
import type { ReloginEvent } from "@/lib/types";

function event(trigger: string, success: boolean): ReloginEvent {
  return {
    id: `${trigger}-${success}`,
    timestamp: "2026-10-09T04:00:00.000Z",
    device_name: "test-device",
    tag: "line1",
    trigger,
    success,
    macaddr: "02:00:00:00:00:01",
    error: success ? null : "upload failed",
  };
}

const EVENTS = [
  event("auto_disconnect", true),
  event("daily_schedule", false),
  event("manual", true),
  event("daily_schedule", true),
];

describe("event rows", () => {
  test("uses the stable database id rather than the row position", () => {
    const source = readFileSync(
      new URL("../components/EventsSection.tsx", import.meta.url),
      "utf8",
    );

    expect(source).toContain("<TableRow key={event.id}>");
    expect(source).not.toContain("event.tag}-${index}");
  });
});

describe("filterEvents", () => {
  test("keeps every event for all, and only failures for failed", () => {
    expect(filterEvents(EVENTS, "all")).toEqual(EVENTS);
    expect(filterEvents(EVENTS, "failed")).toEqual([EVENTS[1]]);
  });

  test("filters by trigger", () => {
    expect(filterEvents(EVENTS, "daily_schedule")).toEqual([
      EVENTS[1],
      EVENTS[3],
    ]);
    expect(filterEvents(EVENTS, "manual")).toEqual([EVENTS[2]]);
  });
});

describe("describeTrigger", () => {
  test("labels the persisted triggers", () => {
    expect(describeTrigger("auto_disconnect")).toEqual({
      label: "Disconnect",
      tone: "accent",
    });
    expect(describeTrigger("daily_schedule").label).toBe("Daily");
    expect(describeTrigger("manual").label).toBe("Manual");
  });

  test("shows an unknown trigger as stored, never an inherited property", () => {
    expect(describeTrigger("startup")).toEqual({
      label: "startup",
      tone: "neutral",
    });
    expect(describeTrigger("constructor").label).toBe("constructor");
    expect(describeTrigger("").label).toBe("Unknown");
  });
});
