"use client";

import { HardDrive } from "lucide-react";
import { useLocale } from "@/components/LocaleProvider";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { SeriesTone } from "@/lib/chart";
import {
  DISK_CHARTS,
  type DiskSeriesKey,
  type DiskView,
} from "@/lib/disk-charts";
import { cn } from "@/lib/utils";
import Legend from "./Legend";
import TimeChart from "./TimeChart";

const TONE_INDICATOR: Record<SeriesTone, string> = {
  accent: "bg-series-accent",
  ink: "bg-series-ink",
  blue: "bg-series-blue",
};

interface DisksSectionProps {
  /** Undefined until the first response arrives. */
  disks: readonly DiskView[] | undefined;
  /** The series every disk's charts plot. */
  shown: ReadonlySet<DiskSeriesKey>;
  onToggle: (key: DiskSeriesKey) => void;
  /** The series combines every device's disks. */
  allDevices: boolean;
  dimmed: boolean;
}

export default function DisksSection({
  disks,
  shown,
  onToggle,
  allDevices,
  dimmed,
}: DisksSectionProps) {
  const { messages } = useLocale();
  return (
    <section aria-labelledby="disks-title">
      <Card className="gap-0 py-0">
        <CardHeader
          className={cn(
            "flex flex-col gap-4 py-5 xl:flex-row xl:flex-wrap xl:items-center xl:justify-between",
            disks !== undefined && "border-b border-border [.border-b]:pb-5",
          )}
        >
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base">
              <h2 id="disks-title" className="flex items-center gap-2">
                <HardDrive
                  className="size-4 text-muted-foreground"
                  aria-hidden="true"
                />
                {messages.disks.title}
              </h2>
            </CardTitle>
            {disks ? (
              <CardDescription className="tabular-nums">
                {allDevices
                  ? disks[0]?.utilContributors != null
                    ? messages.disks.contributors(disks[0].utilContributors)
                    : messages.disks.combinedAcrossDevices
                  : messages.disks.diskCount(disks.length)}
              </CardDescription>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 max-sm:grid max-sm:grid-cols-1">
            {DISK_CHARTS.map((chart) => {
              const selected = chart.series
                .filter((series) => shown.has(series.key))
                .map((series) => series.key);
              const labelId = `disk-series-${chart.key}`;

              return (
                <div
                  key={chart.key}
                  className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-start max-sm:gap-1"
                >
                  <span
                    id={labelId}
                    className="text-xs font-medium uppercase tracking-wider text-muted-foreground"
                  >
                    {messages.disks.charts[chart.key]}
                  </span>
                  <ToggleGroup
                    type="multiple"
                    variant="outline"
                    size="sm"
                    aria-labelledby={labelId}
                    value={selected}
                    onValueChange={(nextValues) => {
                      const nextSet = new Set(nextValues);
                      for (const series of chart.series) {
                        if (shown.has(series.key) !== nextSet.has(series.key)) {
                          onToggle(series.key);
                        }
                      }
                    }}
                  >
                    {chart.series.map((series) => (
                      <ToggleGroupItem
                        key={series.key}
                        value={series.key}
                        className="group/item gap-1.5 px-2.5 data-[state=on]:font-medium"
                      >
                        <span
                          className={cn(
                            "size-2 shrink-0 rounded-full transition-opacity group-data-[state=off]/item:opacity-40",
                            TONE_INDICATOR[series.tone],
                          )}
                          aria-hidden="true"
                        />
                        {allDevices && series.key === "util"
                          ? messages.disks.utilSum
                          : messages.disks.series[series.key]}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
              );
            })}
          </div>
        </CardHeader>

        {disks ? (
          <CardContent className="py-6">
            {disks.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {allDevices
                  ? messages.disks.emptyAllDevices
                  : messages.disks.emptySingleDevice}
              </p>
            ) : (
              <div className="divide-y divide-border">
                {disks.map((disk) => {
                  const high = disk.percent > 90;
                  return (
                    <article
                      key={disk.sn}
                      aria-label={messages.disks.diskAriaLabel(disk.sn)}
                      className="grid grid-cols-1 gap-6 py-6 first:pt-0 last:pb-0 lg:grid-cols-[280px_minmax(0,1fr)]"
                    >
                      <div className="flex min-w-0 flex-col gap-4">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="min-w-0 font-mono text-base font-semibold tracking-tight tabular-nums break-all">
                            {disk.sn}
                          </span>
                          {disk.type ? (
                            <Badge
                              variant="secondary"
                              className="font-mono text-[11px]"
                            >
                              {disk.type}
                            </Badge>
                          ) : null}
                        </div>

                        <div className="flex flex-col gap-2">
                          <div className="flex items-baseline justify-between gap-2 font-mono text-xs tabular-nums">
                            <span className="text-muted-foreground">
                              {disk.capacity}
                            </span>
                            <span
                              className={cn(
                                "font-medium",
                                high ? "text-warning" : "text-foreground",
                              )}
                            >
                              {disk.percent.toFixed(1)}%
                            </span>
                          </div>
                          <Progress
                            value={disk.percent}
                            className="h-1.5"
                            indicatorClassName={
                              high ? "bg-warning" : "bg-series-accent"
                            }
                            aria-label={messages.disks.spaceProgressAriaLabel(
                              disk.sn,
                            )}
                          />
                        </div>

                        <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                          {disk.metrics.map((metric) => (
                            <div
                              key={metric.label}
                              className="flex flex-col gap-0.5 border-t border-border pt-2"
                            >
                              <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                                {metric.label}
                              </dt>
                              <dd className="font-mono text-base font-medium tabular-nums text-foreground">
                                {metric.value}
                              </dd>
                              {metric.peak && (
                                <dd className="text-xs tabular-nums text-muted-foreground">
                                  {messages.disks.peakLabel(metric.peak)}
                                  {metric.p95 && (
                                    <span className="block">
                                      {messages.disks.p95Label(metric.p95)}
                                    </span>
                                  )}
                                </dd>
                              )}
                            </div>
                          ))}
                        </dl>
                      </div>

                      <div className="flex min-w-0 flex-col gap-5">
                        {disk.charts.map((chart) => (
                          <div
                            key={chart.key}
                            className="flex min-w-0 flex-col gap-2"
                          >
                            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                              <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                                {chart.title}
                              </span>
                              <Legend items={chart.model.series} />
                            </div>
                            <TimeChart
                              model={chart.model}
                              title={messages.disks.chartAriaLabel(
                                allDevices,
                                disk.sn,
                                chart.title,
                              )}
                              height={
                                disk.charts.length > 1 ? "150px" : "200px"
                              }
                              dimmed={dimmed}
                            />
                          </div>
                        ))}
                        {disk.charts.length === 0 ? (
                          <div className="flex min-h-[120px] items-center justify-center rounded-lg border border-dashed border-border p-6 text-center">
                            <p className="text-sm text-muted-foreground">
                              {messages.disks.pickSeriesHint}
                            </p>
                          </div>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </CardContent>
        ) : null}
      </Card>
    </section>
  );
}
