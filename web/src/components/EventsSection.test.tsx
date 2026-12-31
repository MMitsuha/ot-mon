import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { type Middleware, SWRConfig } from "swr";
import EventsSection from "@/components/EventsSection";
import { LocaleProvider } from "@/components/LocaleProvider";
import * as dashboard from "@/hooks/use-dashboard-data";
import { EVENT_PAGE_SIZE, eventPageUrl } from "@/lib/events";
import { eventsResponse } from "@/lib/events-pipeline";
import { formatDateTime } from "@/lib/format";
import { ApiRequestError } from "@/lib/http";
import { RELOGIN_EVENTS_LIMIT } from "@/lib/pipelines";
import type { ReloginEvent, ReloginEventsResponse } from "@/lib/types";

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

const latest = "2026-10-09T04:03:51.982Z";
const asOf = "2026-10-09T05:00:00.000Z";
const bucket = Date.parse("2026-10-09T04:00:00.000Z");
const device = "192.0.2.11";
const line = { device_ip: device, device_name: "Alpha", tag: "line1" };
const event: ReloginEvent = {
  ...line,
  id: "1",
  timestamp: latest,
  trigger: "auto_disconnect",
  reason: "no_public_ip",
  success: false,
  macaddr: "02:00:00:00:00:01",
  error: "device rejected upload",
};
const response: ReloginEventsResponse = {
  asOf,
  events: [event],
  rangeTotal: 1,
  truncated: false,
  markers: [],
  summary: {
    total: 1,
    succeeded: 0,
    failed: 1,
    automatic: 1,
    daily: 0,
    manual: 0,
    latest,
    busiest: { device: "Alpha", tag: "line1", count: 1 },
    lines: ["line1"],
    lineOptions: [line],
  },
};

test("shows range figures and only a bounded first page, with pages beyond 1000", () => {
  const total = RELOGIN_EVENTS_LIMIT + 2;
  const result: ReloginEventsResponse = {
    ...response,
    events: Array.from({ length: RELOGIN_EVENTS_LIMIT }, (_, index) => ({
      ...event,
      id: String(index),
      success: true,
      error: null,
    })),
    rangeTotal: total,
    truncated: true,
    summary: {
      ...response.summary,
      total,
      succeeded: total - 2,
      failed: 2,
      automatic: total,
      busiest: { device: "Alpha", tag: "line1", count: total },
    },
  };

  const html = renderToStaticMarkup(
    <EventsSection {...props} response={result} />,
  );
  expect(html).toContain(`${total} in the last 24H`);
  expect(html).toContain(`>${formatDateTime(Date.parse(latest))}</time>`);
  expect(html).toContain(`Alpha / line1 (${total})`);
  expect(html).toContain('aria-label="Filter events by line"');
  expect(html).toMatch(/<dt>Failed<\/dt><dd[^>]*>2<\/dd>/);
  expect(html).toContain("Page 1 of 101");
  expect(html).toContain("Next");
  expect(html).not.toContain("Table limited");
  expect(html.match(/>Uploaded<\/span>/g)).toHaveLength(EVENT_PAGE_SIZE);
  expect(html).not.toContain("Reconnected");
});

test("shows the device, line and result outside the mobile disclosure even on a single device", () => {
  for (const allDevices of [true, false]) {
    const html = renderToStaticMarkup(
      <EventsSection
        {...props}
        device={allDevices ? "all" : device}
        allDevices={allDevices}
        response={response}
        onInspectLine={() => {}}
      />,
    );
    const body = html.split("<tbody")[1];
    const disclosure = body.match(/<details[^>]*>[\s\S]*?<\/details>/)?.[0];
    expect(disclosure).toContain("Event details");
    expect(disclosure).toContain(event.macaddr);
    expect(disclosure).toContain(event.error!);
    const visible = body.replace(disclosure!, "");
    expect(visible).toContain("Alpha");
    expect(visible).toContain("line1");
    expect(visible).toContain(device);
    expect(visible).toContain(formatDateTime(Date.parse(latest)));
    expect(visible).toContain("Failed");
    expect(visible).toContain("No public IP");
    expect(visible).toContain('aria-label="Check Alpha / line1 after ');
    expect(visible).toContain("max-lg:grid");
    expect(visible).not.toContain("min-w-[780px]");
  }
});

