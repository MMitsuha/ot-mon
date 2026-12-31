export interface SpeedDataPoint {
  timestamp: string;
  totalDownSpeed: number;
  totalUpSpeed: number;
  connectedLine: number;
  totalLine: number;
}

/** Speeds are bytes/s, traffic is in bytes. */
export interface MetricSummary {
  average: number;
  peak: number;
  p95: number;
}

export interface RateSummary extends MetricSummary {
  bytes: number;
}

export interface SpeedSummary {
  down: RateSummary;
  up: RateSummary;
  onlineRate: number | null;
  /** Fraction of device time represented by samples, in percent. */
  coverage: number;
  lastSample: string;
  latest: SpeedDataPoint | null;
  reporting: string[];
  /** Only devices that contributed to the live line totals. */
  interruptions?: { device: string; count: number }[];
  coverageByDevice: { device: string; percent: number }[];
}

export interface SpeedHistory {
  asOf: string;
  points: SpeedDataPoint[];
  summary: SpeedSummary | null;
}

export interface HardwareSummary {
  cpuUsage: MetricSummary | null;
  memUsed: MetricSummary | null;
}

export interface HardwareHistory {
  asOf: string;
  points: HardwareDataPoint[];
  summary: HardwareSummary | null;
  current: (Pick<HardwareDataPoint, "cpuUsage" | "memUsed" | "memTotal"> & {
    cpuDevices?: number;
  }) | null;
}

/** Percentages refer to this range. A missing line has no current readings. */
export interface LineSummary {
  tag: string;
  status: string | null;
  lastSeen: string | null;
  down: number | null;
  up: number | null;
  share: number | null;
  onlineRate: number | null;
  coverage: number;
  relogins: number;
  lastRelogin: string | null;
  downBytes: number | null;
  upBytes: number | null;
  avgDown: number | null;
  avgUp: number | null;
  peakDown: number | null;
  peakUp: number | null;
}

export interface LineBucket {
  timestamp: string;
  samples: number;
  connected: number;
  connecting: number;
  offline: number;
  missing: number;
  relogins: number;
}

export interface LinesResponse {
  asOf: string;
  lines: LineSummary[];
  timeline: { tag: string; buckets: LineBucket[] }[];
}

export interface LineHistory {
  asOf: string;
  points: { timestamp: string; down: number | null; up: number | null }[];
}

export interface DeviceInfo {
  device_ip: string;
  device_name: string;
  /** The device is monitored only and never relogged. */
  dry: boolean;
  /** False for samples retained after the device left the configuration. */
  configured?: boolean;
  /** Disabled in the daemon's config: neither monitored nor relogged. */
  disable: boolean;
  /** Latest PPPoE sample, independent of the selected chart range. */
  lastSample?: string | null;
}

export interface HardwareDataPoint {
  timestamp: string;
  cpuUsage: number | null;
  memUsedPercent: number | null;
  memTotal: number;
  memUsed: number | null;
  diskUsedPercent: number;
  diskTotal: number;
  diskUsed: number;
  ioMaxUtil: number;
  ioTotalReadKbs: number;
  ioTotalWriteKbs: number;
  ioPeakMaxUtil: number;
  ioPeakTotalReadKbs: number;
  ioPeakTotalWriteKbs: number;
}

export interface DiskDataPoint {
  timestamp: string;
  sn: string;
  total: number;
  used: number;
  rkbs: number | null;
  wkbs: number | null;
  rAwait: number | null;
  wAwait: number | null;
  svctm: number | null;
  util: number | null;
}

export interface PerDiskSeries {
  sn: string;
  diskType: string;
  total: number;
  data: DiskDataPoint[];
  stats?: DiskSummary;
  /** Disks with a valid IO utilization in the most recent fleet bucket. */
  utilContributors?: number;
}

export type DiskSummary = Record<
  "rkbs" | "wkbs" | "rAwait" | "wAwait" | "svctm" | "util",
  MetricSummary | null
>;

export interface YesterdayTotal {
  downBytes: number;
  upBytes: number;
  sampleCount: number;
}

export interface ReloginEvent {
  id: string;
  timestamp: string;
  device_ip: string;
  /** The device the event belongs to, shown when the whole fleet is selected. */
  device_name: string;
  /** Line key, e.g. "line3". */
  tag: string;
  /** "auto_disconnect" | "daily_schedule" | "manual" */
  trigger: string;
  /** Older automatic records have no recorded cause. */
  reason?: "disconnect" | "no_public_ip" | null;
  success: boolean;
  /** The MAC address the line was relogged with. */
  macaddr: string;
  error: string | null;
}

export interface ReloginEventsResponse {
  /** Newest first, including a stable tie-break for simultaneous events. */
  events: ReloginEvent[];
  /** More matching events follow this page. */
  truncated: boolean;
  /** All events for this device scope and range, before optional filters. */
  rangeTotal: number;
  /** Fixed right edge for paging through this result. */
  asOf?: string;
  /** All matching events, before pagination. */
  summary: ReloginEventSummary;
  markers: ReloginMarker[];
}

export interface ReloginMarker {
  timestamp: string;
  count: number;
  failed: number;
}

export interface ReloginEventSummary {
  total: number;
  succeeded: number;
  failed: number;
  automatic: number;
  daily: number;
  manual: number;
  latest: string | null;
  busiest: {
    device: string;
    device_ip?: string;
    tag: string;
    count: number;
  } | null;
  /** Unique tags retained for older readers. */
  lines: string[];
  lineOptions: Pick<ReloginEvent, "device_ip" | "device_name" | "tag">[];
  linesTruncated?: boolean;
}

export type TrafficPeriod = 7 | 30;

export interface TrafficDay extends YesterdayTotal {
  /** Browser-local midnight, in milliseconds since the epoch. */
  start: number;
  /** Missing coverage, independent of today still being in progress. */
  partial: boolean;
}

export interface TrafficDevice {
  device_ip: string;
  device_name: string;
  /** Null means no samples. Zero is a measured upload total. */
  uploads: Record<TrafficPeriod, number | null>;
}

export interface TrafficResponse {
  /** Thirty consecutive local dates through today, oldest first. */
  days: TrafficDay[];
  /** Fleet only. */
  devices: TrafficDevice[];
}
