import { expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChartCursorProvider } from "@/components/ChartCursor";
import { LocaleProvider } from "@/components/LocaleProvider";
import SpeedSection from "@/components/SpeedSection";
import { chartReadout } from "@/components/TimeChart";
import { buildChart } from "@/lib/chart";
import { speedAnnotations } from "@/lib/chart-speed";
import { formatClock, formatDateTime, formatSpeed } from "@/lib/format";
import { getMessages, type Locale } from "@/lib/i18n";
import type { SpeedUnit } from "@/lib/speed-unit";
import type { SpeedDataPoint, SpeedSummary } from "@/lib/types";

const point: SpeedDataPoint = {
  timestamp: "2026-04-02T12:00:00Z",
  totalDownSpeed: 1_000_000,
  totalUpSpeed: 125_000,
  connectedLine: 1,
  totalLine: 2,
};
const summary: SpeedSummary = {
  down: { average: 750_000, peak: 4_000_000, p95: 2_000_000, bytes: 2 ** 30 },
  up: { average: 125_000, peak: 500_000, p95: 375_000, bytes: 2 ** 28 },
  onlineRate: 50,
  coverage: 80,
  latest: point,
  lastSample: point.timestamp,
  reporting: [],
  coverageByDevice: [],
};

function renderSpeed(
  unit: SpeedUnit,
  empty = false,
  props: Partial<ComponentProps<typeof SpeedSection>> = {},
  locale: Locale = "en",
) {
  const points = empty ? [] : [point];
  const model = buildChart({
    points,
    time: (p) => Date.parse(p.timestamp),
    series: [
      {
        label: "Download",
        tone: "ink",
        value: (p) => p.totalDownSpeed,
        average: summary.down.average,
      },
    ],
    now: Date.parse(point.timestamp),
    hours: 1,
    format: (value) => formatSpeed(value, unit),
  });
  return renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <ChartCursorProvider>
        <SpeedSection
          model={model}
          points={points}
          summary={empty ? undefined : summary}
          markers={
            empty ? [] : [{ timestamp: point.timestamp, count: 1, failed: 0 }]
          }
          unit={unit}
          hours={1}
          context="Test · 1H"
          download="–"
          upload="–"
          dimmed={false}
          loading={false}
          onUnitChange={() => {}}
          onHoursChange={() => {}}
          {...props}
        />
      </ChartCursorProvider>
    </LocaleProvider>,
  );
}

test("speed references and statistics use the selected unit, totals stay in bytes", () => {
  const bits = renderSpeed("bits");
  expect(bits).toContain('aria-label="Speed overlays"');
  expect(bits).toContain("Range average");
  expect(bits).toContain("Relogins");
  expect(bits).toContain(
    "Use the arrow keys to read individual samples and markers",
  );
  expect(bits).toContain(`data-chart-time="${Date.parse(point.timestamp)}"`);
  expect(bits).toContain('aria-live="polite"');
  expect(bits).toContain('aria-haspopup="dialog"');
  expect(bits).toContain("max-sm:size-11");
  expect(bits).not.toContain("text-[10.5px]");
  expect(bits).toContain("Avg 6.0 Mbps");
  expect(bits).toContain(">6.0 Mbps<");
  expect(bits).toContain(">32.0 Mbps<");
  expect(bits).toContain(">16.0 Mbps<");
  expect(bits).toContain(">3.0 Mbps<");
  expect(bits).toContain(">1.0 GB<");
  expect(bits).toContain(">256.0 MB<");

  const bytes = renderSpeed("bytes");
  expect(bytes).toContain("Avg 732.4 KB/s");
  expect(bytes).toContain(">732.4 KB/s<");
  expect(bytes).toContain(">1.0 GB<");
});

test("an empty range has no made-up statistics or keyboard samples", () => {
  const html = renderSpeed("bytes", true);
  expect(html).toContain("No samples in this range");
  expect(html).not.toContain("range statistics");
  expect(html).not.toContain("Use the arrow keys");
});

test("distinguishes loading, failed reads, failed refreshes and successful emptiness", () => {
  const loading = renderSpeed("bytes", true, { loading: true });
  expect(loading).toContain("Loading samples");
  expect(loading).not.toContain("No samples");
  const retry = { error: true, onRetry: () => {} };
  const failed = renderSpeed("bytes", true, retry);
  expect(failed).toContain('role="alert"');
  expect(failed).toContain("Could not load Speed data");
  expect(failed).toContain('aria-label="Retry loading Speed"');
  expect(failed).not.toContain("No samples");
  expect(failed).not.toContain("poller");
  const stale = renderSpeed("bytes", false, retry);
  expect(stale).toContain("Could not refresh Speed");
  expect(stale).toContain("Showing the last available data");
  expect(stale).toContain("range statistics");
  expect(stale).toContain("chart-ink-in");
  const retrying = renderSpeed(
    "bytes",
    true,
    { ...retry, loading: true },
    "zh",
  );
  expect(retrying).toContain("无法加载速率数据");
  expect(retrying).toContain("正在重试");
  expect(retrying).toContain('aria-label="重试加载速率数据"');
  expect(retrying).not.toContain("无采样");
  const empty = renderSpeed("bytes", true, {}, "zh");
  expect(empty).toContain("该时段无采样");
  expect(empty).not.toContain("轮询器");
});

test("relogin markers keep a keyboard action even without speed samples", () => {
  const end = Date.parse(point.timestamp);
  const markers = [
    { timestamp: point.timestamp, count: 2, failed: 1 },
    { timestamp: new Date(end - 60_000).toISOString(), count: 1, failed: 0 },
  ];
  const props = { markers, onInspectBucket: () => {} };
  for (const error of [false, true]) {
    const html = renderSpeed("bytes", true, { ...props, error }, "zh");
    expect(html).toContain("用左右方向键选择重拨时段");
    expect(html).toContain("含失败记录");
    expect(html.match(/<button[^>]+data-chart-time=/g)).toHaveLength(2);
    expect(html).toContain(`data-chart-time="${end}" tabindex="0"`);
    expect(html).toContain(`data-chart-time="${end - 60_000}" tabindex="-1"`);
    expect(html).not.toContain("chart-ink-in");
    expect(html).toContain(error ? "无法加载速率数据" : "该时段无采样");
  }
  const held = renderSpeed("bytes", false, { ...props, dimmed: true });
  expect(held).not.toContain("View relogins");
});

test("the readout names a whole interval, retaining individual missing and idle values", () => {
  const start = new Date(2026, 3, 2, 12).getTime();
  const withTime = { ...point, timestamp: new Date(start).toISOString() };
  for (const locale of ["zh", "en"] as const) {
    const messages = getMessages(locale);
    const model = buildChart({
      points: [withTime],
      time: () => start,
      hours: 24,
      now: start + 5 * 60_000,
      series: [
        { label: messages.common.download, tone: "ink", value: () => null },
        { label: messages.common.upload, tone: "accent", value: () => 0 },
      ],
      format: (value) => formatSpeed(value, "bits"),
    });
    const { details } = speedAnnotations(model, [withTime], [], locale);
    const { heading, rows } = chartReadout(
      model,
      { time: start, x: model.samples[0].x, sample: model.samples[0] },
      details,
      messages,
    );
    expect(heading).toBe(
      `${formatDateTime(start)} – ${formatClock(model.end)}`,
    );
    expect(rows.map((row) => row.value)).toEqual([
      messages.common.noSample,
      "0.0 Kbps",
      "1 / 2",
      "0",
    ]);
    expect(messages.speed.bucketNote).toContain(
      locale === "zh" ? "末次采样" : "Last line count",
    );
  }
});
