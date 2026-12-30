"use client";

import { useMemo, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { useLocale } from "@/components/LocaleProvider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ChartModel } from "@/lib/chart";
import { speedAnnotations } from "@/lib/chart-speed";
import { formatBytes, formatSpeed } from "@/lib/format";
import { SPEED_UNIT_OPTIONS, type SpeedUnit } from "@/lib/speed-unit";
import type { DashboardHours } from "@/lib/time-range";
import type { ReloginMarker, SpeedDataPoint, SpeedSummary } from "@/lib/types";
import { RangeControl } from "./DeviceHeader";
import Legend from "./Legend";
import TimeChart from "./TimeChart";

interface SpeedSectionProps {
  model: ChartModel;
  points: readonly SpeedDataPoint[];
  summary: SpeedSummary | undefined;
  markers?: readonly ReloginMarker[];
  loading: boolean;
  dimmed: boolean;
  /** "设备2 · 192.168.1.102 · 24H", shown in fullscreen. */
  context: string;
  /** The newest download and upload speeds, formatted. */
  download: string;
  upload: string;
  /** The unit the model and the readings are already formatted in. */
  unit: SpeedUnit;
  onUnitChange: (unit: SpeedUnit) => void;
  hours: DashboardHours;
  onHoursChange: (hours: DashboardHours) => void;
}

function RangeStats({
  summary,
  unit,
  dimmed,
}: Pick<SpeedSectionProps, "summary" | "unit" | "dimmed">) {
  const { messages } = useLocale();
  if (!summary) return null;
  const directions = [
    { key: "down", label: messages.common.download, tone: "ink" },
    { key: "up", label: messages.common.upload, tone: "accent" },
  ] as const;

  return (
    <div
      className="dimmable grid gap-4 border-t border-border/60 pt-4 lg:grid-cols-2 lg:gap-6"
      data-dimmed={dimmed ? "" : undefined}
    >
      {directions.map((direction) => {
        const rate = summary[direction.key];
        const metrics = [
          [messages.speed.average, formatSpeed(rate.average, unit)],
          [messages.speed.peak, formatSpeed(rate.peak, unit)],
          [messages.speed.p95, formatSpeed(rate.p95, unit)],
          [messages.speed.total, formatBytes(rate.bytes)],
        ];
        return (
          <div
            key={direction.key}
            className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4"
          >
            <Legend items={[direction]} className="sm:w-21" />
            <dl
              aria-label={messages.speed.rangeStatsAriaLabel(direction.label)}
              className="grid flex-1 grid-cols-2 gap-x-2 gap-y-2 sm:grid-cols-4"
            >
              {metrics.map(([label, value]) => (
                <div key={label} className="space-y-0.5">
                  <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    {label}
                  </dt>
                  <dd className="font-mono text-xs font-medium tabular-nums">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
    </div>
  );
}

function UnitControl({
  unit,
  onChange,
}: {
  unit: SpeedUnit;
  onChange: (unit: SpeedUnit) => void;
}) {
  const { messages } = useLocale();
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      aria-label={messages.speed.unitAriaLabel}
      value={unit}
      onValueChange={(value) => {
        if (value) onChange(value as SpeedUnit);
      }}
    >
      {SPEED_UNIT_OPTIONS.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className="font-mono text-xs tabular-nums"
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export default function SpeedSection(props: SpeedSectionProps) {
  const { locale, messages } = useLocale();
  const [fullscreen, setFullscreen] = useState(false);
  const [overlays, setOverlays] = useState(["averages", "relogins"]);
  const { model, points, markers, summary, unit, loading, dimmed } = props;
  const directions = [
    { key: "down", label: messages.common.download, tone: "ink" },
    { key: "up", label: messages.common.upload, tone: "accent" },
  ] as const;
  const annotations = useMemo(
    () => speedAnnotations(model, points, markers, locale),
    [model, points, markers, locale],
  );
  const chart = {
    model,
    title: messages.speed.title,
    loading,
    dimmed,
    details: annotations.details,
    markers: overlays.includes("relogins") ? annotations.markers : undefined,
    showAverages: overlays.includes("averages"),
  };
  const stats = <RangeStats summary={summary} unit={unit} dimmed={dimmed} />;
  const controls = (
    <>
      <ToggleGroup
        type="multiple"
        variant="outline"
        size="sm"
        aria-label={messages.speed.overlaysAriaLabel}
        value={overlays}
        onValueChange={setOverlays}
      >
        <ToggleGroupItem
          value="averages"
          aria-label={messages.speed.rangeAverage}
          disabled={!model.averages.length}
        >
          <span
            className="w-3.5 border-t border-dashed border-current"
            aria-hidden="true"
          />
          <span className="hidden sm:inline">
            {messages.speed.rangeAverage}
          </span>
          <span className="sm:hidden">{messages.speed.rangeAverageShort}</span>
        </ToggleGroupItem>
        <ToggleGroupItem
          value="relogins"
          disabled={!annotations.markers.length}
          title={messages.speed.reloginsTitle}
        >
          <span
            className="size-1.5 rotate-45 bg-series-blue"
            aria-hidden="true"
          />
          {messages.speed.relogins}
        </ToggleGroupItem>
      </ToggleGroup>
      <UnitControl unit={unit} onChange={props.onUnitChange} />
    </>
  );

  return (
    <section aria-labelledby="speed-title">
      <Card>
        <CardHeader className="relative flex flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-border/60 [.border-b]:pb-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
            <CardTitle className="text-base">
              <h2 id="speed-title">{messages.speed.title}</h2>
            </CardTitle>
            <Legend items={directions} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {controls}
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="max-sm:absolute max-sm:right-6 max-sm:-top-2"
              aria-label={messages.speed.fullscreen}
              title={messages.speed.fullscreen}
              onClick={() => setFullscreen(true)}
            >
              <Maximize2 className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <TimeChart {...chart} height="320px" />
          {stats}
        </CardContent>
      </Card>

      <Dialog open={fullscreen} onOpenChange={setFullscreen}>
        <DialogContent
          showCloseButton={false}
          className="inset-0 translate-x-0 translate-y-0 max-w-none sm:max-w-none h-dvh overflow-y-auto rounded-none border-0 bg-card p-4 sm:p-6 shadow-none flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border pb-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <DialogTitle className="text-xl font-semibold tracking-tight">
                {messages.speed.title}
              </DialogTitle>
              <DialogDescription className="font-mono text-xs tabular-nums">
                {props.context}
              </DialogDescription>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 tabular-nums">
              {directions.map((direction) => (
                <div key={direction.key} className="flex items-baseline gap-2">
                  <Legend items={[direction]} />
                  <span className="font-mono text-lg font-semibold tracking-tight text-foreground">
                    {direction.key === "down" ? props.download : props.upload}
                  </span>
                </div>
              ))}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2.5">
              {controls}
              <RangeControl
                hours={props.hours}
                onChange={props.onHoursChange}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={messages.speed.exitFullscreen}
                onClick={() => setFullscreen(false)}
              >
                <Minimize2 className="size-3.5" aria-hidden="true" />
                {messages.speed.exit}
              </Button>
            </div>
          </div>

          <div className="min-h-56 flex-1">
            <TimeChart {...chart} />
          </div>
          {stats}
        </DialogContent>
      </Dialog>
    </section>
  );
}
