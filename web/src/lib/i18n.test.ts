import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { POST as login } from "@/app/api/auth/login/route";
import { buildChart } from "@/lib/chart";
import { speedAnnotations } from "@/lib/chart-speed";
import { buildDiskView, DEFAULT_DISK_SERIES } from "@/lib/disk-charts";
import { describeTrigger } from "@/lib/events";
import { ApiRequestError, describeRequestError } from "@/lib/http";
import {
  formatSessionDuration,
  htmlLang,
  LOCALE_COOKIE_NAME,
  parseAcceptLanguage,
  parseLocale,
  resolveLocale,
} from "@/lib/i18n";
import {
  buildLineChart,
  buildLineTimeline,
  describeLineBucket,
  sortLines,
  timelineReadout,
} from "@/lib/line-view";
import { overviewFigures } from "@/lib/overview";
import type { LineBucket, LineSummary, SpeedDataPoint } from "@/lib/types";

describe("locale parsing and resolution", () => {
  test("parses supported locale codes and BCP 47 variants", () => {
    expect(parseLocale("zh")).toBe("zh");
    expect(parseLocale("zh-CN")).toBe("zh");
    expect(parseLocale("zh-Hans-SG")).toBe("zh");
    expect(parseLocale("zh_TW")).toBe("zh");
    expect(parseLocale(" EN-us ")).toBe("en");
    expect(parseLocale("fr-FR")).toBeNull();
    expect(parseLocale("")).toBeNull();
    expect(parseLocale(undefined)).toBeNull();
  });

  test("selects the highest-priority supported language from Accept-Language", () => {
    expect(parseAcceptLanguage("zh-CN,zh;q=0.9,en;q=0.8")).toBe("zh");
    expect(parseAcceptLanguage("en-US;q=0.5, zh-CN;q=0.9")).toBe("zh");
    expect(parseAcceptLanguage("zh-CN;q=0, en-US;q=0.7")).toBe("en");
    expect(parseAcceptLanguage("ja,fr;q=0.8,zh-HK;q=0.6")).toBe("zh");
    expect(parseAcceptLanguage("ja,fr;q=0.8")).toBeNull();
    expect(parseAcceptLanguage("*")).toBeNull();
  });

  test("prefers an explicit cookie over Accept-Language and falls back to en", () => {
    expect(resolveLocale("zh", "en-US,en;q=0.9")).toBe("zh");
    expect(resolveLocale("en", "zh-CN,zh;q=0.9")).toBe("en");
    expect(resolveLocale("invalid", "zh-CN,zh;q=0.9")).toBe("zh");
    expect(resolveLocale(undefined, "fr-FR")).toBe("en");
    expect(htmlLang("en")).toBe("en");
    expect(htmlLang("zh")).toBe("zh-CN");
  });

  test("formats session durations for both English and Chinese", () => {
    expect(formatSessionDuration(3600, "en")).toBe("1 hour");
    expect(formatSessionDuration(43200, "en")).toBe("12 hours");
    expect(formatSessionDuration(60, "en")).toBe("1 minute");
    expect(formatSessionDuration(900, "en")).toBe("15 minutes");
    expect(formatSessionDuration(1, "en")).toBe("1 second");
    expect(formatSessionDuration(45, "en")).toBe("45 seconds");
    expect(formatSessionDuration(43200, "zh")).toBe("12 小时");
    expect(formatSessionDuration(900, "zh")).toBe("15 分钟");
    expect(formatSessionDuration(45, "zh")).toBe("45 秒");
  });
});

