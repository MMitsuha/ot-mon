"use client";

import { Server } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  REFRESH_INTERVAL_MS,
  useDeviceData,
  useDevices,
  useLoginRedirect,
} from "@/hooks/use-dashboard-data";
import { useSpeedUnit } from "@/hooks/use-speed-unit";
import { ALL_DEVICES } from "@/lib/all-devices";
import { buildChart, type SeriesSpec } from "@/lib/chart";
import {
  dashboardSearch,
  pageTitle,
  resolveDeviceSelection,
} from "@/lib/dashboard";
import {
  buildDiskView,
  DEFAULT_DISK_SERIES,
  type DiskSeriesKey,
} from "@/lib/disk-charts";
import {
  formatBytes,
  formatClock,
  formatDateTime,
  formatPercent,
  formatSpeed,
  formatWholePercent,
} from "@/lib/format";
import { describeRequestError } from "@/lib/http";
import { usagePercent } from "@/lib/metrics";
import { overviewFigures, samplingStatus } from "@/lib/overview";
import { SPEED_UNIT_SIZES } from "@/lib/speed-unit";
import { type DashboardHours, rangeLabel } from "@/lib/time-range";
import type {
  DeviceInfo,
  HardwareDataPoint,
  SpeedDataPoint,
} from "@/lib/types";
import { ChartCursorProvider } from "./ChartCursor";
import DeviceHeader from "./DeviceHeader";
import DisksSection from "./DisksSection";
import ErrorBanner from "./ErrorBanner";
import EventsSection from "./EventsSection";
import LinesSection from "./LinesSection";
import TrafficSection from "./TrafficSection";
import SpeedSection from "./SpeedSection";
import StatFigures from "./StatFigures";
import TopNav from "./TopNav";
import UsageSections from "./UsageSections";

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
  const { locale, messages } = useLocale();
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
    device?.device_name ??
    (allDevices ? messages.common.allDevices : undefined);
  useEffect(() => {
    document.title = pageTitle(deviceName);
  }, [deviceName]);

  const speed = data.speed.snapshot;
  const hardware = data.hardware.snapshot;
  const disks = data.disks.snapshot;
  const events = data.events.snapshot;
  const summary = speed?.payload.summary ?? undefined;
  const hardwareStats = hardware?.payload.summary;
  const latestHardware = hardware?.payload.current;
  const speedPoints = speed?.payload.points ?? [];
  const latest = summary?.latest;
  const download = latest
    ? formatSpeed(latest.totalDownSpeed, speedUnit)
    : undefined;
  const upload = latest
    ? formatSpeed(latest.totalUpSpeed, speedUnit)
    : undefined;
  const figures = overviewFigures(
    summary,
    hardware?.payload,
    speedUnit,
    locale,
  );

  const speedModel = useMemo(
    () =>
      buildChart({
        points: speed?.payload.points ?? [],
        time: timeOf,
        averageLabelPrefix: messages.common.avg,
        series: [
          {
            ...SPEED_SERIES[0],
            label: messages.common.download,
            average: summary?.down.average,
          },
          {
            ...SPEED_SERIES[1],
            label: messages.common.upload,
            average: summary?.up.average,
          },
        ],
        hours: speed?.query.hours ?? hours,
        now: speed ? Date.parse(speed.payload.asOf) : 0,
        // The samples stay in bytes/s; only the scale and the labels change.
        units: SPEED_UNIT_SIZES[speedUnit],
        format: (value) => formatSpeed(value, speedUnit),
      }),
    [speed, hours, speedUnit, summary, messages],
  );

  const [cpuModel, memoryModel] = useMemo(() => {
    const common = {
      points: hardware?.payload.points ?? [],
      time: timeOf,
      hours: hardware?.query.hours ?? hours,
      now: hardware ? Date.parse(hardware.payload.asOf) : 0,
      averageLabelPrefix: messages.common.avg,
    };
    return [
      buildChart({
        ...common,
        series: [
          {
            ...CPU_SERIES[0],
            label: messages.common.cpu,
            average: hardwareStats?.cpuUsage?.average,
          },
        ],
        // The fleet total can exceed 100%; let the scale follow the data.
        max: allDevices ? undefined : 100,
        format: formatPercent,
        formatTick: formatWholePercent,
      }),
      buildChart({
        ...common,
        series: [
          {
            ...MEMORY_SERIES[0],
            label: messages.common.memory,
            average: hardwareStats?.memUsed?.average,
          },
        ],
        max: Math.max(0, ...common.points.map((point) => point.memTotal)),
        units: [1024 ** 2, 1024 ** 3],
        format: formatBytes,
      }),
    ];
  }, [hardware, hours, allDevices, hardwareStats, messages]);

  const diskViews = useMemo(
    () =>
      disks?.payload.map((disk) =>
        buildDiskView(
          disk,
          diskSeries,
          {
            hours: disks.query.hours,
            now: disks.fetchedAt,
            allDevices,
          },
          locale,
        ),
      ),
    [disks, diskSeries, allDevices, locale],
  );

  const memory =
    latestHardware?.memUsed != null && latestHardware.memTotal > 0
      ? {
          used: formatBytes(latestHardware.memUsed),
          total: formatBytes(latestHardware.memTotal),
          percent: usagePercent(
            latestHardware.memUsed,
            latestHardware.memTotal,
          ),
        }
      : undefined;

  const details: string[] = [];
  if (speed && !data.speed.stale) {
    const sampling = samplingStatus(
      summary ?? null,
      allDevices ? (devices ?? []) : [],
    );
    if (allDevices && devices) {
      details.push(
        sampling.monitored
          ? messages.header.reporting(sampling.reporting, sampling.monitored)
          : messages.header.noMonitoredDevices,
      );
      if (sampling.missing.length) {
        details.push(
          messages.header.noRecentSample(
            sampling.missing.map((d) => d.device_name),
          ),
        );
      }
    }
    const last = summary?.lastSample ?? device?.lastSample;
    if (last) {
      details.push(messages.header.lastSample(formatDateTime(Date.parse(last))));
    }
    const coverage = allDevices ? sampling.coverage : summary?.coverage;
    if (!summary) details.push(messages.header.noSamplesInRange);
    else if (coverage != null)
      details.push(messages.header.coverage(formatPercent(coverage)));
    if (!allDevices && summary && !latest && !device?.disable) {
      details.push(messages.header.noSamplesLast5Min);
    }
  }
  if (data.updatedAt !== undefined) {
    details.push(
      error
        ? messages.header.lastUpdated(formatClock(data.updatedAt))
        : messages.header.updatedRefresh(
            formatClock(data.updatedAt),
            REFRESH_INTERVAL_MS / 1000,
          ),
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
  const freshness = data.stale
    ? messages.dashboard.freshnessStale
    : data.updatedAt !== undefined
      ? messages.dashboard.freshnessLastLoad(formatClock(data.updatedAt))
      : messages.dashboard.freshnessNone;

  // A section dims while it shows another selection's figures, and stays
  // dimmed until the whole new selection has arrived.
  const held = (resource: { stale: boolean }) =>
    resource.stale || data.switching;

  const noDevices = devices !== undefined && devices.length === 0;
  const dry = device?.dry ?? false;
  const disable = device?.disable ?? false;

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <TopNav
        devices={devices ?? []}
        deviceIp={deviceIp}
        hours={hours}
        onSelectDevice={setSelection}
        canSignOut={canSignOut}
      />

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 sm:gap-8 sm:px-6 sm:py-8">
        {error ? (
          <ErrorBanner
            detail={messages.dashboard.errorDetail(
              describeRequestError(error, locale),
              freshness,
            )}
            retrying={retrying}
            onRetry={() => void retry()}
          />
        ) : null}

        {noDevices ? (
          <Card className="border-dashed">
            <CardContent className="flex flex-col items-center justify-center py-10 text-center">
              <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Server className="size-5" aria-hidden="true" />
              </div>
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                {messages.dashboard.noDevicesTitle}
              </h1>
              <p className="mt-2 max-w-md text-sm text-muted-foreground">
                {messages.dashboard.noDevicesDescription}
              </p>
            </CardContent>
          </Card>
        ) : (
          <>
            <DeviceHeader
              deviceIp={deviceIp}
              deviceName={deviceName}
              dry={dry}
              disable={disable}
              details={details}
              loading={fleet.loading || data.loading || retrying}
              hours={hours}
              onHoursChange={setHours}
            />

            {deviceIp ? (
              <ChartCursorProvider key={deviceIp}>
                <StatFigures
                  figures={figures}
                  dimmed={held(data.speed) || held(data.hardware)}
                />
                <SpeedSection
                  model={speedModel}
                  points={speedPoints}
                  summary={summary}
                  markers={
                    !data.events.error &&
                    events?.device === speed?.device &&
                    events?.query.hours === speed?.query.hours
                      ? events?.payload.markers
                      : undefined
                  }
                  loading={data.speed.loading}
                  dimmed={held(data.speed)}
                  context={[
                    deviceName,
                    allDevices ? messages.common.combined : deviceIp,
                    rangeLabel(hours),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  download={download ?? "–"}
                  upload={upload ?? "–"}
                  unit={speedUnit}
                  onUnitChange={setSpeedUnit}
                  hours={hours}
                  onHoursChange={setHours}
                />
                <TrafficSection device={deviceIp} />
                <LinesSection
                  device={deviceIp}
                  hours={hours}
                  unit={speedUnit}
                />
                <UsageSections
                  cpuModel={cpuModel}
                  memoryModel={memoryModel}
                  stats={hardwareStats}
                  allDevices={allDevices}
                  memory={memory}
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
                  device={deviceIp}
                  hours={hours}
                  response={events?.payload}
                  view={events ? `${events.device}|${events.query.hours}` : ""}
                  rangeLabel={rangeLabel(events?.query.hours ?? hours)}
                  allDevices={allDevices}
                  dry={dry}
                  disable={disable}
                  dimmed={held(data.events)}
                />
              </ChartCursorProvider>
            ) : null}
          </>
        )}
      </main>

      <footer className="w-full">
        <div className="mx-auto max-w-7xl px-4 pb-8 sm:px-6">
          <Separator className="mb-4" />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{messages.dashboard.footerBrand}</span>
            <span>{messages.dashboard.footerRetention}</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
