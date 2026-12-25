"use client";

import { useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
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
import { SPEED_UNIT_OPTIONS, type SpeedUnit } from "@/lib/speed-unit";
import type { DashboardHours } from "@/lib/time-range";
import { RangeControl } from "./DeviceHeader";
import Legend from "./Legend";
import TimeChart from "./TimeChart";

const DOWNLOAD = { label: "Download", tone: "ink" } as const;
const UPLOAD = { label: "Upload", tone: "accent" } as const;
const LEGEND = [
  DOWNLOAD,
  UPLOAD,
  { label: "Range average", tone: "average" },
] as const;

interface SpeedSectionProps {
  model: ChartModel;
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

function UnitControl({
  unit,
  onChange,
}: {
  unit: SpeedUnit;
  onChange: (unit: SpeedUnit) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      aria-label="Speed unit"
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
  const [fullscreen, setFullscreen] = useState(false);

  return (
    <section aria-labelledby="speed-title">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-border/60 [.border-b]:pb-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
            <CardTitle className="text-base">
              <h2 id="speed-title">Speed</h2>
            </CardTitle>
            <Legend items={LEGEND} />
          </div>
          <div className="flex items-center gap-2">
            <UnitControl unit={props.unit} onChange={props.onUnitChange} />
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Fullscreen"
              title="Fullscreen"
              onClick={() => setFullscreen(true)}
            >
              <Maximize2 className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <TimeChart
            model={props.model}
            title="Speed"
            height="320px"
            loading={props.loading}
            dimmed={props.dimmed}
          />
        </CardContent>
      </Card>

      <Dialog open={fullscreen} onOpenChange={setFullscreen}>
        <DialogContent
          showCloseButton={false}
          className="inset-0 translate-x-0 translate-y-0 max-w-none sm:max-w-none h-dvh rounded-none border-0 bg-card p-4 sm:p-6 shadow-none flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border pb-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <DialogTitle className="text-xl font-semibold tracking-tight">
                Speed
              </DialogTitle>
              <DialogDescription className="font-mono text-xs tabular-nums">
                {props.context}
              </DialogDescription>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 tabular-nums">
              <span className="inline-flex items-baseline gap-2">
                <Legend items={[DOWNLOAD]} />
                <span className="font-mono text-lg font-semibold tracking-tight text-foreground">
                  {props.download}
                </span>
              </span>
              <span className="inline-flex items-baseline gap-2">
                <Legend items={[UPLOAD]} />
                <span className="font-mono text-lg font-semibold tracking-tight text-foreground">
                  {props.upload}
                </span>
              </span>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2.5">
              <UnitControl unit={props.unit} onChange={props.onUnitChange} />
              <RangeControl
                name="range-fullscreen"
                hours={props.hours}
                onChange={props.onHoursChange}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Exit fullscreen"
                onClick={() => setFullscreen(false)}
              >
                <Minimize2 className="size-3.5" aria-hidden="true" />
                Exit
              </Button>
            </div>
          </div>

          <div className="flex-1 min-h-0">
            <TimeChart
              model={props.model}
              title="Speed"
              loading={props.loading}
              dimmed={props.dimmed}
            />
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
