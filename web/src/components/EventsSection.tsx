"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  describeTrigger,
  EVENT_FILTERS,
  EVENT_PREVIEW_LIMIT,
  type EventFilter,
  filterEvents,
} from "@/lib/events";
import { formatDateTime } from "@/lib/format";
import type { ReloginEventsResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

const TRIGGER_BADGE_VARIANT = {
  accent: "warning",
  neutral: "secondary",
  outline: "outline",
} as const;

interface EventsSectionProps {
  /** Undefined until the first response arrives. */
  response: ReloginEventsResponse | undefined;
  /** Identifies the device and range the response answers. */
  view: string;
  rangeLabel: string;
  /** The response interleaves every device. */
  allDevices: boolean;
  dry: boolean;
  disable: boolean;
  dimmed: boolean;
}

export default function EventsSection({
  response,
  view,
  rangeLabel,
  allDevices,
  dry,
  disable,
  dimmed,
}: EventsSectionProps) {
  const [filter, setFilter] = useState<EventFilter>("all");
  // "Show all" applies to the view it was chosen for; a new device, range
  // or filter collapses the table again.
  const [expandedView, setExpandedView] = useState<string | null>(null);
  const expandedKey = `${view}|${filter}`;
  const expanded = expandedView === expandedKey;

  const events = response?.events ?? [];
  const failed = events.filter((event) => !event.success).length;
  const shown = filterEvents(events, filter);
  const rows = expanded ? shown : shown.slice(0, EVENT_PREVIEW_LIMIT);

  let summary = "";
  if (response && events.length > 0) {
    summary = `${response.truncated ? "Latest " : ""}${events.length} in the last ${rangeLabel}${
      failed ? ` · ${failed} failed` : ""
    }`;
  }

  let emptyText = "";
  if (response && shown.length === 0) {
    if (events.length > 0) {
      emptyText = `No events match this filter in the last ${rangeLabel}.`;
    } else if (disable) {
      emptyText =
        "This device is disabled in the daemon's config: it is neither monitored nor relogged.";
    } else if (dry) {
      emptyText =
        "This device runs in dry mode: it is monitored only and never relogged.";
    } else {
      emptyText = allDevices
        ? `No relogins recorded on any device in the last ${rangeLabel}.`
        : `No relogins recorded in the last ${rangeLabel}.`;
    }
  }

  const hasBody = Boolean(emptyText) || rows.length > 0;

  return (
    <section
      aria-labelledby="events-title"
      data-dimmed={dimmed ? "" : undefined}
      className="transition-opacity duration-150 ease-out data-[dimmed]:opacity-50 data-[dimmed]:duration-300 data-[dimmed]:ease-in data-[dimmed]:delay-[var(--wait-delay)]"
    >
      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader
          className={cn(
            "flex flex-col gap-4 py-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between",
            hasBody && "border-b border-border [.border-b]:pb-5",
          )}
        >
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base">
              <h2 id="events-title" className="flex items-center gap-2">
                <RefreshCw
                  className="size-4 text-muted-foreground"
                  aria-hidden="true"
                />
                Relogin Events
              </h2>
            </CardTitle>
            {summary ? (
              <CardDescription className="tabular-nums">
                {summary}
              </CardDescription>
            ) : null}
          </div>

          <div className="max-w-full overflow-x-auto">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              aria-label="Filter events"
              value={filter}
              onValueChange={(value) => {
                if (value) setFilter(value as EventFilter);
              }}
            >
              {EVENT_FILTERS.map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  className="px-2.5 data-[state=on]:font-medium"
                >
                  {option.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </CardHeader>

        {emptyText ? (
          <CardContent className="py-6">
            <p className="text-sm text-muted-foreground">{emptyText}</p>
          </CardContent>
        ) : null}

        {rows.length > 0 ? (
          <CardContent className="px-0 py-0">
            <Table className={allDevices ? "min-w-[780px]" : "min-w-[640px]"}>
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TableHead className="w-[140px] pl-6">Time</TableHead>
                  {allDevices ? (
                    <TableHead className="w-[150px]">Device</TableHead>
                  ) : null}
                  <TableHead className="w-[100px]">Line</TableHead>
                  <TableHead className="w-[130px]">Trigger</TableHead>
                  <TableHead className="w-[180px]">New MAC</TableHead>
                  <TableHead className="min-w-[240px] pr-6">Result</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody data-expanded={expanded ? "" : undefined}>
                {rows.map((event) => {
                  const trigger = describeTrigger(event.trigger);
                  return (
                    <TableRow key={event.id}>
                      <TableCell className="pl-6 font-mono text-xs tabular-nums whitespace-nowrap">
                        {formatDateTime(Date.parse(event.timestamp))}
                      </TableCell>
                      {allDevices ? (
                        <TableCell className="font-medium whitespace-nowrap">
                          {event.device_name || "—"}
                        </TableCell>
                      ) : null}
                      <TableCell className="font-mono tabular-nums whitespace-nowrap">
                        {event.tag || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant={TRIGGER_BADGE_VARIANT[trigger.tone]}>
                          {trigger.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs tracking-wide tabular-nums whitespace-nowrap text-muted-foreground">
                        {event.macaddr || "—"}
                      </TableCell>
                      {event.success ? (
                        <TableCell className="min-w-[240px] pr-6 whitespace-normal">
                          <Badge variant="success">Reconnected</Badge>
                        </TableCell>
                      ) : (
                        <TableCell className="min-w-[240px] pr-6 font-medium text-destructive whitespace-normal">
                          Failed{event.error ? ` — ${event.error}` : ""}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>

            {shown.length > EVENT_PREVIEW_LIMIT ? (
              <div className="border-t border-border px-6 py-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-expanded={expanded}
                  onClick={() => setExpandedView(expanded ? null : expandedKey)}
                >
                  {expanded ? (
                    <>
                      <ChevronUp className="size-4" aria-hidden="true" />
                      Show fewer
                    </>
                  ) : (
                    <>
                      <ChevronDown className="size-4" aria-hidden="true" />
                      Show all {shown.length}
                    </>
                  )}
                </Button>
              </div>
            ) : null}
          </CardContent>
        ) : null}
      </Card>
    </section>
  );
}
