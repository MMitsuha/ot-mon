import type { DeviceInfo, HardwareHistory, SpeedSummary } from "@/lib/types";
import type { SpeedUnit } from "@/lib/speed-unit";
import { formatBytes, formatPercent, formatSpeed } from "@/lib/format";
import { usagePercent } from "@/lib/metrics";

export function overviewFigures(
  summary: SpeedSummary | undefined,
  hardware: HardwareHistory | undefined,
  unit: SpeedUnit,
) {
  const latest = summary?.latest;
  const { current, summary: stats } = hardware ?? {};
  const speed = (rate: number) => formatSpeed(rate, unit);
  const inactive =
    latest && Math.max(0, latest.totalLine - latest.connectedLine);

  return [
    {
      label: "Download",
      value: latest ? speed(latest.totalDownSpeed) : undefined,
      sub: summary && `Avg ${speed(summary.down.average)}`,
      note: summary && `Peak ${speed(summary.down.peak)}`,
    },
    {
      label: "Upload",
      value: latest ? speed(latest.totalUpSpeed) : undefined,
      sub: summary && `Avg ${speed(summary.up.average)}`,
      note: summary && `Peak ${speed(summary.up.peak)}`,
    },
    {
      label: "Lines",
      value: latest ? String(latest.connectedLine) : undefined,
      unit: latest ? `/ ${latest.totalLine}` : undefined,
      sub:
        summary?.onlineRate != null
          ? `${formatPercent(summary.onlineRate)} online in range`
          : "Connected / Total",
      note: inactive == null ? undefined : `${inactive} not connected`,
    },
    {
      label: "CPU",
      value:
        current?.cpuUsage != null ? formatPercent(current.cpuUsage) : undefined,
      sub: stats?.cpuUsage
        ? `Avg ${formatPercent(stats.cpuUsage.average)}`
        : undefined,
      note: stats?.cpuUsage
        ? `Peak ${formatPercent(stats.cpuUsage.peak)}`
        : undefined,
    },
    {
      label: "Memory",
      value:
        current?.memUsed != null ? formatBytes(current.memUsed) : undefined,
      sub:
        current && current.memTotal > 0
          ? `Total ${formatBytes(current.memTotal)}`
          : undefined,
      note:
        current?.memUsed != null && current.memTotal > 0
          ? `${formatPercent(usagePercent(current.memUsed, current.memTotal))} used`
          : undefined,
    },
  ];
}

/** Include monitored devices that never reported in this range as zero coverage. */
export function samplingStatus(
  summary: SpeedSummary | null,
  devices: readonly DeviceInfo[],
) {
  const monitored = devices.filter((device) => !device.disable);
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
