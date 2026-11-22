export interface DialStatusDoc {
  tag: string;
  status: string;
  username: string;
  ipaddr: string;
  macaddr: string;
  nic: string;
  lineid: number;
  downspeed: number;
  upspeed: number;
  errcode: number;
  errmsg: string;
  proto: string;
}

export interface PppoeStatusDoc {
  device_ip: string;
  device_name: string;
  /** Monitor-only device; missing on samples written before the field existed. */
  dry?: boolean;
  timestamp: Date;
  connectedline: number;
  totalline: number;
  multidial: DialStatusDoc[];
}

/** A configured device, as the daemon last started with it. */
export interface DeviceDoc {
  device_ip: string;
  device_name: string;
  dry: boolean;
  disable: boolean;
  updated_at: Date;
}

export interface SpeedDataPoint {
  timestamp: string;
  totalDownSpeed: number;
  totalUpSpeed: number;
  connectedLine: number;
  totalLine: number;
}

export interface DeviceInfo {
  device_ip: string;
  device_name: string;
  /** The device is monitored only and never relogged. */
  dry: boolean;
  /** Disabled in the daemon's config: neither monitored nor relogged. */
  disable: boolean;
}

export interface HardwareDataPoint {
  timestamp: string;
  cpuUsage: number;
  memUsedPercent: number;
  memTotal: number;
  memUsed: number;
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
  rkbs: number;
  wkbs: number;
  rAwait: number;
  wAwait: number;
  svctm: number;
  util: number;
}

export interface PerDiskSeries {
  sn: string;
  diskType: string;
  total: number;
  data: DiskDataPoint[];
}

export interface YesterdayTotal {
  downBytes: number;
  upBytes: number;
  sampleCount: number;
}

export interface ReloginEvent {
  id: string;
  timestamp: string;
  /** The device the event belongs to, shown when the whole fleet is selected. */
  device_name: string;
  /** Line key, e.g. "line3". */
  tag: string;
  /** "auto_disconnect" | "daily_schedule" | "manual" */
  trigger: string;
  success: boolean;
  /** The MAC address the line was relogged with. */
  macaddr: string;
  error: string | null;
}

export interface ReloginEventsResponse {
  /** Newest first. */
  events: ReloginEvent[];
  /** More events matched than the response carries. */
  truncated: boolean;
}