describe("localized library helpers in Chinese", () => {
  test("localizes HTTP request error descriptions", () => {
    expect(
      describeRequestError(
        new ApiRequestError("/api/speed?device=all", 502, "502 Bad Gateway"),
        "zh",
      ),
    ).toBe("/api/speed 返回错误：502 Bad Gateway。");
    expect(
      describeRequestError(
        new ApiRequestError("/api/devices", 0, "Failed to fetch"),
        "zh",
      ),
    ).toBe("无法连接到 /api/devices。");
    expect(describeRequestError(new Error("boom"), "zh")).toBe(
      "无法连接到仪表盘接口。",
    );
  });

  test("localizes overview stat figures", () => {
    const ts = "2026-12-01T00:59:00.000Z";
    const rate = { average: 1024, peak: 1_048_576, p95: 2048, bytes: 60_000 };
    const cards = overviewFigures(
      {
        lastSample: ts,
        up: rate,
        down: rate,
        onlineRate: 91,
        coverage: 90,
        reporting: ["a"],
        coverageByDevice: [{ device: "a", percent: 90 }],
        latest: {
          timestamp: ts,
          totalDownSpeed: 1024,
          totalUpSpeed: 2048,
          totalLine: 8,
          connectedLine: 7,
        },
      },
      {
        asOf: ts,
        points: [],
        summary: {
          cpuUsage: { average: 12, peak: 40, p95: 35 },
          memUsed: { average: 1024 ** 3, peak: 2 * 1024 ** 3, p95: 1024 ** 3 },
        },
        current: {
          cpuUsage: 15,
          memUsed: 1024 ** 3,
          memTotal: 4 * 1024 ** 3,
        },
      },
      "bytes",
      "zh",
    );
    expect(cards.map((card) => card.label)).toEqual([
      "时段在线率",
      "下载",
      "上传",
      "CPU",
      "内存",
    ]);
    expect(cards[1].sub).toBe("均值 1.0 KB/s");
    expect(cards[1].note).toBe("峰值 1.0 MB/s");
    expect(cards[0].value).toBe("91.0%");
    expect(cards[0].note).toBe("1 条未连接");
    expect(cards[4].sub).toBe("总计 4.0 GB");
    expect(cards[4].note).toBe("已用 25.0%");
  });

  test("localizes speed chart annotations and averages", () => {
    const now = Date.UTC(2026, 2, 15, 12);
    const point: SpeedDataPoint = {
      timestamp: new Date(now).toISOString(),
      totalDownSpeed: 12,
      totalUpSpeed: 5,
      connectedLine: 3,
      totalLine: 4,
    };
    const model = buildChart({
      points: [point],
      time: (p) => Date.parse(p.timestamp),
      averageLabelPrefix: "均值",
      series: [
        {
          tone: "ink",
          label: "下载",
          value: (p) => p.totalDownSpeed,
          averagePrefix: "↓ ",
        },
      ],
      hours: 1,
      now,
      format: String,
    });
    expect(model.averages[0].label).toBe("均值 ↓ 12");
    const { details } = speedAnnotations(
      model,
      [point],
      [{ timestamp: point.timestamp, count: 2, failed: 1 }],
      "zh",
    );
    expect(details(now)).toEqual([
      { label: "在线线路", value: "3 / 4" },
      { label: "重拨", value: "2 次 · 1 次失败" },
    ]);
    expect(speedAnnotations(model, [point], undefined, "zh").details(now)[1].value).toBe(
      "不可用",
    );
  });

  test("localizes disk views, event triggers, and line timeline readouts", () => {
    const now = Date.UTC(2026, 9, 9, 14, 20);
    const disk = buildDiskView(
      {
        sn: "DISK-1",
        diskType: "ssd",
        total: 4096,
        data: [
          {
            timestamp: new Date(now).toISOString(),
            sn: "DISK-1",
            total: 4096,
            used: 1024,
            rkbs: 2048,
            wkbs: 512,
            rAwait: 4,
            wAwait: 2,
            svctm: 1,
            util: 30,
          },
        ],
      },
      DEFAULT_DISK_SERIES,
      { hours: 1, now },
      "zh",
    );
    expect(disk.capacity).toBe("1.0 KB / 4.0 KB");
    expect(disk.charts[0].title).toBe("吞吐");
    expect(disk.charts[0].model.series.map((s) => s.label)).toEqual([
      "读取",
      "写入",
    ]);
    expect(disk.charts[0].model.averages[0].label).toStartWith("均值 ");
    expect(disk.metrics.map((m) => m.label)).toEqual([
      "平均读取",
      "平均写入",
      "读等待",
      "写等待",
      "服务时间",
      "IO 利用率",
    ]);

    expect(describeTrigger("auto_disconnect", "zh").label).toBe("自动异常重拨");
    expect(describeTrigger("daily_schedule", "zh").label).toBe("定时");
    expect(describeTrigger("manual", "zh").label).toBe("手动");
    expect(describeTrigger("", "zh").label).toBe("未知");

    const asOf = new Date(now).toISOString();
    const bucket: LineBucket = {
      timestamp: new Date(now - 60_000).toISOString(),
      samples: 10,
      connected: 6,
      connecting: 1,
      offline: 1,
      missing: 1,
      relogins: 2,
    };
    const baseLine: LineSummary = {
      tag: "line1",
      status: "connected",
      lastSeen: asOf,
      down: 0,
      up: 0,
      share: 0,
      onlineRate: 100,
      coverage: 100,
      relogins: 0,
      lastRelogin: null,
      downBytes: 0,
      upBytes: 0,
      avgDown: 1024,
      avgUp: 2048,
      peakDown: 1024,
      peakUp: 2048,
    };
    const lineChart = buildLineChart(
      {
        asOf,
        points: [{ timestamp: asOf, down: 1024, up: 2048 }],
      },
      baseLine,
      1,
      "bytes",
      "zh",
    );
    expect(lineChart.series.map((s) => s.label)).toEqual(["下载", "上传"]);
    expect(lineChart.averages[0].label).toStartWith("均值 ↓ ");

    const { rows } = buildLineTimeline(
      { asOf, lines: [baseLine], timeline: [{ tag: "line1", buckets: [bucket] }] },
      1,
    );
    expect(describeLineBucket(bucket, "zh")).toBe(
      "在线率 75.0% · 6 次已连接 · 1 次连接中 · 1 次已断开 · 1 次缺失 · 1 次未知 · 2 次重拨",
    );
    expect(timelineReadout(rows, Date.parse(bucket.timestamp), "zh")).toBe(
      "6/8 条有效线路读数在线 · 2 次重拨",
    );
    expect(
      sortLines(
        [
          { ...baseLine, tag: "line2", status: "offline" },
          { ...baseLine, tag: "line1", status: "connected" },
        ],
        { key: "status", direction: "ascending" },
        "zh",
      ),
    ).toHaveLength(2);
  });

  test("returns login API error messages matching the request locale", async () => {
    const previousToken = process.env.WEB_API_TOKEN;
    try {
      process.env.WEB_API_TOKEN = "sample-api-token-only-for-locale-tests";
      const zhResp = await login(
        new NextRequest("https://monitor.example/api/auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `${LOCALE_COOKIE_NAME}=zh`,
          },
          body: JSON.stringify({ token: "wrong" }),
        }),
      );
      expect(zhResp.status).toBe(401);
      expect(await zhResp.json()).toEqual({ error: "API Token 不正确" });

      const enResp = await login(
        new NextRequest("https://monitor.example/api/auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "accept-language": "en-US,en;q=0.9",
          },
          body: JSON.stringify({ token: "wrong" }),
        }),
      );
      expect(enResp.status).toBe(401);
      expect(await enResp.json()).toEqual({ error: "Invalid API Token" });
    } finally {
      if (previousToken === undefined) delete process.env.WEB_API_TOKEN;
      else process.env.WEB_API_TOKEN = previousToken;
    }
  });
});