test("keeps long names and details safe, and only offers jumps with an exact identity", () => {
  const long = "长名称".repeat(44) + "<script>";
  const unsafe = { ...event, device_name: long, error: long, device_ip: "" };
  const render = (dimmed: boolean, row: ReloginEvent) =>
    renderToStaticMarkup(
      <EventsSection
        {...props}
        dimmed={dimmed}
        response={{ ...response, events: [row] }}
        onInspectLine={() => {}}
      />,
    );
  const html = render(false, unsafe);
  expect(html).toContain("wrap-anywhere");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain('aria-label="Check ');
  expect(render(true, event)).not.toContain('aria-label="Check ');
  expect(render(false, { ...event, tag: " " })).not.toContain(
    'aria-label="Check ',
  );
});

function renderBucket(data?: ReloginEventsResponse) {
  const key = eventPageUrl("all", 24, {
    filter: "all",
    bucket,
    page: 1,
    asOf: Date.parse(asOf),
  })!;
  return renderToStaticMarkup(
    <SWRConfig value={{ fallback: data ? { [key]: data } : {} }}>
      <LocaleProvider initialLocale="zh">
        <EventsSection
          {...props}
          response={{
            ...response,
            events: [{ ...event, tag: "other-bucket" }],
          }}
          focusBucket={{ time: bucket, request: 7 }}
          onInspectLine={() => {}}
        />
      </LocaleProvider>
    </SWRConfig>,
  );
}

test("requests a chart bucket, keeps the full count separate and uses the matching summary", () => {
  const html = renderBucket({ ...response, rangeTotal: 1103 });
  expect(html).toContain("筛选命中 1 次 · 近 24 小时 共 1103 次");
  expect(html).toContain("图表时段");
  expect(html).toContain(formatDateTime(bucket));
  expect(html).toContain(formatDateTime(bucket + 300_000));
  expect(html).toContain("清除时段筛选");
  expect(html).toContain("无公网 IP");
  expect(html).toContain("查看 Alpha / line1");
  expect(html).not.toContain("other-bucket");
  expect(html).not.toContain("下一页");
});

test("a focused bucket never silently falls back to all events while waiting or empty", () => {
  const pending = renderBucket();
  expect(pending).not.toContain("other-bucket");
  expect(pending).toContain("清除时段筛选");
  const empty = renderBucket({ ...eventsResponse(), rangeTotal: 53 });
  expect(empty).toContain("筛选命中 0 次 · 近 24 小时 共 53 次");
  expect(empty).toContain("没有符合该筛选条件的事件");
  expect(empty).not.toContain("other-bucket");
});

test("distinguishes first load, no events, dry and disabled devices", () => {
  const render = (
    result?: ReloginEventsResponse,
    dry = false,
    disable = false,
  ) =>
    renderToStaticMarkup(
      <EventsSection
        {...props}
        response={result}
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

test("routes an expired secondary query to the shared login handler and keeps retry available", () => {
  const failure = new ApiRequestError(
    "/api/relogin-events",
    401,
    "Unauthorized",
  );
  const fail: Middleware = (next) => (key, fetcher, config) => {
    const result = next(key, fetcher, config);
    return {
      ...result,
      error: failure as typeof result.error,
      isLoading: false,
    };
  };
  const redirect = spyOn(dashboard, "useLoginRedirect").mockImplementation(
    () => {},
  );
  try {
    const html = renderToStaticMarkup(
      <SWRConfig value={{ use: [fail] }}>
        <EventsSection
          {...props}
          response={response}
          focusBucket={{ time: bucket, request: 4 }}
        />
      </SWRConfig>,
    );
    expect(redirect).toHaveBeenCalledWith([failure]);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Retry");
    expect(html).not.toContain("No relogins");
  } finally {
    redirect.mockRestore();
  }
});

test("keeps stable event keys on refresh", () => {
  const source = readFileSync(
    new URL("./EventsSection.tsx", import.meta.url),
    "utf8",
  );
  expect(source).toContain("key={event.id}");
});
