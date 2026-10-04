"use client";

import { useMemo } from "react";
import SpeedChart from "./charts/SpeedChart";
import UsageChart from "./charts/UsageChart";
import ChartCard from "./ChartCard";
import CapacityBar from "./CapacityBar";
import DashboardControls from "./DashboardControls";
import DashboardStats from "./DashboardStats";
import DiskCard from "./DiskCard";
import SpeedLegend from "./SpeedLegend";
import { CpuIcon, MemoryIcon, SpeedIcon } from "./icons";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { formatBytes } from "@/lib/format";
import { averageBy, maximum } from "@/lib/metrics";

export default function Dashboard() {
  const {
    devices,
    selectedDevice,
    setSelectedDevice,
    hours,
    setHours,
    speedData,
    hwData,
    diskData,
    yesterdayTotal,
    isLoading,
    error,
    retry,
  } = useDashboardData();

  // Derived stats
  const latest = speedData.length > 0 ? speedData[speedData.length - 1] : null;
  const latestHw = hwData.length > 0 ? hwData[hwData.length - 1] : null;

  const { avgDown, avgUp } = useMemo(() => {
    return {
      avgDown: averageBy(speedData, (point) => point.totalDownSpeed),
      avgUp: averageBy(speedData, (point) => point.totalUpSpeed),
    };
  }, [speedData]);

  const { avgCpu, avgMemUsed } = useMemo(() => {
    return {
      avgCpu: averageBy(hwData, (point) => point.cpuUsage),
      avgMemUsed: averageBy(hwData, (point) => point.memUsed),
    };
  }, [hwData]);

  const cpuChartData = useMemo(
    () => hwData.map((d) => ({ timestamp: d.timestamp, value: d.cpuUsage })),
    [hwData],
  );
  const memChartData = useMemo(
    () => hwData.map((d) => ({ timestamp: d.timestamp, value: d.memUsed })),
    [hwData],
  );
  const memChartDomain = useMemo<[number, number]>(() => {
    const max = maximum(
      hwData.flatMap((point) => [point.memTotal, point.memUsed]),
    );
    return [0, Math.max(max, 1)];
  }, [hwData]);

  return (
    <div className="space-y-6">
      <DashboardControls
        devices={devices}
        selectedDevice={selectedDevice}
        onSelectDevice={setSelectedDevice}
        hours={hours}
        onSelectHours={setHours}
        isLoading={isLoading}
      />

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-900 bg-red-950/30 px-4 py-3 text-sm text-red-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void retry()}
            className="shrink-0 rounded border border-red-800 px-3 py-1 text-xs hover:bg-red-900/40"
          >
            Retry
          </button>
        </div>
      )}

      <DashboardStats
        latestSpeed={latest}
        latestHardware={latestHw}
        avgDown={avgDown}
        avgUp={avgUp}
        avgCpu={avgCpu}
        avgMemUsed={avgMemUsed}
        yesterdayTotal={yesterdayTotal}
      />

      <ChartCard
        title="Speed"
        icon={<SpeedIcon />}
        legend={<SpeedLegend />}
        fullscreenable
      >
        {({ isFullscreen }) => (
          <SpeedChart
            data={speedData}
            avgDown={avgDown}
            avgUp={avgUp}
            hours={hours}
            fullscreen={isFullscreen}
          />
        )}
      </ChartCard>

      <ChartCard title="CPU Usage" icon={<CpuIcon />}>
        <UsageChart
          data={cpuChartData}
          color="var(--color-cpu)"
          label="CPU"
          avg={avgCpu}
          hours={hours}
        />
      </ChartCard>

      <ChartCard
        title="Memory Usage"
        icon={<MemoryIcon />}
        actions={
          latestHw ? (
            <CapacityBar used={latestHw.memUsed} total={latestHw.memTotal} />
          ) : null
        }
      >
        <UsageChart
          data={memChartData}
          color="var(--color-memory)"
          label="Memory"
          avg={avgMemUsed}
          hours={hours}
          domain={memChartDomain}
          formatter={formatBytes}
        />
      </ChartCard>

      {diskData.map((disk) => (
        <DiskCard key={disk.sn} disk={disk} hours={hours} />
      ))}
    </div>
  );
}
