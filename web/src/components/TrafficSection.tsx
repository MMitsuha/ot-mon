"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useTraffic } from "@/hooks/use-traffic";
import { niceMax } from "@/lib/chart";
import { formatBytes, formatMonthDay, formatPercent } from "@/lib/format";
import { describeRequestError } from "@/lib/http";
import type {
  TrafficDay,
  TrafficDevice,
  TrafficPeriod,
  TrafficResponse,
} from "@/lib/types";
import { trafficTotal, uploadShares } from "@/lib/traffic";
import { cn } from "@/lib/utils";
import Legend from "./Legend";

const SERIES = [
  { label: "Download", tone: "ink", field: "downBytes", arrow: "↓" },
  { label: "Upload", tone: "accent", field: "upBytes", arrow: "↑" },
] as const;

function TrafficTotals({ days }: { days: TrafficDay[] }) {
  const periods = [
    { label: "Today", dates: days.slice(-1) },
    { label: "Yesterday", dates: days.slice(-2, -1) },
    { label: "Last 7 days", dates: days.slice(-7) },
    { label: "Last 30 days", dates: days },
  ];
  return (
    <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      {periods.map(({ label, dates }) => {
        const total = trafficTotal(dates);
        return (
          <div key={label}>
            <dt className="mb-1 text-xs font-medium text-muted-foreground">
              {label}
              {total.sampleCount > 0 && total.partial ? " · Partial" : null}
            </dt>
            <dd className="flex flex-col flex-wrap gap-x-4 font-mono text-sm font-medium tabular-nums lg:flex-row">
              {SERIES.map(({ label, field, arrow }) => (
                <span
                  key={field}
                  className={cn(
                    "whitespace-nowrap",
                    field === "upBytes"
                      ? "text-series-accent-label"
                      : "text-series-ink-label",
                  )}
                >
                  <span className="sr-only">
                    {label} {total.sampleCount ? "" : "No samples"}
                  </span>
                  <span aria-hidden="true">{arrow} </span>
                  {total.sampleCount ? (
                    formatBytes(total[field])
                  ) : (
                    <span aria-hidden="true">–</span>
                  )}
                </span>
              ))}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function DailyBars({ days }: { days: TrafficDay[] }) {
  const last = days.length - 1;
  const [index, setIndex] = useState(last);
  const active = days[index];
  const peak = Math.max(...days.flatMap((day) => [day.downBytes, day.upBytes]));
  const unit = [1024 ** 4, 1024 ** 3, 1024 ** 2].find((n) => n <= peak) ?? 1024;
  const top = Math.max(unit, niceMax(peak, unit));
  const date =
    formatMonthDay(active.start) + (index === last ? " · Today so far" : "");
  const detail = active.sampleCount
    ? `${active.partial ? "Partial · " : ""}Download ${formatBytes(active.downBytes)} · Upload ${formatBytes(active.upBytes)}`
    : "No samples";

  return (
    <figure className="m-0 min-w-0 space-y-3">
      <div className="grid grid-cols-[72px_minmax(0,1fr)] font-mono text-[11px] tabular-nums text-muted-foreground">
        <div className="relative" aria-hidden="true">
          {[0, 0.5, 1].map((fraction) => (
            <span
              key={fraction}
              className="absolute right-2 -translate-y-1/2 whitespace-nowrap"
              style={{ top: `${100 * (1 - fraction)}%` }}
            >
              {formatBytes(top * fraction)}
            </span>
          ))}
        </div>
        <div className="relative flex h-28 border-y focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-card">
          <div className="absolute inset-x-0 top-1/2 border-t border-border/70" />
          {days.map((day, i) => (
            <div
              key={day.start}
              className={cn(
                "relative flex flex-1 items-end justify-center gap-px",
                day.partial && "chart-gap-pattern",
                index === i && "bg-muted outline outline-border",
              )}
              aria-hidden="true"
            >
              {SERIES.map(({ field }) => (
                <div
                  key={field}
                  className={cn(
                    "w-[35%] max-w-5 rounded-t-xs",
                    field === "upBytes" ? "bg-series-accent" : "bg-series-ink",
                    day[field] > 0 && "min-h-px",
                  )}
                  style={{ height: `${(day[field] / top) * 100}%` }}
                />
              ))}
            </div>
          ))}
          {/* The native slider also supports touch, arrows, Home and End. */}
          <input
            type="range"
            min={0}
            max={last}
            value={index}
            aria-label="Daily traffic by local date"
            aria-valuetext={`${date} · ${detail}`}
            className="absolute inset-0 m-0 size-full cursor-crosshair touch-pan-y opacity-0"
            onChange={(event) => setIndex(event.currentTarget.valueAsNumber)}
            onPointerMove={(event) => {
              if (event.pointerType !== "mouse" || event.buttons) return;
              const { left, width } =
                event.currentTarget.getBoundingClientRect();
              if (!width) return;
              const position = (event.clientX - left) / width;
              const day = Math.floor(position * days.length);
              setIndex(Math.max(0, Math.min(last, day)));
            }}
          />
        </div>
        <div
          aria-hidden="true"
          className="col-start-2 mt-2 flex justify-between"
        >
          <span>{formatMonthDay(days[0].start)}</span>
          <span>{formatMonthDay(days[Math.floor(last / 2)].start)}</span>
          <span className="font-medium text-foreground">Today</span>
        </div>
      </div>
      <figcaption className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs tabular-nums">
        <span>{date}</span>
        <span className="font-mono">{detail}</span>
      </figcaption>
    </figure>
  );
}

function UploadShare({
  devices,
  period,
}: {
  devices: TrafficDevice[];
  period: TrafficPeriod;
}) {
  return (
    <div className="min-w-0 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
      <h3 className="mb-2 text-sm font-medium">Upload share · {period}D</h3>
      <ul
        className="max-h-40 space-y-2.5 overflow-y-auto text-xs focus-visible:ring-2 focus-visible:ring-ring"
        tabIndex={devices.length > 5 ? 0 : undefined}
        aria-label="Upload share by device"
      >
        {uploadShares(devices, period).map(
          ({ device_ip, device_name, bytes, percent }) => (
            <li key={device_ip} className="space-y-1">
              <div className="flex items-baseline gap-2">
                <span
                  className="flex-1 truncate"
                  title={`${device_name} · ${device_ip}`}
                >
                  {device_name}
                </span>
                <span className="font-mono text-muted-foreground tabular-nums">
                  {bytes === null ? "No samples" : formatBytes(bytes)}
                </span>
                <span className="w-12 text-right font-mono tabular-nums">
                  {percent === null ? "–" : formatPercent(percent)}
                </span>
              </div>
              <Progress
                className="h-1"
                indicatorClassName="bg-series-accent"
                value={percent ?? 0}
                aria-hidden="true"
              />
            </li>
          ),
        )}
      </ul>
    </div>
  );
}

export function TrafficReport({
  data,
  period,
}: {
  data: TrafficResponse;
  period: TrafficPeriod;
}) {
  const days = data.days.slice(-period);
  const sampled = days.some((day) => day.sampleCount);
  return (
    <>
      <TrafficTotals days={data.days} />
      <div
        className={cn(
          "grid gap-6 pt-1",
          data.devices.length > 0 &&
            "lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]",
        )}
      >
        {sampled ? (
          <DailyBars key={days[0].start} days={days} />
        ) : (
          <p
            className="my-auto py-6 text-center text-sm text-muted-foreground"
            role="status"
          >
            No traffic samples in the last {period} days
          </p>
        )}
        {data.devices.length > 0 && (
          <UploadShare devices={data.devices} period={period} />
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Estimated from samples by local date, including today so far.
        {sampled &&
          days.some((day) => day.partial) &&
          " Hatching marks incomplete days."}
      </p>
    </>
  );
}

export default function TrafficSection({ device }: { device: string }) {
  const [period, setPeriod] = useState<TrafficPeriod>(7);
  const { data, error, isValidating, mutate } = useTraffic(device);
  if (!device) return null;
  return (
    <section aria-labelledby="traffic-title">
      <Card className="gap-4">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/60 [.border-b]:pb-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
            <CardTitle className="text-base">
              <h2 id="traffic-title">Traffic</h2>
            </CardTitle>
            <Legend items={SERIES} />
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label="Daily traffic and upload share period"
            value={String(period)}
            onValueChange={(value) => {
              if (value) setPeriod(value === "7" ? 7 : 30);
            }}
          >
            {[7, 30].map((days) => (
              <ToggleGroupItem
                key={days}
                value={String(days)}
                className="font-mono tabular-nums"
              >
                {days}D
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </CardHeader>
        <CardContent className="space-y-5">
          {error ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
              role="alert"
            >
              <span className="text-destructive">
                {describeRequestError(error)}
                {data && " Showing the last successful load."}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={isValidating}
                onClick={() => void mutate()}
              >
                {isValidating ? "Retrying…" : "Retry"}
              </Button>
            </div>
          ) : null}
          {data ? (
            <TrafficReport key={device} data={data} period={period} />
          ) : !error ? (
            <p
              className="text-center text-sm text-muted-foreground"
              role="status"
            >
              Loading traffic…
            </p>
          ) : null}
        </CardContent>
      </Card>
    </section>
  );
}
