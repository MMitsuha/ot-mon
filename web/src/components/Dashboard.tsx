"use client";

import { useEffect, useMemo, useState } from "react";
import {
  REFRESH_INTERVAL_MS,
  useDeviceData,
  useDevices,
  useLoginRedirect,
} from "@/hooks/use-dashboard-data";
import { buildChart, type SeriesSpec } from "@/lib/chart";
import { dashboardSearch, resolveDeviceSelection } from "@/lib/dashboard";
import {
  formatBytes,
  formatClock,
  formatKbps,
  formatMs,
  formatPercent,
  formatSpeed,
} from "@/lib/format";
import { describeRequestError } from "@/lib/http";
import { averageBy, usagePercent } from "@/lib/metrics";
import {
  type DashboardHours,
  getBucketMinutes,
  rangeLabel,
} from "@/lib/time-range";
import type {
  DiskDataPoint,
  HardwareDataPoint,
  SpeedDataPoint,
} from "@/lib/types";
import DeviceHeader from "./DeviceHeader";
import DisksSection, { type DiskView } from "./DisksSection";
import ErrorBanner from "./ErrorBanner";
import EventsSection from "./EventsSection";
import SpeedSection from "./SpeedSection";
import StatFigures, { type StatFigure } from "./StatFigures";
import TopNav from "./TopNav";
import UsageSections from "./UsageSections";
import styles from "./Dashboard.module.css";

const KIB = 1024;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

const SPEED_SERIES: SeriesSpec<SpeedDataPoint>[] = [
  {
    label: "Download",
    tone: "ink",
    value: (point) => point.totalDownSpeed,
    averagePrefix: "↓ ",
  },
  {
    label: "Upload",
    tone: "accent",
    fill: true,
    value: (point) => point.totalUpSpeed,
    averagePrefix: "↑ ",
  },
];
const CPU_SERIES: SeriesSpec<HardwareDataPoint>[] = [
  {
    label: "CPU",
    tone: "accent",
    fill: true,
    value: (point) => point.cpuUsage,
  },
];
const MEMORY_SERIES: SeriesSpec<HardwareDataPoint>[] = [
  {
    label: "Memory",
    tone: "accent",
    fill: true,
    value: (point) => point.memUsed,
  },
];
const DISK_SERIES: SeriesSpec<DiskDataPoint>[] = [
  { label: "Read", tone: "accent", fill: true, value: (point) => point.rkbs },
  { label: "Write", tone: "ink", value: (point) => point.wkbs },
];

/** Speeds are bytes/s; disk throughput is KB/s. */
const SPEED_UNITS = [KIB, MIB, GIB];
const DISK_UNITS = [1, KIB, MIB];

/** How long past its bucket the newest line status may be before it is old news. */
const STATUS_GRACE_MS = 5 * 60_000;

const timeOf = (point: { timestamp: string }) => Date.parse(point.timestamp);
const formatWholePercent = (value: number) => `${value.toFixed(0)}%`;

interface DashboardProps {
  /** The device in the URL, if any; checked against the device list. */
  initialDevice: string;
  initialHours: DashboardHours;
  canSignOut: boolean;
}

