"use client";

import { useEffect, useMemo, useState } from "react";
import {
  REFRESH_INTERVAL_MS,
  useDeviceData,
  useDevices,
  useLoginRedirect,
} from "@/hooks/use-dashboard-data";
import { useSpeedUnit } from "@/hooks/use-speed-unit";
import { ALL_DEVICES, ALL_DEVICES_NAME } from "@/lib/all-devices";
import { buildChart, type SeriesSpec } from "@/lib/chart";
import {
  dashboardSearch,
  pageTitle,
  resolveDeviceSelection,
} from "@/lib/dashboard";
import {
  buildDiskCharts,
  DEFAULT_DISK_SERIES,
  type DiskSeriesKey,
} from "@/lib/disk-charts";
import {
  formatBytes,
  formatClock,
  formatKbps,
  formatMs,
  formatPercent,
  formatSpeed,
  formatWholePercent,
} from "@/lib/format";
import { describeRequestError } from "@/lib/http";
import { averageBy, usagePercent } from "@/lib/metrics";
import { SPEED_UNIT_SIZES } from "@/lib/speed-unit";
import {
  type DashboardHours,
  getBucketMinutes,
  rangeLabel,
} from "@/lib/time-range";
import type {
  DeviceInfo,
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

/** How long past its bucket the newest line status may be before it is old news. */
const STATUS_GRACE_MS = 5 * 60_000;

const timeOf = (point: { timestamp: string }) => Date.parse(point.timestamp);

interface DashboardProps {
  /** The device in the URL, if any; checked against the device list. */
  initialDevice: string;
  /** The device list as the server found it; undefined if it was not ready. */
  initialDevices?: DeviceInfo[];
  initialHours: DashboardHours;
  canSignOut: boolean;
}

export default function Dashboard({
  initialDevice,
  initialDevices,
  initialHours,
  canSignOut,
}: DashboardProps) {
  const [selection, setSelection] = useState(initialDevice);
  const [hours, setHours] = useState<DashboardHours>(initialHours);
  const [diskSeries, setDiskSeries] = useState(DEFAULT_DISK_SERIES);
  const [retrying, setRetrying] = useState(false);
  const [speedUnit, setSpeedUnit] = useSpeedUnit();

  const toggleDiskSeries = (key: DiskSeriesKey) =>
    setDiskSeries((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const fleet = useDevices(initialDevices);
  const devices = fleet.devices;
  // The fleet view is always selectable; a device from the URL loads right
  // away, and the list only overrides it once it arrives without that device.
  const deviceIp = devices
    ? resolveDeviceSelection(devices, selection)
    : selection;
  const allDevices = deviceIp === ALL_DEVICES;
  const device = allDevices
    ? undefined
    : devices?.find((item) => item.device_ip === deviceIp);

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

  const deviceName =
    device?.device_name ?? (allDevices ? ALL_DEVICES_NAME : undefined);
  useEffect(() => {
    document.title = pageTitle(deviceName);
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
        // The samples stay in bytes/s; only the scale and the labels change.
        units: SPEED_UNIT_SIZES[speedUnit],
        format: (value) => formatSpeed(value, speedUnit),
      }),
    [speed, hours, speedUnit],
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
        // The fleet total can exceed 100%; let the scale follow the data.
        max: allDevices ? undefined : 100,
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
  }, [hardware, hours, memoryTotal, allDevices]);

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
          charts: buildDiskCharts(disk.data, diskSeries, {
            hours: disks.query.hours,
            now: disks.fetchedAt,
            allDevices,
          }),
        };
      }),
    [disks, diskSeries, allDevices],
  );

  const speedPoints = speed?.payload ?? [];
  const latestSpeed = speedPoints.at(-1);
  const hardwarePoints = hardware?.payload ?? [];
  const speedText = (bytesPerSec: number) =>
    formatSpeed(bytesPerSec, speedUnit);

  const figures: StatFigure[] = [
    {
      label: "Download",
      value: latestSpeed && speedText(latestSpeed.totalDownSpeed),
      sub:
        latestSpeed &&
        `Avg ${speedText(averageBy(speedPoints, (p) => p.totalDownSpeed))}`,
      note: yesterday && `Yesterday ${formatBytes(yesterday.downBytes)}`,
    },
    {
      label: "Upload",
      value: latestSpeed && speedText(latestSpeed.totalUpSpeed),
      sub:
        latestSpeed &&
        `Avg ${speedText(averageBy(speedPoints, (p) => p.totalUpSpeed))}`,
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
      // The fleet adds the per-device percentages; say so instead of
      // presenting the total as a normalized fleet percentage.
      note: allDevices ? "Total across devices" : undefined,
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
  // the previous device stays dimmed below until this one loads. A snapshot
  // of the previous range still does: line status does not depend on it.
  const details: string[] = [];
  if (allDevices && devices) {
    details.push(`${devices.length} devices`);
  }
  if (speed?.device === deviceIp) {
    if (latestSpeed) {
      const bucketMs = getBucketMinutes(speed.query.hours) * 60_000;
      const bucketEnd = Math.min(
        timeOf(latestSpeed) + bucketMs,
        speed.fetchedAt,
      );
      details.push(
        speed.fetchedAt - bucketEnd > STATUS_GRACE_MS
          ? `No line status since ${formatClock(bucketEnd)}`
          : `${latestSpeed.connectedLine} of ${latestSpeed.totalLine} lines connected`,
      );
    } else {
      details.push("No line status in range");
    }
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
  if (
    [data.speed, data.hardware, data.disks, data.events].some((r) => r.stale)
  ) {
    freshness = "Dimmed figures are still from the previous selection.";
  } else if (data.updatedAt !== undefined) {
    freshness = `The figures below are from the last successful load at ${formatClock(data.updatedAt)}.`;
  }

  // A section dims while it shows another selection's figures, and stays
  // dimmed until the whole new selection has arrived.
  const held = (resource: { stale: boolean }) =>
    resource.stale || data.switching;

  const latestDownload = latestSpeed
    ? speedText(latestSpeed.totalDownSpeed)
    : "–";
  const latestUpload = latestSpeed
    ? speedText(latestSpeed.totalUpSpeed)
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
              The daemon has recorded no device in MongoDB yet. Devices appear
              here once it starts with them in its config.
            </p>
          </header>
        ) : (
          <DeviceHeader
            deviceIp={deviceIp}
            deviceName={deviceName}
            dry={device?.dry ?? false}
            disable={device?.disable ?? false}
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
              dimmed={held(data.speed) || held(data.hardware)}
            />
            <SpeedSection
              model={speedModel}
              loading={data.speed.loading}
              dimmed={held(data.speed)}
              context={[
                deviceName,
                allDevices ? "combined" : deviceIp,
                rangeLabel(hours),
              ]
                .filter(Boolean)
                .join(" · ")}
              download={latestDownload}
              upload={latestUpload}
              unit={speedUnit}
              onUnitChange={setSpeedUnit}
              hours={hours}
              onHoursChange={setHours}
            />
            <UsageSections
              cpuModel={cpuModel}
              memoryModel={memoryModel}
              cpuNote={
                latestHardware &&
                `${allDevices ? "Total across devices · " : ""}Now ${formatPercent(
                  latestHardware.cpuUsage,
                )} · Avg ${formatPercent(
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
              dimmed={held(data.hardware)}
            />
            <DisksSection
              disks={diskViews}
              shown={diskSeries}
              onToggle={toggleDiskSeries}
              allDevices={allDevices}
              dimmed={held(data.disks)}
            />
            <EventsSection
              response={events?.payload}
              view={events ? `${events.device}|${events.query.hours}` : ""}
              rangeLabel={rangeLabel(events?.query.hours ?? hours)}
              allDevices={allDevices}
              dry={device?.dry ?? false}
              disable={device?.disable ?? false}
              dimmed={held(data.events)}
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
