"use client";

import { useLocale } from "@/components/LocaleProvider";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { ChartModel } from "@/lib/chart";
import { formatBytes, formatPercent } from "@/lib/format";
import type { HardwareSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import TimeChart from "./TimeChart";

interface UsageSectionsProps {
  cpuModel: ChartModel;
  memoryModel: ChartModel;
  stats?: HardwareSummary | null;
  allDevices: boolean;
  /** The newest memory reading; omitted before data loads. */
  memory?: { used: string; total: string; percent: number };
  loading: boolean;
  dimmed: boolean;
  error?: boolean;
  onRetry?: () => void;
}

/** CPU and memory side by side in responsive cards. */
export default function UsageSections({
  cpuModel,
  memoryModel,
  stats,
  allDevices,
  memory,
  loading,
  dimmed,
  error,
  onRetry,
}: UsageSectionsProps) {
  const { messages } = useLocale();
  const memoryHigh = memory !== undefined && memory.percent > 90;
  const cards = [
    {
      id: "cpu-title",
      heading: allDevices
        ? messages.overview.cpuSum
        : messages.usage.cpuHeading,
      chartTitle: messages.usage.cpuChartTitle,
      model: cpuModel,
      summary: stats?.cpuUsage ? (
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {allDevices && messages.usage.combinedPrefix}
          {messages.usage.cpuSummary(
            formatPercent(stats.cpuUsage.average),
            formatPercent(stats.cpuUsage.peak),
            formatPercent(stats.cpuUsage.p95),
          )}
        </span>
      ) : null,
    },
    {
      id: "memory-title",
      heading: messages.usage.memoryHeading,
      chartTitle: messages.usage.memoryChartTitle,
      model: memoryModel,
      summary:
        memory || stats?.memUsed ? (
          <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs tabular-nums text-muted-foreground">
            {stats?.memUsed && (
              <span>
                {messages.usage.memorySummary(
                  formatBytes(stats.memUsed.average),
                  formatBytes(stats.memUsed.peak),
                )}
              </span>
            )}
            {memory && (
              <>
                <Progress
                  className="h-1.5 w-16"
                  value={memory.percent}
                  indicatorClassName={
                    memoryHigh ? "bg-warning" : "bg-series-accent"
                  }
                  aria-label={messages.usage.memoryProgressAriaLabel(
                    memory.used,
                    memory.total,
                  )}
                />
                <span
                  className={cn(
                    "font-medium",
                    memoryHigh ? "text-warning" : "text-foreground",
                  )}
                >
                  {memory.percent.toFixed(1)}%
                </span>
              </>
            )}
          </div>
        ) : null,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {cards.map((card) => (
        <section key={card.id} className="min-w-0" aria-labelledby={card.id}>
          <Card className="h-full">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border/60 [.border-b]:pb-4">
              <CardTitle className="text-base">
                <h2 id={card.id}>{card.heading}</h2>
              </CardTitle>
              {card.summary}
            </CardHeader>
            <CardContent className="mt-auto">
              <TimeChart
                model={card.model}
                title={card.chartTitle}
                height="180px"
                loading={loading}
                error={error}
                onRetry={onRetry}
                dimmed={dimmed}
              />
            </CardContent>
          </Card>
        </section>
      ))}
    </div>
  );
}
