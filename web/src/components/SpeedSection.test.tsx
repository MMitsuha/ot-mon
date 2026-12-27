import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChartCursorProvider } from "@/components/ChartCursor";
import SpeedSection from "@/components/SpeedSection";
import { buildChart } from "@/lib/chart";
import { formatSpeed } from "@/lib/format";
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

function renderSpeed(unit: SpeedUnit, empty = false) {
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
      />
    </ChartCursorProvider>,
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
