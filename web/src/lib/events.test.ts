import { describe, expect, test } from "bun:test";
import {
  describeTrigger,
  EVENT_PAGE_SIZE,
  eventLineKey,
  eventLineLabel,
  eventLines,
  eventPageUrl,
  isEventFilter,
  lineInspection,
} from "@/lib/events";
import { eventsResponse, parseEventsQuery } from "@/lib/events-pipeline";
import type { ReloginEvent } from "@/lib/types";

const time = Date.parse("2026-10-09T04:00:00.289Z");
const device = "192.0.2.11:8080";
const line = {
  device_ip: device,
  device_name: "交换机",
  tag: "wan | 1 & 外网",
};
const event: ReloginEvent = {
  ...line,
  id: "evt",
  trigger: "auto_disconnect",
  timestamp: new Date(time).toISOString(),
  success: false,
  macaddr: "",
  error: "upload failed",
};

describe("relogin event labels", () => {
  test("describes each poller cause and never invents one for old records", () => {
    expect(describeTrigger("auto_disconnect").label).toBe(
      "Fault-triggered relogin",
    );
    expect(describeTrigger("auto_disconnect", "zh", null).label).toBe(
      "自动异常重拨",
    );
    expect(describeTrigger("auto_disconnect", "zh", "disconnect").label).toBe(
      "线路断开",
    );
    expect(describeTrigger("auto_disconnect", "zh", "no_public_ip").label).toBe(
      "无公网 IP",
    );
    expect(describeTrigger("auto_disconnect", "en", "disconnect").label).toBe(
      "Disconnected",
    );
    expect(describeTrigger("auto_disconnect", "en", "no_public_ip").label).toBe(
      "No public IP",
    );
    expect(describeTrigger("daily_schedule", "en", "disconnect").label).toBe(
      "Daily",
    );
    expect(describeTrigger("manual", "en", "no_public_ip").label).toBe(
      "Manual",
    );
  });

  test("shows an unknown trigger as stored, never an inherited property", () => {
    expect(describeTrigger("startup")).toEqual({
      label: "startup",
      tone: "neutral",
    });
    expect(describeTrigger("constructor").label).toBe("constructor");
    expect(describeTrigger("").label).toBe("Unknown");
    expect(isEventFilter("constructor")).toBeFalse();
  });
});

describe("event selection", () => {
  test("keeps duplicate tags separate and explicitly labels the combined option", () => {
    const summary = {
      ...eventsResponse().summary,
      lines: [line.tag, "unique"],
      lineOptions: [
        line,
        { ...line, device_ip: "192.0.2.12" },
        { ...line, tag: "unique" },
      ],
    };
    const options = eventLines(summary, true);
    expect(options).toHaveLength(4);
    expect(new Set(options.map(eventLineKey)).size).toBe(4);
    expect(eventLineLabel(options[0], "zh")).toContain("192.0.2.11:8080");
    expect(eventLineLabel(options[1], "zh")).toContain("192.0.2.12");
    expect(eventLineLabel(options[3], "zh")).toBe(
      "跨设备同名汇总 · " + line.tag,
    );
    expect(eventLineLabel(options[3], "en")).toBe(
      "All devices with line " + line.tag,
    );
    expect(eventLines(summary, false)).toEqual([
      { tag: line.tag },
      { tag: "unique" },
    ]);
  });

  test("uses the main dashboard response for the unfiltered first page only", () => {
    expect(eventPageUrl(device, 24, { page: 1, filter: "all" })).toBeNull();
    for (const selection of [
      { page: 2, filter: "all" },
      { page: 1, filter: "all", asOf: time },
      { page: 1, filter: "failed" },
      { page: 1, filter: "all", line: { tag: line.tag } },
      { page: 1, filter: "all", bucket: time },
    ] as const) {
      const url = eventPageUrl(device, 24, selection);
      const params = new URLSearchParams(url!.split("?")[1]);
      expect(params.get("device")).toBe(device);
      expect(params.get("limit")).toBe(String(EVENT_PAGE_SIZE));
      expect(params.has("lineDevice")).toBeFalse();
      expect(parseEventsQuery(params, time + 1).ok).toBeTrue();
    }
  });

  test("round trips fleet IP, unicode tag, filter, bucket and fixed page window", () => {
    const url = eventPageUrl("all", 24, {
      line,
      filter: "failed",
      page: 2,
      asOf: time + 1,
      bucket: time - 289,
    });
    const params = new URLSearchParams(url!.split("?")[1]);
    const result = parseEventsQuery(params, time + 100);
    if (!result.ok) throw new Error(result.error);
    expect(result.value).toMatchObject({
      deviceIp: "all",
      lineDevice: device,
      line: line.tag,
      page: 2,
      limit: EVENT_PAGE_SIZE,
      filter: "failed",
      bucket: time - 289,
      startDate: new Date(time + 1 - 24 * 3_600_000),
    });
    const combined = eventPageUrl("all", 24, {
      filter: "all",
      page: 1,
      line: { tag: line.tag },
    });
    expect(combined).not.toContain("lineDevice");
  });
});

describe("inspect event line", () => {
  test("keeps the actual device, exact tag and original millisecond timestamp", () => {
    expect(lineInspection(event)).toEqual({ device, tag: line.tag, time });
  });

  test("skips unresolved identities, invalid times and unsupported tags", () => {
    for (const bad of [
      { device_ip: "" },
      { device_ip: "all" },
      { device_ip: "not-an-ip" },
      { tag: "" },
      { tag: " " },
      { tag: "line\n1" },
      { tag: "x".repeat(129) },
      { timestamp: "invalid" },
    ])
      expect(lineInspection({ ...event, ...bad })).toBeNull();
  });
});
