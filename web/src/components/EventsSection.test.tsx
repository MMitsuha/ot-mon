import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import EventsSection from "@/components/EventsSection";
import { EVENT_PREVIEW_LIMIT } from "@/lib/events";
import { eventsResponse } from "@/lib/events-pipeline";
import { formatDateTime } from "@/lib/format";
import { RELOGIN_EVENTS_LIMIT } from "@/lib/pipelines";
import type { ReloginEventsResponse } from "@/lib/types";

const props = {
  device: "all",
  hours: 24,
  view: "all|24",
  rangeLabel: "24H",
  allDevices: true,
  dry: false,
  disable: false,
  dimmed: false,
} as const;

test("shows full-range figures alongside a collapsed, capped list of uploads", () => {
  const latest = "2026-10-09T04:00:00.000Z";
  const response: ReloginEventsResponse = {
    events: Array.from({ length: RELOGIN_EVENTS_LIMIT }, (_, index) => ({
      id: String(index),
      timestamp: latest,
      device_name: "Alpha",
      tag: "line1",
      trigger: "daily_schedule",
      success: true,
      macaddr: "",
      error: null,
    })),
    truncated: true,
    markers: [],
    summary: {
      total: RELOGIN_EVENTS_LIMIT + 2,
      succeeded: RELOGIN_EVENTS_LIMIT,
      failed: 2,
      automatic: 1,
      daily: RELOGIN_EVENTS_LIMIT,
      manual: 1,
      latest,
      busiest: { device: "Alpha", tag: "line1", count: RELOGIN_EVENTS_LIMIT },
      lines: ["line1", "line2"],
    },
  };

  const html = renderToStaticMarkup(
    <EventsSection {...props} response={response} />,
  );
  expect(html).toContain(`${response.summary.total} in the last 24H`);
  expect(html).toContain(`>${formatDateTime(Date.parse(latest))}</time>`);
  expect(html).toContain(`Alpha / line1 (${RELOGIN_EVENTS_LIMIT})`);
  expect(html).toContain(`Table limited to the latest ${RELOGIN_EVENTS_LIMIT}`);
  expect(html).toContain('aria-label="Filter events by line"');
  expect(html).toMatch(/<dt>Failed<\/dt><dd[^>]*>2<\/dd>/);
  expect(html).toContain(`Show all ${RELOGIN_EVENTS_LIMIT}`);
  expect(html.match(/>Uploaded<\/span>/g)).toHaveLength(EVENT_PREVIEW_LIMIT);
  expect(html).not.toContain("Reconnected");
});

test("distinguishes loading, no events, dry and disabled devices", () => {
  const render = (
    response?: ReloginEventsResponse,
    dry = false,
    disable = false,
  ) =>
    renderToStaticMarkup(
      <EventsSection
        {...props}
        response={response}
        dry={dry}
        disable={disable}
        allDevices={false}
      />,
    );
  const empty = eventsResponse();
  expect(render()).not.toContain("No relogins");
  expect(render(empty)).toContain("No relogins recorded in the last 24H");
  expect(render(empty, true)).toContain("dry mode");
  expect(render(empty, true, true)).toContain("disabled");
  expect(render(empty)).not.toContain("Filter events by line");
});
