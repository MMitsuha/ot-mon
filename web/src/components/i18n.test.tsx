import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChartCursorProvider } from "@/components/ChartCursor";
import DeviceHeader from "@/components/DeviceHeader";
import DisksSection from "@/components/DisksSection";
import ErrorBanner from "@/components/ErrorBanner";
import EventsSection from "@/components/EventsSection";
import { LineTable } from "@/components/LinesSection";
import LineTimeline from "@/components/LineTimeline";
import { LocaleProvider } from "@/components/LocaleProvider";
import SpeedSection from "@/components/SpeedSection";
import StatFigures from "@/components/StatFigures";
import TopNav from "@/components/TopNav";
import { TrafficReport } from "@/components/TrafficSection";
import UsageSections from "@/components/UsageSections";
import { ALL_DEVICES } from "@/lib/all-devices";
import { buildChart } from "@/lib/chart";
import { buildDiskView, DEFAULT_DISK_SERIES } from "@/lib/disk-charts";
import { eventsResponse } from "@/lib/events-pipeline";
import { formatSpeed } from "@/lib/format";
import { overviewFigures } from "@/lib/overview";
import { trafficBoundaries } from "@/lib/traffic";
import type {
  DeviceInfo,
  LineSummary,
  ReloginEventsResponse,
  SpeedDataPoint,
  SpeedSummary,
} from "@/lib/types";

function renderZh(node: React.ReactNode) {
  return renderToStaticMarkup(
    <LocaleProvider initialLocale="zh">{node}</LocaleProvider>,
  );
}

