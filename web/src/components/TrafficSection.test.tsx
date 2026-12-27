import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TrafficReport } from "@/components/TrafficSection";
import { trafficBoundaries } from "@/lib/traffic";
import type { TrafficResponse } from "@/lib/types";

const emptyDays = trafficBoundaries(new Date(2026, 6, 10))
  .slice(0, -1)
  .map((start) => ({
    start,
    downBytes: 0,
    upBytes: 0,
    sampleCount: 0,
    partial: true,
  }));

test("shows all totals and a keyboard-readable daily value in both periods", () => {
  const data: TrafficResponse = {
    days: emptyDays
      .with(1, { ...emptyDays[1], upBytes: 3072, sampleCount: 1 })
      .with(29, {
        ...emptyDays[29],
        downBytes: 2048,
        upBytes: 1024,
        sampleCount: 1,
        partial: false,
      }),
    devices: [
      {
        device_ip: "10.0.0.1",
        device_name: "Alpha",
        uploads: { 7: 1024, 30: 1024 },
      },
      {
        device_ip: "10.0.0.2",
        device_name: "Beta",
        uploads: { 7: null, 30: 3072 },
      },
    ],
  };
  for (const period of [7, 30] as const) {
    const html = renderToStaticMarkup(
      <TrafficReport data={data} period={period} />,
    );
    for (const label of ["Today", "Yesterday", "Last 7 days", "Last 30 days"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('type="range"');
    expect(html).toContain(`max="${period - 1}"`);
    expect(html).toContain(
      'aria-valuetext="07/10 · Today so far · Download 2.0 KB · Upload 1.0 KB"',
    );
    expect(html).toContain("Hatching marks incomplete days");
    expect(html).toContain(`Upload share · ${period}D`);
    expect(html).toContain("Alpha");
    expect(html).toContain(period === 7 ? "100.0%" : "25.0%");
  }
});

test("a device without samples has no misleading totals, chart or share", () => {
  const html = renderToStaticMarkup(
    <TrafficReport data={{ days: emptyDays, devices: [] }} period={7} />,
  );
  expect(html).toContain("No traffic samples in the last 7 days");
  expect(html).not.toContain("0.0 KB");
  expect(html).not.toContain('type="range"');
  expect(html).not.toContain("Upload share");
  expect(html).not.toContain("Hatching");
});
