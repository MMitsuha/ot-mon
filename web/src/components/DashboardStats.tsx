import StatCard from "./StatCard";
import { formatBytes, formatPercent, formatSpeed } from "@/lib/format";
import type {
  HardwareDataPoint,
  SpeedDataPoint,
  YesterdayTotal,
} from "@/lib/types";

interface DashboardStatsProps {
  /** Newest speed bucket; `null` while the range has no samples. */
  latestSpeed: SpeedDataPoint | null;
  /** Newest hardware bucket; `null` while the range has no samples. */
  latestHardware: HardwareDataPoint | null;
  avgDown: number;
  avgUp: number;
  avgCpu: number;
  avgMemUsed: number;
  yesterdayTotal?: YesterdayTotal;
}

export default function DashboardStats({
  latestSpeed,
  latestHardware,
  avgDown,
  avgUp,
  avgCpu,
  avgMemUsed,
  yesterdayTotal,
}: DashboardStatsProps) {
  const yesterday =
    yesterdayTotal && yesterdayTotal.sampleCount > 0 ? yesterdayTotal : null;

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      <StatCard
        label="Download"
        value={latestSpeed ? formatSpeed(latestSpeed.totalDownSpeed) : "-"}
        sub={latestSpeed ? `Avg ${formatSpeed(avgDown)}` : undefined}
        note={
          yesterday ? `Yesterday ${formatBytes(yesterday.downBytes)}` : undefined
        }
      />
      <StatCard
        label="Upload"
        value={latestSpeed ? formatSpeed(latestSpeed.totalUpSpeed) : "-"}
        sub={latestSpeed ? `Avg ${formatSpeed(avgUp)}` : undefined}
        note={
          yesterday ? `Yesterday ${formatBytes(yesterday.upBytes)}` : undefined
        }
      />
      <StatCard
        label="Lines"
        value={
          latestSpeed
            ? `${latestSpeed.connectedLine}/${latestSpeed.totalLine}`
            : "-"
        }
        sub="Connected / Total"
      />
      <StatCard
        label="CPU"
        value={latestHardware ? formatPercent(latestHardware.cpuUsage) : "-"}
        sub={latestHardware ? `Avg ${formatPercent(avgCpu)}` : undefined}
      />
      <StatCard
        label="Memory"
        value={latestHardware ? formatBytes(latestHardware.memUsed) : "-"}
        sub={latestHardware ? `Avg ${formatBytes(avgMemUsed)}` : undefined}
      />
    </div>
  );
}
