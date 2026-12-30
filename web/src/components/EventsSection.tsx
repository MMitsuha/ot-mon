"use client";

import { useRef, useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import useSWR from "swr";
import { useLocale } from "@/components/LocaleProvider";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { REFRESH_INTERVAL_MS } from "@/hooks/use-dashboard-data";
import {
  describeTrigger,
  EVENT_FILTERS,
  EVENT_PREVIEW_LIMIT,
  type EventFilter,
  filterEvents,
} from "@/lib/events";
import { formatDateTime } from "@/lib/format";
import { buildApiUrl, fetchJson } from "@/lib/http";
import { type DashboardHours, parseRangeParam } from "@/lib/time-range";
import type { ReloginEventSummary, ReloginEventsResponse } from "@/lib/types";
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
  device: string;
  hours: DashboardHours;
  rangeLabel: string;
  /** The response interleaves every device. */
  allDevices: boolean;
  dry: boolean;
  disable: boolean;
  dimmed: boolean;
}

function EventSummary({
  summary,
  allDevices,
}: {
  summary: ReloginEventSummary;
  allDevices: boolean;
}) {
  const { messages } = useLocale();
  const { busiest } = summary;
  const metrics = [
    {
      label: messages.events.uploaded,
      count: summary.succeeded,
      tone: "text-series-accent-label",
    },
    {
      label: messages.events.failed,
      count: summary.failed,
      tone: "text-destructive",
    },
    { label: messages.events.filters.auto_disconnect, count: summary.automatic },
    { label: messages.events.filters.daily_schedule, count: summary.daily },
    { label: messages.events.filters.manual, count: summary.manual },
  ];

  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-2 border-b border-border px-6 py-3 text-xs text-muted-foreground">
      {metrics.map(({ label, count, tone }) => (
        <div key={label} className="flex items-baseline gap-1.5">
          <dt>{label}</dt>
          <dd
            className={cn(
              "font-mono font-medium text-foreground tabular-nums",
              count > 0 && tone,
            )}
          >
            {count}
          </dd>
        </div>
      ))}
      {busiest ? (
        <div className="flex min-w-0 flex-wrap items-baseline gap-1.5 sm:ml-auto">
          <dt>{messages.events.busiestLine}</dt>
          <dd className="wrap-anywhere font-medium text-foreground tabular-nums">
            {allDevices && busiest.device ? `${busiest.device} / ` : ""}
            {busiest.tag} ({busiest.count})
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

export default function EventsSection({
  response,
  view,
  device,
  hours,
  rangeLabel,
  allDevices,
  dry,
  disable,
  dimmed,
}: EventsSectionProps) {
  const { locale, messages } = useLocale();
  const [filter, setFilter] = useState<EventFilter>("all");
  const [selection, setSelection] = useState({ view: "", value: "all" });
  const lineTrigger = useRef<HTMLButtonElement>(null);
  // Keep the options from the full range even when the table shows one tag.
  const lines = response?.summary.lines ?? [];
  const line =
    selection.view === view && !dimmed
      ? lines.find((tag) => `line:${tag}` === selection.value)
      : undefined;
  const filtered = useSWR<ReloginEventsResponse>(
    line ? buildApiUrl("/api/relogin-events", { device, hours, line }) : null,
    fetchJson,
    { refreshInterval: REFRESH_INTERVAL_MS },
  );
  const current = line ? filtered.data : response;
  const summary = current?.summary.total ? current.summary : null;

  // "Show all" applies to the view it was chosen for; a new device, range
  // or filter collapses the table again.
  const [expandedView, setExpandedView] = useState<string | null>(null);
  const expandedKey = `${view}|${filter}|${line ?? ""}`;
  const expanded = expandedView === expandedKey;

  const events = current?.events ?? [];
  const shown = filterEvents(events, filter);
  const rows = expanded ? shown : shown.slice(0, EVENT_PREVIEW_LIMIT);
  const rangeText =
    locale === "en"
      ? rangeLabel
      : messages.timeRange.phrase(parseRangeParam(rangeLabel) ?? hours);

  let emptyText = "";
  if (line && filtered.isLoading) {
    emptyText = messages.events.loading;
  } else if (current && shown.length === 0) {
    if (current.truncated) {
      emptyText = messages.events.emptyTruncated(events.length);
    } else if (line || events.length > 0) {
      emptyText = messages.events.emptyFiltered(rangeText);
    } else if (disable) {
      emptyText = messages.events.emptyDisabled;
    } else if (dry) {
      emptyText = messages.events.emptyDry;
    } else {
      emptyText = allDevices
        ? messages.events.emptyAllDevices(rangeText)
        : messages.events.emptySingleDevice(rangeText);
    }
  }

  return (
    <section
      aria-labelledby="events-title"
      data-dimmed={dimmed ? "" : undefined}
      className="dimmable"
    >
      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader
          className={cn(
            "flex flex-col gap-4 py-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between",
            response && "border-b border-border [.border-b]:pb-5",
          )}
        >
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base">
              <h2 id="events-title" className="flex items-center gap-2">
                <RefreshCw
                  className="size-4 text-muted-foreground"
                  aria-hidden="true"
                />
                {messages.events.title}
              </h2>
            </CardTitle>
            {summary ? (
              <CardDescription className="tabular-nums" aria-live="polite">
                {messages.events.totalInRange(summary.total, rangeText)}
                {summary.latest ? (
                  <>
                    {messages.events.latestPrefix}
                    <time dateTime={summary.latest}>
                      {formatDateTime(Date.parse(summary.latest))}
                    </time>
                  </>
                ) : null}
                {current?.truncated
                  ? messages.events.truncatedNote(events.length)
                  : ""}
              </CardDescription>
            ) : null}
          </div>

          <div className="flex max-w-full flex-wrap items-center gap-2">
            {lines.length ? (
              <Select
                value={line ? selection.value : "all"}
                onValueChange={(value) => setSelection({ view, value })}
                disabled={dimmed}
              >
                <SelectTrigger
                  ref={lineTrigger}
                  aria-label={messages.events.filterByLineAriaLabel}
                  size="sm"
                  className="max-w-full min-w-28 sm:max-w-48"
                >
                  <SelectValue>
                    <span className="truncate">
                      {line ?? messages.events.allLines}
                    </span>
                  </SelectValue>
                </SelectTrigger>
                {/* A delayed timeline above can move the trigger offscreen
                    while this menu is open. Keep the options in the viewport. */}
                <SelectContent
                  position="item-aligned"
                  onCloseAutoFocus={() =>
                    lineTrigger.current?.scrollIntoView({ block: "nearest" })
                  }
                  className="max-w-[min(20rem,90vw)]"
                >
                  <SelectItem value="all">{messages.events.allLines}</SelectItem>
                  {lines.map((tag) => (
                    <SelectItem
                      key={tag}
                      value={`line:${tag}`}
                      className="wrap-anywhere"
                    >
                      {tag}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              className="max-w-full overflow-x-auto"
              aria-label={messages.events.filterAriaLabel}
              value={filter}
              onValueChange={(value) => {
                if (value) setFilter(value as EventFilter);
              }}
            >
              {EVENT_FILTERS.map((option) => (
                <ToggleGroupItem
                  key={option.value}
                  value={option.value}
                  className="px-1.5 data-[state=on]:font-medium sm:px-2.5"
                >
                  {messages.events.filters[option.value]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </CardHeader>

        {line && filtered.error ? (
          <CardContent
            role="alert"
            className="flex items-center gap-3 py-3 text-sm text-destructive"
          >
            {messages.events.lineRefreshError}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={filtered.isValidating}
              onClick={() => void filtered.mutate()}
            >
              {messages.common.retry}
            </Button>
          </CardContent>
        ) : null}
        {summary ? (
          <EventSummary summary={summary} allDevices={allDevices} />
        ) : null}
        {emptyText ? (
          <CardContent className="py-6">
            <p role="status" className="text-sm text-muted-foreground">
              {emptyText}
            </p>
          </CardContent>
        ) : rows.length > 0 ? (
          <CardContent className="px-0 py-0">
            <Table className={allDevices ? "min-w-[780px]" : "min-w-[640px]"}>
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TableHead className="w-[140px] pl-6">
                    {messages.events.columns.time}
                  </TableHead>
                  {allDevices ? (
                    <TableHead className="w-[150px]">
                      {messages.events.columns.device}
                    </TableHead>
                  ) : null}
                  <TableHead className="w-[100px]">
                    {messages.events.columns.line}
                  </TableHead>
                  <TableHead className="w-[130px]">
                    {messages.events.columns.trigger}
                  </TableHead>
                  <TableHead className="w-[180px]">
                    {messages.events.columns.newMac}
                  </TableHead>
                  <TableHead className="min-w-[240px] pr-6">
                    {messages.events.columns.result}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((event) => {
                  const trigger = describeTrigger(event.trigger, locale);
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
                      <TableCell
                        className={cn(
                          "min-w-[240px] pr-6 whitespace-normal",
                          !event.success && "font-medium text-destructive",
                        )}
                      >
                        {event.success ? (
                          <Badge variant="success">
                            {messages.events.uploaded}
                          </Badge>
                        ) : (
                          <>
                            {messages.events.failed}
                            {event.error ? ` — ${event.error}` : ""}
                          </>
                        )}
                      </TableCell>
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
                    <ChevronUp className="size-4" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="size-4" aria-hidden="true" />
                  )}
                  {expanded
                    ? messages.events.showFewer
                    : messages.events.showAll(shown.length)}
                </Button>
              </div>
            ) : null}
          </CardContent>
        ) : null}
      </Card>
    </section>
  );
}