export default function Dashboard({
  initialDevice,
  initialHours,
  canSignOut,
}: DashboardProps) {
  const [selection, setSelection] = useState(initialDevice);
  const [hours, setHours] = useState<DashboardHours>(initialHours);
  const [retrying, setRetrying] = useState(false);

  const fleet = useDevices();
  const devices = fleet.devices;
  // A device from the URL loads right away; the list only overrides it once
  // it arrives without that device.
  const deviceIp = devices
    ? resolveDeviceSelection(devices, selection)
    : selection;
  const device = devices?.find((item) => item.device_ip === deviceIp);

  const data = useDeviceData(deviceIp, hours);
  const error = fleet.error ?? data.error;
  useLoginRedirect([fleet.error, data.error]);

  useEffect(() => {
    if (!deviceIp) return;
    const search = dashboardSearch(deviceIp, hours);
    if (window.location.search !== search) {
      window.history.replaceState(null, "", search);
    }
  }, [deviceIp, hours]);

  const deviceName = device?.device_name;
  useEffect(() => {
    document.title = deviceName ? `${deviceName} · ot-mon` : "ot-mon";
  }, [deviceName]);

  const speed = data.speed.snapshot;
  const hardware = data.hardware.snapshot;
  const disks = data.disks.snapshot;
  const events = data.events.snapshot;
  const yesterday =
    data.yesterday.snapshot &&
    !data.yesterday.stale &&
    data.yesterday.snapshot.payload.sampleCount > 0
      ? data.yesterday.snapshot.payload
      : undefined;

  const speedModel = useMemo(
    () =>
      buildChart({
        points: speed?.payload ?? [],
        time: timeOf,
        series: SPEED_SERIES,
        hours: speed?.query.hours ?? hours,
        now: speed?.fetchedAt ?? 0,
        units: SPEED_UNITS,
        format: formatSpeed,
      }),
    [speed, hours],
  );

  const latestHardware = hardware?.payload.at(-1);
  const memoryTotal = latestHardware?.memTotal ?? 0;
  const [cpuModel, memoryModel] = useMemo(() => {
    const common = {
      points: hardware?.payload ?? [],
      time: timeOf,
      hours: hardware?.query.hours ?? hours,
      now: hardware?.fetchedAt ?? 0,
    };
    return [
      buildChart({
        ...common,
        series: CPU_SERIES,
        max: 100,
        format: formatPercent,
        formatTick: formatWholePercent,
      }),
      buildChart({
        ...common,
        series: MEMORY_SERIES,
        max: memoryTotal,
        units: [MIB, GIB],
        format: formatBytes,
      }),
    ];
  }, [hardware, hours, memoryTotal]);

  const diskViews = useMemo(
    () =>
      disks?.payload.map((disk): DiskView => {
        const latest = disk.data.at(-1);
        const total = disk.total || latest?.total || 0;
        const used = latest?.used ?? 0;
        const average = (select: (point: DiskDataPoint) => number) =>
          averageBy(disk.data, select);
        return {
          sn: disk.sn,
          type: (disk.diskType ?? "").toUpperCase(),
          capacity: `${formatBytes(used)} of ${formatBytes(total)}`,
          percent: usagePercent(used, total),
          metrics: [
            {
              label: "Read avg",
              value: formatKbps(average((point) => point.rkbs)),
            },
            {
              label: "Write avg",
              value: formatKbps(average((point) => point.wkbs)),
            },
            {
              label: "R await",
              value: formatMs(average((point) => point.rAwait)),
            },
            {
              label: "W await",
              value: formatMs(average((point) => point.wAwait)),
            },
            {
              label: "Svctm",
              value: formatMs(average((point) => point.svctm)),
            },
            {
              label: "Util",
              value: formatPercent(average((point) => point.util)),
            },
          ],
          model: buildChart({
            points: disk.data,
            time: timeOf,
            series: DISK_SERIES,
            hours: disks.query.hours,
            now: disks.fetchedAt,
            units: DISK_UNITS,
            format: formatKbps,
          }),
        };
      }),
    [disks],
  );

  const speedPoints = speed?.payload ?? [];
  const latestSpeed = speedPoints.at(-1);
  const hardwarePoints = hardware?.payload ?? [];

  const figures: StatFigure[] = [
    {
      label: "Download",
      value: latestSpeed && formatSpeed(latestSpeed.totalDownSpeed),
      sub:
        latestSpeed &&
        `Avg ${formatSpeed(averageBy(speedPoints, (p) => p.totalDownSpeed))}`,
      note: yesterday && `Yesterday ${formatBytes(yesterday.downBytes)}`,
    },
    {
      label: "Upload",
      value: latestSpeed && formatSpeed(latestSpeed.totalUpSpeed),
      sub:
        latestSpeed &&
        `Avg ${formatSpeed(averageBy(speedPoints, (p) => p.totalUpSpeed))}`,
      note: yesterday && `Yesterday ${formatBytes(yesterday.upBytes)}`,
    },
    {
      label: "Lines",
      value: latestSpeed && String(latestSpeed.connectedLine),
      unit: latestSpeed && `/ ${latestSpeed.totalLine}`,
      sub: "Connected / Total",
    },
    {
      label: "CPU",
      value: latestHardware && formatPercent(latestHardware.cpuUsage),
      sub:
        latestHardware &&
        `Avg ${formatPercent(averageBy(hardwarePoints, (p) => p.cpuUsage))}`,
    },
    {
      label: "Memory",
      value: latestHardware && formatBytes(latestHardware.memUsed),
      sub:
        latestHardware &&
        `Avg ${formatBytes(averageBy(hardwarePoints, (p) => p.memUsed))}`,
    },
  ];

  // Only the current device's own data may describe it; a held snapshot of
  // the previous device stays dimmed below until this one loads.
  const details: string[] = [];
  if (speed && latestSpeed && !data.speed.stale) {
    const bucketMs = getBucketMinutes(speed.query.hours) * 60_000;
    const bucketEnd = Math.min(timeOf(latestSpeed) + bucketMs, speed.fetchedAt);
    details.push(
      speed.fetchedAt - bucketEnd > STATUS_GRACE_MS
        ? `No line status since ${formatClock(bucketEnd)}`
        : `${latestSpeed.connectedLine} of ${latestSpeed.totalLine} lines connected`,
    );
  } else if (speed && !data.speed.stale) {
    details.push("No line status in range");
  }
  if (data.updatedAt !== undefined) {
    details.push(
      error
        ? `Last updated ${formatClock(data.updatedAt)}`
        : `Updated ${formatClock(data.updatedAt)} · refreshes every ${REFRESH_INTERVAL_MS / 1000} s`,
    );
  }

  const retry = async () => {
    setRetrying(true);
    try {
      await Promise.allSettled([fleet.retry(), data.retry()]);
    } finally {
      setRetrying(false);
    }
  };

  // How old the figures behind an error banner are.
  let freshness = "Nothing has loaded yet.";
  if (data.updatedAt !== undefined) {
    freshness = `The figures below are from the last successful load at ${formatClock(data.updatedAt)}.`;
  } else if (
    [data.speed, data.hardware, data.disks, data.events].some((r) => r.stale)
  ) {
    freshness = "Dimmed figures are still from the previous selection.";
  }

  const latestDownload = latestSpeed
    ? formatSpeed(latestSpeed.totalDownSpeed)
    : "–";
  const latestUpload = latestSpeed
    ? formatSpeed(latestSpeed.totalUpSpeed)
    : "–";
  const noDevices = devices !== undefined && devices.length === 0;

  return (
    <div className={styles.page}>
      <TopNav
        devices={devices ?? []}
        deviceIp={deviceIp}
        hours={hours}
        onSelectDevice={setSelection}
        canSignOut={canSignOut}
      />

      <main className={styles.main}>
        {error ? (
          <ErrorBanner
            detail={`${describeRequestError(error)} ${freshness}`}
            retrying={retrying}
            onRetry={() => void retry()}
          />
        ) : null}

        {noDevices ? (
          <header className={styles.noDevices}>
            <h1>No devices yet</h1>
            <p>
              No device has written PPPoE status to MongoDB. Devices appear here
              after the daemon&rsquo;s first poll.
            </p>
          </header>
        ) : (
          <DeviceHeader
            deviceIp={deviceIp}
            deviceName={deviceName}
            dry={device?.dry ?? false}
            details={details}
            loading={fleet.loading || data.loading || retrying}
            hours={hours}
            onHoursChange={setHours}
          />
        )}

        {deviceIp && !noDevices ? (
          <>
            <StatFigures
              figures={figures}
              dimmed={data.speed.stale || data.hardware.stale}
            />
            <SpeedSection
              model={speedModel}
              loading={data.speed.loading}
              dimmed={data.speed.stale}
              context={[deviceName, deviceIp, rangeLabel(hours)]
                .filter(Boolean)
                .join(" · ")}
              download={latestDownload}
              upload={latestUpload}
              hours={hours}
              onHoursChange={setHours}
            />
            <UsageSections
              cpuModel={cpuModel}
              memoryModel={memoryModel}
              cpuNote={
                latestHardware &&
                `Now ${formatPercent(latestHardware.cpuUsage)} · Avg ${formatPercent(
                  averageBy(hardwarePoints, (p) => p.cpuUsage),
                )}`
              }
              memory={
                latestHardware && latestHardware.memTotal > 0
                  ? {
                      used: formatBytes(latestHardware.memUsed),
                      total: formatBytes(latestHardware.memTotal),
                      percent: usagePercent(
                        latestHardware.memUsed,
                        latestHardware.memTotal,
                      ),
                    }
                  : undefined
              }
              loading={data.hardware.loading}
              dimmed={data.hardware.stale}
            />
            <DisksSection disks={diskViews} dimmed={data.disks.stale} />
            <EventsSection
              response={events?.payload}
              view={events ? `${events.device}|${events.query.hours}` : ""}
              rangeLabel={rangeLabel(events?.query.hours ?? hours)}
              dry={device?.dry ?? false}
              dimmed={data.events.stale}
            />
          </>
        ) : null}
      </main>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <span>ot-mon · PPPoE multi-dial monitoring dashboard</span>
          <span>Status history is kept for 30 days</span>
        </div>
      </footer>
    </div>
  );
}
