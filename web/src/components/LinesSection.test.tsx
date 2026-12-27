import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import LinesSection, { LineTable } from "@/components/LinesSection";
import LineTimeline from "@/components/LineTimeline";
import { ALL_DEVICES } from "@/lib/all-devices";
import { formatDateTime } from "@/lib/format";
import type { LineSummary } from "@/lib/types";

const props = { device: "192.0.2.1", unit: "bits", hours: 720 } as const;
const asOf = "2026-10-09T14:00:00.000Z";
const line: LineSummary = {
  tag: "line1",
  status: null,
  lastSeen: "2026-10-08T03:00:00.000Z",
  down: null,
  up: null,
  share: null,
  onlineRate: null,
  coverage: 12.5,
  relogins: 2,
  lastRelogin: asOf,
  downBytes: 0,
  upBytes: 0,
  avgDown: 0,
  avgUp: 0,
  peakDown: 0,
  peakUp: 0,
};

test("omits the line requests and cards without a single device", () => {
  for (const device of ["", ALL_DEVICES]) {
    expect(
      renderToStaticMarkup(<LinesSection {...props} device={device} />),
    ).toBe("");
  }
});

test("a collapsed line shows its last sighting and coverage without inventing current readings", () => {
  const html = renderToStaticMarkup(<LineTable {...props} lines={[line]} />);
  expect(html.match(/scope="col"/g)).toHaveLength(7);
  expect(html).toContain('aria-sort="ascending"');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("Missing");
  expect(html).toContain(formatDateTime(Date.parse(line.lastSeen!)));
  expect(html).toContain("12.5%");
  expect(html.match(/>—</g)).toHaveLength(4);
  expect(html).not.toContain("Kbps");
  expect(html).not.toContain("Loading line history");
});

test("30 days of mixed samples and events use a bounded number of SVG paths per line", () => {
  const buckets = Array.from({ length: 720 }, (_, i) => ({
    timestamp: new Date(Date.parse(asOf) - (i + 1) * 3_600_000).toISOString(),
    samples: 60,
    connected: 57,
    connecting: 1,
    offline: 1,
    missing: 1,
    relogins: 2,
  }));
  const data = { asOf, lines: [line], timeline: [{ tag: line.tag, buckets }] };
  const html = renderToStaticMarkup(<LineTimeline data={data} hours={720} />);
  expect(html.match(/<path\b/g)).toHaveLength(5);
  expect(html).toContain("chart-gap-pattern");
  expect(html).toContain('tabindex="0"');
  expect(html).toContain("arrow keys");
});
