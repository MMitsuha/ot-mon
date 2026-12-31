import { ALL_DEVICES_NAME } from "@/lib/all-devices";
import type { DashboardHours } from "@/lib/time-range";

export const SUPPORTED_LOCALES = ["en", "zh"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE_NAME = "ot-mon-locale";
export const LOCALE_STORAGE_KEY = "ot-mon-locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export interface LocaleOption {
  readonly code: Locale;
  readonly label: string;
  readonly shortLabel: string;
  readonly htmlLang: string;
}

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { code: "en", label: "English", shortLabel: "EN", htmlLang: "en" },
  { code: "zh", label: "简体中文", shortLabel: "中文", htmlLang: "zh-CN" },
];

export function htmlLang(locale: Locale): string {
  return (
    LOCALE_OPTIONS.find((option) => option.code === locale)?.htmlLang ?? "en"
  );
}

/** Match an exact locale code or BCP 47 tag (e.g. "zh-CN", "en-US"). */
export function parseLocale(value: string | null | undefined): Locale | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return null;
  if (
    normalized === "zh" ||
    normalized.startsWith("zh-") ||
    normalized.startsWith("zh_")
  ) {
    return "zh";
  }
  if (
    normalized === "en" ||
    normalized.startsWith("en-") ||
    normalized.startsWith("en_")
  ) {
    return "en";
  }
  return null;
}

/** Parse an HTTP Accept-Language header in q-value priority order. */
export function parseAcceptLanguage(
  header: string | null | undefined,
): Locale | null {
  if (!header) return null;
  const candidates: { tag: string; q: number; index: number }[] = [];
  const parts = header.split(",");

  for (let index = 0; index < parts.length; index++) {
    const segments = parts[index].trim().split(";");
    const tag = segments[0]?.trim();
    if (!tag || tag === "*") continue;

    let q = 1;
    let valid = true;
    for (let i = 1; i < segments.length; i++) {
      const [key, rawValue] = segments[i].split("=").map((s) => s.trim());
      if (key?.toLowerCase() === "q") {
        const parsed = Number(rawValue);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
          valid = false;
        } else {
          q = parsed;
        }
      }
    }
    if (!valid || q <= 0) continue;
    candidates.push({ tag, q, index });
  }

  candidates.sort((a, b) => b.q - a.q || a.index - b.index);
  for (const candidate of candidates) {
    const matched = parseLocale(candidate.tag);
    if (matched) return matched;
  }
  return null;
}

/** Explicit cookie preference takes priority over Accept-Language and default. */
export function resolveLocale(
  cookieValue: string | null | undefined,
  acceptLanguage?: string | null,
): Locale {
  return (
    parseLocale(cookieValue) ??
    parseAcceptLanguage(acceptLanguage) ??
    DEFAULT_LOCALE
  );
}

const EN_RANGE_PHRASE: Record<DashboardHours, string> = {
  1: "1H",
  6: "6H",
  24: "24H",
  168: "7D",
  720: "30D",
};

const ZH_RANGE_PHRASE: Record<DashboardHours, string> = {
  1: "1 小时",
  6: "6 小时",
  24: "24 小时",
  168: "7 天",
  720: "30 天",
};

