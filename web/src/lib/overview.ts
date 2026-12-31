import type { DeviceInfo, HardwareHistory, SpeedSummary } from "@/lib/types";
import type { SpeedUnit } from "@/lib/speed-unit";
import { formatBytes, formatPercent, formatSpeed } from "@/lib/format";
import { DEFAULT_LOCALE, getMessages, type Locale } from "@/lib/i18n";
import { usagePercent } from "@/lib/metrics";

export function overviewFigures(
  summary: SpeedSummary | undefined,
  hardware: HardwareHistory | undefined,
  unit: SpeedUnit,
  locale: Locale = DEFAULT_LOCALE,
  fleet = false,
) {
  const { common, overview, dashboard } = getMessages(locale);
  const latest = summary?.latest;
  const { current, summary: stats } = hardware ?? {};
  const speed = (rate: number) => formatSpeed(rate, unit);
  const inactive =
    latest && Math.max(0, latest.totalLine - latest.connectedLine);

  return [
    {
      id: "lines",
      label: overview.online,
      value:
        summary?.onlineRate != null
          ? formatPercent(summary.onlineRate)
          : undefined,
      sub: latest
        ? dashboard.currentLines(
            `${latest.connectedLine} / ${latest.totalLine}`,
          )
        : undefined,
      note: inactive ? overview.notConnected(inactive) : undefined,
      warning: Boolean(inactive),
    },
    {
      id: "download",
      label: common.download,
      value: latest ? speed(latest.totalDownSpeed) : undefined,
      sub: summary && overview.avg(speed(summary.down.average)),
      note: summary && overview.peak(speed(summary.down.peak)),
    },
    {
      id: "upload",
      label: common.upload,
      value: latest ? speed(latest.totalUpSpeed) : undefined,
      sub: summary && overview.avg(speed(summary.up.average)),
      note: summary && overview.peak(speed(summary.up.peak)),
    },
    {
      id: "cpu",
      label: fleet ? overview.cpuSum : common.cpu,
      value:
        current?.cpuUsage != null ? formatPercent(current.cpuUsage) : undefined,
      sub: stats?.cpuUsage
        ? overview.avg(formatPercent(stats.cpuUsage.average))
        : undefined,
      note: stats?.cpuUsage
        ? overview.peak(formatPercent(stats.cpuUsage.peak))
        : undefined,
    },
    {
      id: "memory",
      label: common.memory,
      value:
        current?.memUsed != null ? formatBytes(current.memUsed) : undefined,
      sub:
        current && current.memTotal > 0
          ? overview.totalMemory(formatBytes(current.memTotal))
          : undefined,
      note:
        current?.memUsed != null && current.memTotal > 0
          ? overview.memoryUsed(
              formatPercent(usagePercent(current.memUsed, current.memTotal)),
            )
          : undefined,
    },
  ];
}

/** Include monitored devices that never reported in this range as zero coverage. */
export function samplingStatus(
  summary: SpeedSummary | null,
  devices: readonly DeviceInfo[],
) {
  const monitored = devices.filter(
    (device) => !device.disable && device.configured !== false,
  );
  const reporting = new Set(summary?.reporting);
  const missing = monitored.filter(
    (device) => !reporting.has(device.device_ip),
  );
  const covered = new Map(
    summary?.coverageByDevice.map(({ device, percent }) => [device, percent]),
  );
  const coverage = monitored.length
    ? monitored.reduce((sum, d) => sum + (covered.get(d.device_ip) ?? 0), 0) /
      monitored.length
    : null;
  return {
    monitored: monitored.length,
    reporting: monitored.length - missing.length,
    missing,
    coverage,
  };
}