describe("Chinese UI rendering", () => {
  test("renders TopNav and DeviceHeader with Chinese labels and language switcher", () => {
    const devices: DeviceInfo[] = [
      { device_ip: "192.168.1.101", device_name: "设备1", dry: true, disable: false },
      { device_ip: "192.168.1.102", device_name: "设备2", dry: false, disable: true },
    ];
    const navHtml = renderZh(
      <TopNav
        devices={devices}
        deviceIp={ALL_DEVICES}
        hours={24}
        onSelectDevice={() => {}}
        canSignOut
      />,
    );
    expect(navHtml).toContain('aria-label="仪表盘"');
    expect(navHtml).toContain("全部设备");
    expect(navHtml).toContain("已禁用");
    expect(navHtml).toContain('aria-label="语言"');
    expect(navHtml).toContain("中文");
    expect(navHtml).toContain('aria-label="切换深色模式"');
    expect(navHtml).toContain("退出");

    const headerHtml = renderZh(
      <DeviceHeader
        deviceIp="192.168.1.101"
        deviceName="设备1"
        dry
        disable={false}
        details={["最近采样 10/09 14:20"]}
        loading
        hours={24}
        onHoursChange={() => {}}
      />,
    );
    expect(headerHtml).toContain("192.168.1.101");
    expect(headerHtml).toContain("仅采样 · 不重拨");
    expect(headerHtml).toContain("加载中…");
    expect(headerHtml).toContain("管理");
    expect(headerHtml).toContain('aria-label="时间范围"');
  });

  test("renders ErrorBanner, StatFigures, SpeedSection, and UsageSections in Chinese", () => {
    const bannerHtml = renderZh(
      <ErrorBanner
        detail="无法连接到 /api/speed。尚未加载任何数据。"
        retrying={false}
        onRetry={() => {}}
      />,
    );
    expect(bannerHtml).toContain("无法刷新仪表盘。");
    expect(bannerHtml).toContain("重试");

    const point: SpeedDataPoint = {
      timestamp: "2026-04-02T12:00:00Z",
      totalDownSpeed: 1_000_000,
      totalUpSpeed: 125_000,
      connectedLine: 7,
      totalLine: 8,
    };
    const summary: SpeedSummary = {
      down: { average: 750_000, peak: 4_000_000, p95: 2_000_000, bytes: 2 ** 30 },
      up: { average: 125_000, peak: 500_000, p95: 375_000, bytes: 2 ** 28 },
      onlineRate: 87.5,
      coverage: 95,
      latest: point,
      lastSample: point.timestamp,
      reporting: [],
      coverageByDevice: [],
    };
    const figuresHtml = renderZh(
      <StatFigures
        figures={overviewFigures(summary, undefined, "bytes", "zh")}
        dimmed={false}
      />,
    );
    expect(figuresHtml).toContain('aria-label="当前指标"');
    expect(figuresHtml).toContain("下载");
    expect(figuresHtml).toContain("上传");
    expect(figuresHtml).toContain("线路");
    expect(figuresHtml).toContain("1 条未连接");

    const model = buildChart({
      points: [point],
      time: (p) => Date.parse(p.timestamp),
      averageLabelPrefix: "均值",
      series: [
        {
          label: "下载",
          tone: "ink",
          value: (p) => p.totalDownSpeed,
          average: summary.down.average,
        },
      ],
      now: Date.parse(point.timestamp),
      hours: 1,
      format: (v) => formatSpeed(v, "bits"),
    });
    const speedHtml = renderZh(
      <ChartCursorProvider>
        <SpeedSection
          model={model}
          points={[point]}
          summary={summary}
          markers={[{ timestamp: point.timestamp, count: 1, failed: 0 }]}
          unit="bits"
          hours={1}
          context="设备1 · 1H"
          download="8.0 Mbps"
          upload="1.0 Mbps"
          dimmed={false}
          loading={false}
          onUnitChange={() => {}}
          onHoursChange={() => {}}
        />
      </ChartCursorProvider>,
    );
    expect(speedHtml).toContain(">速率<");
    expect(speedHtml).toContain("时段均值");
    expect(speedHtml).toContain("重拨");
    expect(speedHtml).toContain("下载时段统计");
    expect(speedHtml).toContain("均值 6.0 Mbps");
    expect(speedHtml).toContain('aria-label="全屏"');

    const emptyModel = buildChart({
      points: [],
      time: () => 0,
      series: [],
      now: Date.parse(point.timestamp),
      hours: 1,
      format: String,
    });
    const usageHtml = renderZh(
      <UsageSections
        cpuModel={emptyModel}
        memoryModel={emptyModel}
        stats={{
          cpuUsage: { average: 20, peak: 50, p95: 45 },
          memUsed: { average: 1024 ** 3, peak: 2 * 1024 ** 3, p95: 1024 ** 3 },
        }}
        allDevices
        memory={{ used: "1.0 GB", total: "4.0 GB", percent: 25 }}
        loading={false}
        dimmed={false}
      />,
    );
    expect(usageHtml).toContain("CPU 使用率");
    expect(usageHtml).toContain("内存使用");
    expect(usageHtml).toContain("汇总 · 均值 20.0% · 峰值 50.0% · P95 45.0%");
    expect(usageHtml).toContain("该时段无采样");
  });

  test("renders TrafficReport, Lines, DisksSection, and EventsSection in Chinese", () => {
    const emptyDays = trafficBoundaries(new Date(2026, 6, 10))
      .slice(0, -1)
      .map((start) => ({
        start,
        downBytes: 0,
        upBytes: 0,
        sampleCount: 0,
        partial: true,
      }));
    const trafficHtml = renderZh(
      <TrafficReport
        data={{
          days: emptyDays.with(29, {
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
          ],
        }}
        period={7}
      />,
    );
    expect(trafficHtml).toContain("今日");
    expect(trafficHtml).toContain("昨日");
    expect(trafficHtml).toContain("近 7 天");
    expect(trafficHtml).toContain("近 30 天");
    expect(trafficHtml).toContain("今日至今");
    expect(trafficHtml).toContain("上传占比 · 近 7 天");
    expect(trafficHtml).toContain("按本地日期基于采样速率估算");

    const asOf = "2026-10-09T14:00:00.000Z";
    const line: LineSummary = {
      tag: "line1",
      status: "connected",
      lastSeen: asOf,
      down: 1024,
      up: 2048,
      share: 50,
      onlineRate: 99,
      coverage: 100,
      relogins: 1,
      lastRelogin: asOf,
      downBytes: 1024,
      upBytes: 2048,
      avgDown: 1024,
      avgUp: 2048,
      peakDown: 1024,
      peakUp: 2048,
    };
    const lineTableHtml = renderZh(
      <LineTable device="192.0.2.1" hours={24} unit="bytes" lines={[line]} />,
    );
    expect(lineTableHtml).toContain("上传占比");
    expect(lineTableHtml).toContain("在线率");
    expect(lineTableHtml).toContain("重拨次数");
    expect(lineTableHtml).toContain("已连接");
    expect(lineTableHtml).toContain("覆盖率 100.0%");

    const timelineHtml = renderZh(
      <LineTimeline
        data={{ asOf, lines: [line], timeline: [{ tag: "line1", buckets: [] }] }}
        hours={24}
      />,
    );
    expect(timelineHtml).toContain("线路时间线");
    expect(timelineHtml).toContain("使用方向键在各线路和时间点间移动。");

    const now = Date.parse(asOf);
    const disk = buildDiskView(
      {
        sn: "NVME-0",
        diskType: "nvme",
        total: 4096,
        data: [
          {
            timestamp: asOf,
            sn: "NVME-0",
            total: 4096,
            used: 1024,
            rkbs: 1024,
            wkbs: 512,
            rAwait: 1,
            wAwait: 1,
            svctm: 0.5,
            util: 10,
          },
        ],
      },
      DEFAULT_DISK_SERIES,
      { hours: 24, now },
      "zh",
    );
    const disksHtml = renderZh(
      <DisksSection
        disks={[disk]}
        shown={DEFAULT_DISK_SERIES}
        onToggle={() => {}}
        allDevices={false}
        dimmed={false}
      />,
    );
    expect(disksHtml).toContain("磁盘");
    expect(disksHtml).toContain("1 块磁盘");
    expect(disksHtml).toContain("吞吐");
    expect(disksHtml).toContain("延迟");
    expect(disksHtml).toContain("利用率");
    expect(disksHtml).toContain("平均读取");
    expect(disksHtml).toContain("1.0 KB / 4.0 KB");

    const eventsResp: ReloginEventsResponse = {
      events: [
        {
          id: "evt-1",
          timestamp: asOf,
          device_ip: "192.0.2.11",
          device_name: "设备1",
          tag: "line1",
          trigger: "auto_disconnect",
          success: true,
          macaddr: "02:00:00:00:00:01",
          error: null,
        },
      ],
      truncated: false,
      rangeTotal: 1,
      markers: [],
      summary: {
        total: 1,
        succeeded: 1,
        failed: 0,
        automatic: 1,
        daily: 0,
        manual: 0,
        latest: asOf,
        busiest: { device: "设备1", tag: "line1", count: 1 },
        lines: ["line1"],
        lineOptions: [{ device_ip: "192.0.2.11", device_name: "设备1", tag: "line1" }],
      },
    };
    const eventsHtml = renderZh(
      <EventsSection
        device="all"
        hours={24}
        view="all|24"
        rangeLabel="24H"
        allDevices
        dry={false}
        disable={false}
        dimmed={false}
        response={eventsResp}
      />,
    );
    expect(eventsHtml).toContain("重拨事件");
    expect(eventsHtml).toContain("近 24 小时 共 1 次");
    expect(eventsHtml).toContain("最频繁线路");
    expect(eventsHtml).toContain("触发方式");
    expect(eventsHtml).toContain("自动异常重拨");
    expect(eventsHtml).toContain("已上传");

    const emptyDryHtml = renderZh(
      <EventsSection
        device="192.168.1.101"
        hours={24}
        view="192.168.1.101|24"
        rangeLabel="24H"
        allDevices={false}
        dry
        disable={false}
        dimmed={false}
        response={eventsResponse()}
      />,
    );
    expect(emptyDryHtml).toContain("试运行模式");
  });
});
