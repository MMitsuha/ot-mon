import CapacityBar from "./CapacityBar";
import ChartCard from "./ChartCard";
import DiskChart from "./charts/DiskChart";
import { DiskIcon } from "./icons";
import type { PerDiskSeries } from "@/lib/types";

interface DiskCardProps {
  disk: PerDiskSeries;
  hours: number;
}

export default function DiskCard({ disk, hours }: DiskCardProps) {
  const latestDiskUsed =
    disk.data.length > 0 ? disk.data[disk.data.length - 1].used : 0;

  return (
    <ChartCard
      title={
        <div className="flex min-w-0 items-center gap-3">
          <span className="min-w-0 truncate font-mono text-[#ededed]">
            {disk.sn}
          </span>
          {disk.diskType && (
            <span className="rounded bg-[#222] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[#888]">
              {disk.diskType}
            </span>
          )}
        </div>
      }
      icon={<DiskIcon />}
      actions={<CapacityBar used={latestDiskUsed} total={disk.total} />}
    >
      <DiskChart data={disk.data} hours={hours} />
    </ChartCard>
  );
}