const EN_MESSAGES = {
  metadata: {
    description: "PPPoE multi-dial monitoring dashboard",
    authTitle: "Sign in · ot-mon",
  },
  common: {
    allDevices: ALL_DEVICES_NAME,
    combined: "combined",
    noSample: "No sample",
    noSamples: "No samples",
    retry: "Retry",
    retrying: "Retrying…",
    loading: "Loading…",
    unknown: "Unknown",
    download: "Download",
    upload: "Upload",
    cpu: "CPU",
    memory: "Memory",
    avg: "Avg",
    peak: "Peak",
    p95: "P95",
    total: "Total",
    close: "Close",
  },
  language: {
    label: "Language",
  },
  nav: {
    dashboardAriaLabel: "Dashboard",
    deviceAriaLabel: "Device",
    devicesAriaLabel: "Devices",
    selectDevice: "Select device",
    deviceCount: (count: number) =>
      `${count} ${count === 1 ? "device" : "devices"}`,
    disabled: "Disabled",
    toggleDarkMode: "Toggle dark mode",
    signOut: "Sign out",
  },
  timeRange: {
    ariaLabel: "Time range",
    phrase: (hours: DashboardHours) => EN_RANGE_PHRASE[hours],
  },
  header: {
    historical: "History only",
    dryAccess:
      "Monitoring skips redialing. Device management still allows changes.",
    partial: (live: number, total: number) =>
      `Current totals include ${live} of ${total} devices`,
    missing: (name: string) => `${name} · No samples in 5 min`,
    inspect: (device: string, count: number) =>
      `${device} · ${count} not connected`,
    inspectLines: "Check affected lines",
    definitions: "How these figures are calculated",
    formulaReporting:
      "Reporting counts monitored devices with a sample in the last 5 minutes. Current speeds and line counts include only those devices.",
    formulaCoverage:
      "Coverage estimates how much of the selected time has samples. A line’s coverage counts the device polls in which it appeared.",
    formulaOnline:
      "Online rate divides connected line readings by total line readings in the selected range. Missing device samples do not count as outages.",
    disabledBadge: "Disabled · not monitored",
    dryBadge: "Sampling only · no redials",
    manage: "Manage",
    reporting: (reporting: number, monitored: number) =>
      `${reporting}/${monitored} reporting`,
    noMonitoredDevices: "No monitored devices",
    noRecentSample: (names: readonly string[]) =>
      `No recent sample · ${names.join(", ")}`,
    lastSample: (time: string) => `Last sample ${time}`,
    noSamplesInRange: "No samples in range",
    coverage: (percent: string) => `${percent} coverage`,
    noSamplesLast5Min: "No samples in the last 5 min",
    updatedRefresh: (clock: string, seconds: number) =>
      `Updated ${clock} · refreshes every ${seconds} s`,
  },
  dashboard: {
    unavailable: "Device unavailable",
    missingTarget: (target: string) =>
      `“${target}” is not in the device list. Choose another device or return to the overview.`,
    returnToFleet: "View all devices",
    deviceList: "Device list",
    networkData: "Speed and line status",
    hardwareData: "CPU and memory",
    failedResource: (name: string) => `Could not load ${name}.`,
    lastGood: (time: string) => `Showing the last successful load at ${time}.`,
    technical: "Technical details",
    currentLines: (value: string) => `${value} connected now`,
    healthy:
      "All monitored devices are reporting and all reported lines are connected.",
    deviceHealthy: "All reported lines on this device are connected.",
    failedPart: "Some data could not be refreshed.",
    noDevicesTitle: "No devices yet",
    noDevicesDescription:
      "The daemon has recorded no device in MongoDB yet. Devices appear here once it starts with them in its config.",
    footerBrand: "ot-mon · PPPoE multi-dial monitoring dashboard",
    footerRetention: "Status history is kept for 30 days",
  },
  errorBanner: {
    title: "Could not refresh the dashboard.",
  },
  http: {
    apiUnreachable: "The dashboard API could not be reached.",
    pathUnreachable: (path: string) => `${path} could not be reached.`,
    pathResponded: (path: string, message: string) =>
      `${path} responded ${message}.`,
  },
  overview: {
    online: "Online rate",
    cpuSum: "CPU total",
    devices: (count: number) => `${count} reporting CPU`,
    sectionAriaLabel: "Current figures",
    lines: "Lines",
    avg: (value: string) => `Avg ${value}`,
    peak: (value: string) => `Peak ${value}`,
    notConnected: (count: number) => `${count} not connected`,
    totalMemory: (value: string) => `Total ${value}`,
    memoryUsed: (percent: string) => `${percent} used`,
  },
  speed: {
    title: "Speed",
    rangeStatsAriaLabel: (directionLabel: string) =>
      `${directionLabel} range statistics`,
    average: "Average",
    peak: "Peak",
    p95: "P95",
    total: "Total",
    unitAriaLabel: "Speed unit",
    overlaysAriaLabel: "Speed overlays",
    rangeAverage: "Range average",
    rangeAverageShort: "Avg",
    relogins: "Relogins",
    reloginsTitle: "Relogin markers. Red indicates failures.",
    bucketNote: "Average speeds · Last line count",
    markerHint: "Tap a marker or press Enter to view relogins.",
    markerNavigation:
      "Use Left and Right to select a relogin interval. Press Enter to view its records.",
    inspectBucket: (interval: string, failed: boolean) =>
      `View relogins · ${interval}${failed ? " · Includes failures" : ""}`,
    fullscreen: "Fullscreen",
    exitFullscreen: "Exit fullscreen",
    exit: "Exit",
    connected: "Connected",
    unavailable: "Unavailable",
    reloginFailedSummary: (count: number, failed: number) =>
      `${count} · ${failed} failed`,
  },
  chart: {
    emptyAriaLabel: (title: string) => `${title}: no samples in this range`,
    emptyWithMarkers: (title: string) =>
      `No samples for ${title}. Use the arrow keys to read relogin markers.`,
    partialInterval: (interval: string) => `${interval} · Partial`,
    loadFailed: (title: string) => `Could not load ${title} data.`,
    refreshFailed: (title: string) =>
      `Could not refresh ${title}. Showing the last available data.`,
    retry: (title: string) => `Retry loading ${title}`,
    ariaLabel: (
      title: string,
      sampleCount: number,
      averages: readonly string[],
      hasMarkers: boolean,
    ) =>
      `${title}: ${sampleCount} samples${
        averages.length ? `, averaging ${averages.join(", ")}` : ""
      }. Use the arrow keys to read individual samples${
        hasMarkers ? " and markers" : ""
      }.`,
    loadingSamples: "Loading samples…",
    noSamplesTitle: "No samples in this range",
    noSamplesDescription: "Try a different time range.",
  },
  traffic: {
    title: "Traffic",
    periodAriaLabel: "Daily traffic and upload share period",
    today: "Today",
    yesterday: "Yesterday",
    last7Days: "Last 7 days",
    last30Days: "Last 30 days",
    partialSuffix: " · Partial",
    todaySoFarSuffix: " · Today so far",
    partialPrefix: "Partial · ",
    dailyDetail: (down: string, up: string) =>
      `Download ${down} · Upload ${up}`,
    dailySliderAriaLabel: "Daily traffic by local date",
    uploadShareTitle: (period: number) => `Upload share · ${period}D`,
    uploadShareAriaLabel: "Upload share by device",
    noTrafficInPeriod: (period: number) =>
      `No traffic samples in the last ${period} days`,
    footnote: "Estimated from samples by local date, including today so far.",
    footnotePartial: " Hatching marks incomplete days.",
    showingLastLoad: " Showing the last successful load.",
    loading: "Loading traffic…",
  },
  lines: {
    problemsFirst: "Issues first",
    moreColumns: "Scroll for more columns",
    eventAt: (time: string) => `Redial at ${time}`,
    afterEvent: (time: string) => `Next measured interval · ${time}`,
    waitingAfter: "No later interval with speed readings yet.",
    missingLine: "No data for this line in the selected range.",
    title: "Line Statistics",
    subtitle: "Upload share by bytes · Coverage by device samples",
    subjectStats: "line statistics",
    subjectHistory: "line history",
    loadError: (subject: string, asOf?: string) =>
      `Could not load ${subject}.${asOf ? ` Showing data from ${asOf}.` : ""}`,
    noSamplesInRange: (range: string) =>
      `No line samples in the last ${range}.`,
    loadingStats: "Loading line statistics…",
    loadingHistory: "Loading line history…",
    noSpeedSamples: "No speed samples in this range.",
    speedHistoryAriaLabel: (tag: string) => `${tag} speed history`,
    chartTitle: (tag: string) => `${tag} speed`,
    columns: {
      tag: "Line",
      status: "Status",
      down: "Down",
      up: "Up",
      share: "Upload share",
      onlineRate: "Online",
      relogins: "Relogins",
    },
    status: {
      Connected: "Connected",
      Connecting: "Connecting",
      Disconnected: "Disconnected",
      Missing: "Missing",
      Stale: "Stale",
      Unknown: "Unknown",
    },
    lastSeen: (time: string) => `Last seen ${time}`,
    noLineSamples: "No line samples",
    coverage: (percent: string) => `Coverage ${percent}`,
    detail: {
      avgDown: "Avg down",
      avgUp: "Avg up",
      peakDown: "Peak down",
      peakUp: "Peak up",
      downloaded: "Downloaded",
      uploaded: "Uploaded",
      lastSeen: "Last seen",
      lastRelogin: "Last relogin",
    },
    timeline: {
      title: "Line Timeline",
      relogin: "Relogin",
      guide: "Use the arrow keys to move between lines and times.",
      plotAriaLabel: (guide: string) => `Line status over time. ${guide}`,
      inspectHint: (guide: string) =>
        `Tap, drag or point at a band to inspect it. ${guide}`,
      reloginsCount: (count: number) =>
        `${count} relogin${count === 1 ? "" : "s"}`,
      noDeviceSamples: "No device samples",
      noKnownStates: "No known line states",
      validOnline: (connected: number, valid: number) =>
        `${connected}/${valid} valid line readings online`,
      bucketOnline: (percent: string) => `${percent} online`,
      bucketConnected: (count: number) => `${count} connected`,
      bucketConnecting: (count: number) => `${count} connecting`,
      bucketDisconnected: (count: number) => `${count} disconnected`,
      bucketMissing: (count: number) => `${count} missing`,
      bucketUnknown: (count: number) => `${count} unknown`,
    },
  },
  usage: {
    cpuHeading: "CPU Usage",
    cpuChartTitle: "CPU usage",
    memoryHeading: "Memory Usage",
    memoryChartTitle: "Memory usage",
    combinedPrefix: "Combined · ",
    cpuSummary: (avg: string, peak: string, p95: string) =>
      `Avg ${avg} · Peak ${peak} · P95 ${p95}`,
    memorySummary: (avg: string, peak: string) => `Avg ${avg} · Peak ${peak}`,
    memoryProgressAriaLabel: (used: string, total: string) =>
      `Memory in use, ${used} of ${total}`,
  },
  disks: {
    allDisks: "All disks",
    utilSum: "IO utilization sum",
    contributors: (count: number) =>
      `${count} disks reporting IO utilization in the latest interval`,
    title: "Disks",
    combinedAcrossDevices: "Combined across devices",
    diskCount: (count: number) => `${count} ${count === 1 ? "disk" : "disks"}`,
    emptyAllDevices: "No disks reported by any device in the selected range.",
    emptySingleDevice:
      "No disks reported by this device in the selected range.",
    diskAriaLabel: (sn: string) => `Disk ${sn}`,
    capacity: (used: string, total: string) => `${used} of ${total}`,
    spaceProgressAriaLabel: (sn: string) => `Disk ${sn} space in use`,
    peakLabel: (value: string) => `Peak ${value}`,
    p95Label: (value: string) => `P95 ${value}`,
    chartAriaLabel: (allDevices: boolean, sn: string, chartTitle: string) =>
      allDevices
        ? `All devices ${chartTitle.toLowerCase()}`
        : `Disk ${sn} ${chartTitle.toLowerCase()}`,
    pickSeriesHint: "Pick a series above to chart it.",
    charts: {
      throughput: "Throughput",
      latency: "Latency",
      utilization: "Utilization",
    },
    series: {
      read: "Read",
      write: "Write",
      rAwait: "R await",
      wAwait: "W await",
      svctm: "Svctm",
      space: "Space",
      util: "Util",
    },
    throughputAvgLabel: (label: string) => `${label} avg`,
  },
  events: {
    title: "Relogin Events",
    totalInRange: (total: number, range: string) =>
      `${total} in the last ${range}`,
    matchesInRange: (matches: number, total: number, range: string) =>
      `${matches} matching · ${total} total in the last ${range}`,
    latestPrefix: " · Latest ",
    filterByLineAriaLabel: "Filter events by line",
    allLines: "All lines",
    combinedLine: (tag: string) => `All devices with line ${tag}`,
    deviceLine: (device: string, tag: string) => `${device} / ${tag}`,
    limitedLines: (n: number) =>
      `Showing the ${n} busiest lines. Narrow the time range for more options.`,
    inspectLine: (device: string, tag: string, time: string) =>
      `Check ${device} / ${tag} after ${time}`,
    details: "Event details",
    errorDetail: "Failure reason",
    bucket: (start: string, end: string) =>
      `Chart interval · ${start} – ${end}`,
    clearBucket: "Clear interval",
    clearFilters: "Clear filters",
    filterAriaLabel: "Filter events",
    filters: {
      all: "All",
      auto_disconnect: "Auto",
      daily_schedule: "Daily",
      manual: "Manual",
      failed: "Failed",
    },
    automatic: "Fault-triggered relogin",
    disconnect: "Disconnected",
    noPublicIp: "No public IP",
    uploaded: "Uploaded",
    failed: "Failed",
    busiestLine: "Busiest line",
    queryError: "Could not load these events. Retry or clear the filters.",
    previousResults: "Showing the last successful results.",
    loading: "Loading events…",
    emptyPage: "No more events on this page. Return to the first page.",
    emptyFiltered: (range: string) =>
      `No events match this filter in the last ${range}.`,
    emptyDisabled: "Monitoring and relogins are disabled for this device.",
    emptyDry:
      "This device runs in dry mode. Monitoring continues without relogins.",
    emptyAllDevices: (range: string) =>
      `No relogins recorded on any device in the last ${range}.`,
    emptySingleDevice: (range: string) =>
      `No relogins recorded in the last ${range}.`,
    columns: {
      time: "Time",
      device: "Device",
      line: "Line",
      trigger: "Trigger",
      newMac: "New MAC",
      result: "Result",
    },
    previous: "Previous",
    next: "Next",
    firstPage: "First page",
    latestPage: "Latest events",
    page: (page: number, pages: number) => `Page ${page} of ${pages}`,
    snapshot: (time: string) => `As of ${time}`,
  },
  auth: {
    unavailableTitle: "External sign-in is unavailable",
    unavailableDescription:
      "Access from a trusted LAN, or check the server's token and session configuration.",
    title: "Sign in required",
    description: "Enter the API Token to view metrics and manage devices.",
    tokenLabel: "API Token",
    submitting: "Verifying…",
    submit: "Sign in",
    failedStatus: (status: number) => `Sign-in failed (${status})`,
    networkError: "Unable to reach the server. Please try again later.",
    sessionNote: (duration: string) =>
      `This browser stays signed in for ${duration}`,
    durationHours: (n: number) => `${n} ${n === 1 ? "hour" : "hours"}`,
    durationMinutes: (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`,
    durationSeconds: (n: number) => `${n} ${n === 1 ? "second" : "seconds"}`,
    apiErrors: {
      crossSite: "Cross-site sign-in is not allowed",
      misconfigured:
        "External sign-in is temporarily unavailable. Check the server token and session configuration.",
      invalidFormat: "Invalid request format",
      invalidToken: "Invalid API Token",
    },
  },
};

type Widen<T> = T extends (...args: infer A) => infer R
  ? (...args: A) => Widen<R>
  : T extends string
    ? string
    : T extends readonly (infer U)[]
      ? readonly Widen<U>[]
      : T extends object
        ? { readonly [K in keyof T]: Widen<T[K]> }
        : T;

export type Messages = Widen<typeof EN_MESSAGES>;

const ZH_MESSAGES: Messages = {
  metadata: {
    description: "PPPoE 多拨线路监控仪表盘",
    authTitle: "身份验证 · ot-mon",
  },
  common: {
    allDevices: "全部设备",
    combined: "汇总",
    noSample: "无采样",
    noSamples: "无采样",
    retry: "重试",
    retrying: "正在重试…",
    loading: "加载中…",
    unknown: "未知",
    download: "下载",
    upload: "上传",
    cpu: "CPU",
    memory: "内存",
    avg: "均值",
    peak: "峰值",
    p95: "P95",
    total: "总计",
    close: "关闭",
  },
  language: {
    label: "语言",
  },
  nav: {
    dashboardAriaLabel: "仪表盘",
    deviceAriaLabel: "设备",
    devicesAriaLabel: "设备列表",
    selectDevice: "选择设备",
    deviceCount: (count: number) => `${count} 台设备`,
    disabled: "已禁用",
    toggleDarkMode: "切换深色模式",
    signOut: "退出",
  },
  timeRange: {
    ariaLabel: "时间范围",
    phrase: (hours: DashboardHours) => ZH_RANGE_PHRASE[hours],
  },
  header: {
    historical: "仅历史记录",
    dryAccess: "此设备不执行重拨，管理页仍可修改配置。",
    partial: (live: number, total: number) =>
      `当前合计仅含 ${live}/${total} 台设备`,
    missing: (name: string) => `${name} · 近 5 分钟无采样`,
    inspect: (device: string, count: number) => `${device} · ${count} 条未连接`,
    inspectLines: "查看异常线路",
    definitions: "指标说明",
    formulaReporting:
      "上报数统计近 5 分钟有采样的在监控设备。当前速率和线路数只合计这些设备。",
    formulaCoverage:
      "采样覆盖率估算所选时段内有采样的时间占比。单条线路的覆盖率指该线路出现在设备采样中的比例。",
    formulaOnline:
      "时段在线率是所选时段内已连接线路读数占线路总读数的比例。设备缺样不计为断线。",
    disabledBadge: "已禁用 · 未监控",
    dryBadge: "仅采样 · 不重拨",
    manage: "管理",
    reporting: (reporting: number, monitored: number) =>
      `${reporting}/${monitored} 台上报`,
    noMonitoredDevices: "无监控中的设备",
    noRecentSample: (names: readonly string[]) =>
      `近期无采样 · ${names.join("、")}`,
    lastSample: (time: string) => `最近采样 ${time}`,
    noSamplesInRange: "该时段无采样",
    coverage: (percent: string) => `采样覆盖率 ${percent}`,
    noSamplesLast5Min: "近 5 分钟无采样",
    updatedRefresh: (clock: string, seconds: number) =>
      `更新于 ${clock} · 每 ${seconds} 秒刷新`,
  },
  dashboard: {
    unavailable: "设备不可用",
    missingTarget: (target: string) =>
      `设备列表中没有「${target}」。请选择其他设备或返回汇总。`,
    returnToFleet: "查看全部设备",
    deviceList: "设备列表",
    networkData: "速率和线路状态",
    hardwareData: "CPU 和内存",
    failedResource: (name: string) => `${name}暂时无法读取。`,
    lastGood: (time: string) => `当前显示 ${time} 上次成功加载的数据。`,
    technical: "技术详情",
    currentLines: (value: string) => `当前在线 ${value}`,
    healthy: "监控中的设备均已上报，已上报线路均已连接。",
    deviceHealthy: "此设备上报的线路均已连接。",
    failedPart: "部分数据未能刷新",
    noDevicesTitle: "暂无设备",
    noDevicesDescription:
      "守护进程尚未在 MongoDB 中记录任何设备。在配置中添加设备并启动守护进程后，设备将显示在此处。",
    footerBrand: "ot-mon · PPPoE 多拨线路监控仪表盘",
    footerRetention: "状态历史保留 30 天",
  },
  errorBanner: {
    title: "无法刷新仪表盘。",
  },
  http: {
    apiUnreachable: "无法连接到仪表盘接口。",
    pathUnreachable: (path: string) => `无法连接到 ${path}。`,
    pathResponded: (path: string, message: string) =>
      `${path} 返回错误：${message}。`,
  },
  overview: {
    online: "时段在线率",
    cpuSum: "CPU 使用率之和",
    devices: (count: number) => `${count} 台上报 CPU`,
    sectionAriaLabel: "当前指标",
    lines: "线路",
    avg: (value: string) => `均值 ${value}`,
    peak: (value: string) => `峰值 ${value}`,
    notConnected: (count: number) => `${count} 条未连接`,
    totalMemory: (value: string) => `总计 ${value}`,
    memoryUsed: (percent: string) => `已用 ${percent}`,
  },
  speed: {
    title: "速率",
    rangeStatsAriaLabel: (directionLabel: string) =>
      `${directionLabel}时段统计`,
    average: "均值",
    peak: "峰值",
    p95: "P95",
    total: "总计",
    unitAriaLabel: "速率单位",
    overlaysAriaLabel: "速率图叠加层",
    rangeAverage: "时段均值",
    rangeAverageShort: "均值",
    relogins: "重拨",
    reloginsTitle: "重拨标记，红色表示失败。",
    bucketNote: "速率取区间均值，在线线路取末次采样",
    markerHint: "点按标记或按回车查看重拨记录。",
    markerNavigation: "用左右方向键选择重拨时段，按回车查看对应记录。",
    inspectBucket: (interval: string, failed: boolean) =>
      `查看重拨记录 · ${interval}${failed ? " · 含失败记录" : ""}`,
    fullscreen: "全屏",
    exitFullscreen: "退出全屏",
    exit: "退出",
    connected: "在线线路",
    unavailable: "不可用",
    reloginFailedSummary: (count: number, failed: number) =>
      `${count} 次 · ${failed} 次失败`,
  },
  chart: {
    emptyAriaLabel: (title: string) => `${title}：该时段无采样`,
    emptyWithMarkers: (title: string) =>
      `${title}在该时段无采样。使用方向键查看重拨标记。`,
    partialInterval: (interval: string) => `${interval} · 部分时段`,
    loadFailed: (title: string) => `无法加载${title}数据。`,
    refreshFailed: (title: string) =>
      `${title}刷新失败，当前显示上次加载的数据。`,
    retry: (title: string) => `重试加载${title}数据`,
    ariaLabel: (
      title: string,
      sampleCount: number,
      averages: readonly string[],
      hasMarkers: boolean,
    ) =>
      `${title}：共 ${sampleCount} 条采样${
        averages.length ? `，均值 ${averages.join("、")}` : ""
      }。使用方向键逐条查看采样${hasMarkers ? "和标记" : ""}。`,
    loadingSamples: "正在加载采样…",
    noSamplesTitle: "该时段无采样",
    noSamplesDescription: "请尝试其他时间范围。",
  },
  traffic: {
    title: "流量",
    periodAriaLabel: "每日流量与上传占比周期",
    today: "今日",
    yesterday: "昨日",
    last7Days: "近 7 天",
    last30Days: "近 30 天",
    partialSuffix: " · 不完整",
    todaySoFarSuffix: " · 今日至今",
    partialPrefix: "不完整 · ",
    dailyDetail: (down: string, up: string) => `下载 ${down} · 上传 ${up}`,
    dailySliderAriaLabel: "按本地日期查看每日流量",
    uploadShareTitle: (period: number) => `上传占比 · 近 ${period} 天`,
    uploadShareAriaLabel: "各设备上传占比",
    noTrafficInPeriod: (period: number) => `近 ${period} 天无流量采样`,
    footnote: "按本地日期基于采样速率估算，包含今日至今数据。",
    footnotePartial: "斜线阴影表示当日数据不完整。",
    showingLastLoad: "当前显示上次成功加载的数据。",
    loading: "正在加载流量…",
  },
  lines: {
    problemsFirst: "异常优先",
    moreColumns: "横滑查看更多列",
    eventAt: (time: string) => `${time} 重拨`,
    afterEvent: (time: string) => `后续首个有读数区间 · ${time}`,
    waitingAfter: "重拨后暂时没有新的速率区间。",
    missingLine: "所选时段没有这条线路的数据。",
    title: "线路统计",
    subtitle: "上传占比按字节计算 · 覆盖率按设备采样计算",
    subjectStats: "线路统计",
    subjectHistory: "线路历史",
    loadError: (subject: string, asOf?: string) =>
      `无法加载${subject}。${asOf ? `当前显示 ${asOf} 的数据。` : ""}`,
    noSamplesInRange: (range: string) => `近 ${range} 无线路采样。`,
    loadingStats: "正在加载线路统计…",
    loadingHistory: "正在加载线路历史…",
    noSpeedSamples: "该时段无速率采样。",
    speedHistoryAriaLabel: (tag: string) => `${tag} 速率历史`,
    chartTitle: (tag: string) => `${tag} 速率`,
    columns: {
      tag: "线路",
      status: "状态",
      down: "下载",
      up: "上传",
      share: "上传占比",
      onlineRate: "在线率",
      relogins: "重拨次数",
    },
    status: {
      Connected: "已连接",
      Connecting: "连接中",
      Disconnected: "已断开",
      Missing: "缺失",
      Stale: "过期",
      Unknown: "未知",
    },
    lastSeen: (time: string) => `最近出现 ${time}`,
    noLineSamples: "无线路采样",
    coverage: (percent: string) => `覆盖率 ${percent}`,
    detail: {
      avgDown: "平均下载",
      avgUp: "平均上传",
      peakDown: "峰值下载",
      peakUp: "峰值上传",
      downloaded: "累计下载",
      uploaded: "累计上传",
      lastSeen: "最近出现",
      lastRelogin: "上次重拨",
    },
    timeline: {
      title: "线路时间线",
      relogin: "重拨",
      guide: "使用方向键在各线路和时间点间移动。",
      plotAriaLabel: (guide: string) => `线路状态随时间变化。${guide}`,
      inspectHint: (guide: string) =>
        `点按或拖动色带查看详情，也可使用鼠标悬停。${guide}`,
      reloginsCount: (count: number) => `${count} 次重拨`,
      noDeviceSamples: "无设备采样",
      noKnownStates: "无已知线路状态",
      validOnline: (connected: number, valid: number) =>
        `${connected}/${valid} 条有效线路读数在线`,
      bucketOnline: (percent: string) => `在线率 ${percent}`,
      bucketConnected: (count: number) => `${count} 次已连接`,
      bucketConnecting: (count: number) => `${count} 次连接中`,
      bucketDisconnected: (count: number) => `${count} 次已断开`,
      bucketMissing: (count: number) => `${count} 次缺失`,
      bucketUnknown: (count: number) => `${count} 次未知`,
    },
  },
  usage: {
    cpuHeading: "CPU 使用率",
    cpuChartTitle: "CPU 使用率",
    memoryHeading: "内存使用",
    memoryChartTitle: "内存使用",
    combinedPrefix: "汇总 · ",
    cpuSummary: (avg: string, peak: string, p95: string) =>
      `均值 ${avg} · 峰值 ${peak} · P95 ${p95}`,
    memorySummary: (avg: string, peak: string) => `均值 ${avg} · 峰值 ${peak}`,
    memoryProgressAriaLabel: (used: string, total: string) =>
      `内存已用 ${used} / ${total}`,
  },
  disks: {
    allDisks: "全部磁盘",
    utilSum: "IO 利用率之和",
    contributors: (count: number) => `最近区间有 ${count} 块磁盘上报 IO 利用率`,
    title: "磁盘",
    combinedAcrossDevices: "跨设备汇总",
    diskCount: (count: number) => `${count} 块磁盘`,
    emptyAllDevices: "所选时段内没有任何设备上报磁盘数据。",
    emptySingleDevice: "所选时段内该设备未上报磁盘数据。",
    diskAriaLabel: (sn: string) => `磁盘 ${sn}`,
    capacity: (used: string, total: string) => `${used} / ${total}`,
    spaceProgressAriaLabel: (sn: string) => `磁盘 ${sn} 空间使用率`,
    peakLabel: (value: string) => `峰值 ${value}`,
    p95Label: (value: string) => `P95 ${value}`,
    chartAriaLabel: (allDevices: boolean, sn: string, chartTitle: string) =>
      allDevices ? `全部设备${chartTitle}` : `磁盘 ${sn} ${chartTitle}`,
    pickSeriesHint: "请在上方选择要展示的指标曲线。",
    charts: {
      throughput: "吞吐",
      latency: "延迟",
      utilization: "利用率",
    },
    series: {
      read: "读取",
      write: "写入",
      rAwait: "读等待",
      wAwait: "写等待",
      svctm: "服务时间",
      space: "空间",
      util: "IO 利用率",
    },
    throughputAvgLabel: (label: string) => `平均${label}`,
  },
  events: {
    title: "重拨事件",
    totalInRange: (total: number, range: string) =>
      `近 ${range} 共 ${total} 次`,
    matchesInRange: (matches: number, total: number, range: string) =>
      `筛选命中 ${matches} 次 · 近 ${range} 共 ${total} 次`,
    latestPrefix: " · 最近 ",
    filterByLineAriaLabel: "按线路筛选事件",
    allLines: "全部线路",
    combinedLine: (tag: string) => `跨设备同名汇总 · ${tag}`,
    deviceLine: (device: string, tag: string) => `${device} / ${tag}`,
    limitedLines: (n: number) =>
      `仅列出重拨最频繁的 ${n} 条线路，可缩短时段查看更多线路。`,
    inspectLine: (device: string, tag: string, time: string) =>
      `查看 ${device} / ${tag} 在 ${time} 后的采样`,
    details: "事件详情",
    errorDetail: "失败原因",
    bucket: (start: string, end: string) => `图表时段 · ${start} – ${end}`,
    clearBucket: "清除时段筛选",
    clearFilters: "清除筛选",
    filterAriaLabel: "筛选事件",
    filters: {
      all: "全部",
      auto_disconnect: "自动",
      daily_schedule: "定时",
      manual: "手动",
      failed: "失败",
    },
    automatic: "自动异常重拨",
    disconnect: "线路断开",
    noPublicIp: "无公网 IP",
    uploaded: "已上传",
    failed: "失败",
    busiestLine: "最频繁线路",
    queryError: "无法加载这些重拨事件，请重试或清除筛选。",
    previousResults: "当前显示上次成功加载的结果。",
    loading: "正在加载事件…",
    emptyPage: "本页已无记录，请返回第一页。",
    emptyFiltered: (range: string) =>
      `近 ${range} 内没有符合该筛选条件的事件。`,
    emptyDisabled: "该设备已禁用监控与重拨。",
    emptyDry: "该设备处于试运行模式，仅持续监控而不执行重拨。",
    emptyAllDevices: (range: string) =>
      `近 ${range} 内没有任何设备的重拨记录。`,
    emptySingleDevice: (range: string) => `近 ${range} 内无重拨记录。`,
    columns: {
      time: "时间",
      device: "设备",
      line: "线路",
      trigger: "触发方式",
      newMac: "新 MAC",
      result: "结果",
    },
    previous: "上一页",
    next: "下一页",
    firstPage: "第一页",
    latestPage: "回到最新记录",
    page: (page: number, pages: number) => `第 ${page} / ${pages} 页`,
    snapshot: (time: string) => `截至 ${time}`,
  },
  auth: {
    unavailableTitle: "外网登录暂不可用",
    unavailableDescription: "请从可信内网访问，或检查服务端的令牌和会话配置。",
    title: "需要身份验证",
    description: "输入 API Token 即可查看监控并管理设备。",
    tokenLabel: "API Token",
    submitting: "正在验证…",
    submit: "登录",
    failedStatus: (status: number) => `登录失败（${status}）`,
    networkError: "暂时无法连接服务器，请稍后重试",
    sessionNote: (duration: string) => `此浏览器将保持登录 ${duration}`,
    durationHours: (n: number) => `${n} 小时`,
    durationMinutes: (n: number) => `${n} 分钟`,
    durationSeconds: (n: number) => `${n} 秒`,
    apiErrors: {
      crossSite: "不允许跨站登录",
      misconfigured: "暂时无法从外网登录，请检查服务端令牌及会话配置",
      invalidFormat: "请求格式不正确",
      invalidToken: "API Token 不正确",
    },
  },
};

const MESSAGES: Record<Locale, Messages> = {
  en: EN_MESSAGES,
  zh: ZH_MESSAGES,
};

export function getMessages(locale: Locale = DEFAULT_LOCALE): Messages {
  return MESSAGES[locale];
}

export function formatSessionDuration(
  seconds: number,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const { auth } = getMessages(locale);
  if (seconds % 3600 === 0) return auth.durationHours(seconds / 3600);
  if (seconds % 60 === 0) return auth.durationMinutes(seconds / 60);
  return auth.durationSeconds(seconds);
}
