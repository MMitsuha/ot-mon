"use client";

import { Fragment } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { useLocale } from "@/components/LocaleProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ALL_DEVICES } from "@/lib/all-devices";
import { buildManageBasePath } from "@/lib/device-proxy";
import { DASHBOARD_TIME_RANGES, type DashboardHours } from "@/lib/time-range";
import { cn } from "@/lib/utils";

export function RangeControl({
  hours,
  onChange,
}: {
  hours: DashboardHours;
  onChange: (hours: DashboardHours) => void;
}) {
  const { messages } = useLocale();
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      aria-label={messages.timeRange.ariaLabel}
      value={String(hours)}
      onValueChange={(value) => {
        if (value) onChange(Number(value) as DashboardHours);
      }}
    >
      {DASHBOARD_TIME_RANGES.map((range) => (
        <ToggleGroupItem
          key={range.hours}
          value={String(range.hours)}
          className="px-2.5 font-mono text-xs tabular-nums"
        >
          {range.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

interface DeviceHeaderProps {
  /** Empty until a device is selected. */
  deviceIp: string;
  /** Undefined while the device list loads. */
  deviceName?: string;
  dry: boolean;
  historical?: boolean;
  /** Disabled devices offer no controls. */
  disable: boolean;
  /** Short facts under the name, e.g. "7 of 8 lines connected". */
  details: readonly string[];
  loading: boolean;
  hours: DashboardHours;
  onHoursChange: (hours: DashboardHours) => void;
}

export default function DeviceHeader({
  deviceIp,
  deviceName,
  dry,
  historical,
  disable,
  details,
  loading,
  hours,
  onHoursChange,
}: DeviceHeaderProps) {
  const { messages } = useLocale();
  const fleet = deviceIp === ALL_DEVICES;

  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        {/* Keyed by deviceIp so switching devices settles cleanly rather than replacing mid-word. */}
        <h1
          key={deviceIp}
          className="wrap-anywhere text-2xl font-semibold tracking-tight text-foreground sm:text-3xl animate-in fade-in slide-in-from-bottom-1 duration-200 fill-mode-backwards"
        >
          {fleet
            ? messages.common.allDevices
            : deviceName || deviceIp || "\u00A0"}
        </h1>
        {/* Keeps its line while empty, so the content below never shifts. */}
        <p className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground tabular-nums">
          {!fleet && deviceIp && deviceName && (
            <span className="font-mono">{deviceIp}</span>
          )}
          {details.map((detail, index) => (
            <Fragment key={detail}>
              {index > 0 || (!fleet && deviceName) ? (
                <span
                  aria-hidden="true"
                  className="hidden text-border sm:inline"
                >
                  ·
                </span>
              ) : null}
              <span>{detail}</span>
            </Fragment>
          ))}
          {historical ? (
            <Badge variant="secondary">{messages.header.historical}</Badge>
          ) : disable || dry ? (
            <Badge
              variant={disable ? "secondary" : "warning"}
              className={cn(details.length > 0 && "ml-1")}
            >
              {disable
                ? messages.header.disabledBadge
                : messages.header.dryBadge}
            </Badge>
          ) : null}
        </p>
      </div>

      <div className="relative flex flex-wrap items-center gap-2.5 sm:max-w-[50%] sm:shrink-0 sm:justify-end">
        {/* Always mounted out of flow so the live region exists before it has news and never shifts layout. */}
        <span
          role="status"
          className="pointer-events-none absolute top-full left-0 mt-1.5 inline-flex items-center whitespace-nowrap text-xs text-muted-foreground sm:top-auto sm:bottom-full sm:left-auto sm:right-0 sm:mt-0 sm:mb-1.5"
        >
          {loading ? (
            <span className="inline-flex items-center gap-1.5 animate-in fade-in duration-200 fill-mode-both animation-delay-[calc(var(--wait-delay)*2)]">
              <Loader2
                className="size-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>{messages.common.loading}</span>
            </span>
          ) : null}
        </span>
        <RangeControl hours={hours} onChange={onHoursChange} />
        {deviceIp && !disable && !historical && !fleet ? (
          <Button asChild size="sm">
            <a
              href={buildManageBasePath(deviceIp)}
              target="_blank"
              rel="noopener"
            >
              {messages.header.manage}
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </Button>
        ) : null}
        {dry && !fleet && !disable && !historical && (
          <p className="basis-full text-xs text-muted-foreground sm:text-right">
            {messages.header.dryAccess}
          </p>
        )}
      </div>
    </header>
  );
}
