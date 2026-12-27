import { describe, expect, test } from "bun:test";
import {
  buildDiskCharts,
  buildDiskView,
  DEFAULT_DISK_SERIES,
  DISK_CHARTS,
  type DiskSeriesKey,
} from "@/lib/disk-charts";
import type { DiskDataPoint } from "@/lib/types";

const MINUTE = 60_000;
const NOW = new Date(2026, 9, 9, 14, 20).getTime();
const RANGE = { hours: 1, now: NOW };

/** One sample a minute over the last hour, ending at NOW. */
function samples(overrides: Partial<DiskDataPoint> = {}): DiskDataPoint[] {
  return Array.from({ length: 60 }, (_, index) => ({
    timestamp: new Date(NOW - (59 - index) * MINUTE).toISOString(),
    sn: "WD-WX31A90",
    total: 4000,
    used: 1000,
    rkbs: 2048,
    wkbs: 512,
    rAwait: 4,
    wAwait: 2,
    svctm: 1,
    util: 30,
    ...overrides,
  }));
}

function charts(shown: DiskSeriesKey[], overrides?: Partial<DiskDataPoint>) {
  return buildDiskCharts(samples(overrides), new Set(shown), RANGE);
}

const ticks = (shown: DiskSeriesKey[], overrides?: Partial<DiskDataPoint>) =>
  charts(shown, overrides)[0].model.yTicks.map((tick) => tick.label);

describe("buildDiskCharts", () => {
  test("charts read and write throughput by default", () => {
    const result = buildDiskCharts(samples(), DEFAULT_DISK_SERIES, RANGE);
    expect(result.map((chart) => chart.key)).toEqual(["throughput"]);
    expect(result[0].model.series.map((series) => series.label)).toEqual([
      "Read",
      "Write",
    ]);
  });

  test("gives each unit with a shown series a chart of its own", () => {
    const result = charts(["space", "svctm", "write", "rAwait"]);
    expect(
      result.map((chart) => [
        chart.title,
        chart.model.series.map((series) => series.label),
      ]),
    ).toEqual([
      ["Throughput", ["Write"]],
      ["Latency", ["R await", "Svctm"]],
      ["Utilization", ["Space"]],
    ]);
  });

  test("orders every chart's series accent, ink, blue", () => {
    expect(
      DISK_CHARTS.map((chart) => chart.series.map((series) => series.tone)),
    ).toEqual([
      ["accent", "ink"],
      ["accent", "ink", "blue"],
      ["accent", "ink"],
    ]);
  });

  test("draws nothing when every series is hidden", () => {
    expect(charts([])).toEqual([]);
  });

  test("rescales a chart to the series left in it", () => {
    expect(ticks(["read", "write"]).at(-1)).toBe("2.4 MB/s");
    expect(ticks(["write"]).at(-1)).toBe("600 KB/s");
  });

  test("plots used space as a percentage of a fixed scale", () => {
    const [chart] = charts(["space"]);
    expect(chart.model.samples[0].values).toEqual([25]);
    expect(chart.model.yTicks.map((tick) => tick.label)).toEqual([
      "25%",
      "50%",
      "75%",
      "100%",
    ]);
  });

  test("lets summed fleet utilization exceed a fixed 100% scale", () => {
    const [chart] = buildDiskCharts(samples({ util: 250 }), new Set(["util"]), {
      ...RANGE,
      allDevices: true,
    });
    expect(chart.model.samples[0].values).toEqual([250]);
    expect(
      Number(chart.model.yTicks.at(-1)?.label.replace("%", "")),
    ).toBeGreaterThan(100);
  });

  test("labels latency ticks as precisely as they need", () => {
    expect(ticks(["rAwait"], { rAwait: 0.3 })).toEqual([
      "0.1ms",
      "0.2ms",
      "0.3ms",
      "0.4ms",
    ]);
    expect(ticks(["rAwait"], { rAwait: 5 })).toEqual([
      "1.5ms",
      "3ms",
      "4.5ms",
      "6ms",
    ]);
    expect(ticks(["rAwait"], { rAwait: 1500 })).toEqual([
      "500ms",
      "1s",
      "1.5s",
      "2s",
    ]);
  });
});

describe("buildDiskView", () => {
  test("missing IO is unavailable while measured idle disks still show zero", () => {
    const idle = { average: 0, peak: 0, p95: 0 };
    const disk = buildDiskView(
      {
        sn: "A",
        diskType: "",
        total: 100,
        data: samples({ rkbs: null, wkbs: 0 }),
        stats: {
          rkbs: null,
          wkbs: idle,
          rAwait: null,
          wAwait: null,
          svctm: null,
          util: null,
        },
      },
      DEFAULT_DISK_SERIES,
      RANGE,
    );
    expect(disk.metrics[0].value).toBe("—");
    expect(disk.metrics[1].value).toBe("0 KB/s");
    expect(disk.charts[0].model.series[0].average).toBeNull();
  });

  test("uses original readings for summaries even when a bucket hides the peak", () => {
    const measurement = { average: 25, peak: 70, p95: 51 };
    const disk = buildDiskView(
      {
        sn: "A",
        diskType: "",
        total: 100,
        data: samples(),
        stats: {
          rkbs: measurement,
          wkbs: measurement,
          rAwait: measurement,
          wAwait: measurement,
          svctm: measurement,
          util: measurement,
        },
      },
      DEFAULT_DISK_SERIES,
      RANGE,
    );
    expect(disk.metrics[0]).toEqual({
      label: "Read avg",
      value: "25 KB/s",
      peak: "70 KB/s",
    });
    expect(disk.metrics.at(-1)).toMatchObject({
      value: "25.0%",
      peak: "70.0%",
      p95: "51.0%",
    });
    expect(disk.charts[0].model.series[0].average).toBe(25);
  });

  test("summarizes all IO even when hidden and uses the latest capacity", () => {
    const data = [
      samples({ rkbs: 0, used: 512 })[0],
      samples({ rkbs: 2048, used: 1024, total: 4096 })[1],
    ];
    const disk = buildDiskView(
      { sn: data[0].sn, diskType: "ssd", total: 0, data },
      new Set(),
      RANGE,
    );
    expect(disk.type).toBe("SSD");
    expect(disk.capacity).toBe("1.0 KB of 4.0 KB");
    expect(disk.percent).toBe(25);
    expect(disk.charts).toEqual([]);
    expect(disk.metrics).toEqual([
      { label: "Read avg", value: "1.0 MB/s" },
      { label: "Write avg", value: "512 KB/s" },
      { label: "R await", value: "4.0ms" },
      { label: "W await", value: "2.0ms" },
      { label: "Svctm", value: "1.0ms" },
      { label: "Util", value: "30.0%" },
    ]);
  });
});
