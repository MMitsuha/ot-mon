"use client";

import { useRef, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw, X } from "lucide-react";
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
import {
  REFRESH_INTERVAL_MS,
  useLoginRedirect,
} from "@/hooks/use-dashboard-data";
import {
  describeTrigger,
  EVENT_FILTERS,
  EVENT_PAGE_SIZE,
  type EventLine,
  type EventSelection,
  eventLineKey,
  eventLineLabel,
  eventLines,
  eventPageUrl,
  isEventFilter,
  lineInspection,
} from "@/lib/events";
import { formatDateTime } from "@/lib/format";
import { fetchJson } from "@/lib/http";
import { type DashboardHours, getBucketMinutes } from "@/lib/time-range";
import type {
  ReloginEvent,
  ReloginEventSummary,
  ReloginEventsResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const TRIGGER_BADGE_VARIANT = {
  accent: "warning",
  neutral: "secondary",
  outline: "outline",
} as const;

interface EventsSectionProps {
  response: ReloginEventsResponse | undefined;
  view: string;
  device: string;
  hours: DashboardHours;
  rangeLabel: string;
  allDevices: boolean;
  dry: boolean;
  disable: boolean;
  dimmed: boolean;
  /** Absolute chart time in ms. Repeated requests for one bucket are distinct. */
  focusBucket?: { time: number; request: number };
  /** Navigate using the event's own device, tag and original timestamp in ms. */
  onInspectLine?: (deviceIp: string, tag: string, time: number) => void;
}

function EventSummary({
  summary,
  allDevices,
}: {
  summary: ReloginEventSummary;
  allDevices: boolean;
}) {
  const {
    locale,
    messages: { events },
  } = useLocale();
  const { busiest } = summary;
  const metrics = [
    {
      label: events.uploaded,
      count: summary.succeeded,
      tone: "text-series-accent-label",
    },
    { label: events.failed, count: summary.failed, tone: "text-destructive" },
    { label: events.filters.auto_disconnect, count: summary.automatic },
    { label: events.filters.daily_schedule, count: summary.daily },
    { label: events.filters.manual, count: summary.manual },
  ];

  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-2 border-b border-border px-4 py-3 text-xs text-muted-foreground sm:px-6">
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
          <dt>{events.busiestLine}</dt>
          <dd className="wrap-anywhere font-medium text-foreground tabular-nums">
            {!allDevices
              ? busiest.tag
              : busiest.device_ip
                ? eventLineLabel(
                    { ...busiest, device_name: busiest.device },
                    locale,
                  )
                : events.deviceLine(busiest.device || "—", busiest.tag)}{" "}
            ({busiest.count})
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

function LineSelector({
  lines,
  selected,
  allDevices,
  disabled,
  onChange,
}: {
  lines: EventLine[];
  selected?: EventLine;
  allDevices: boolean;
  disabled: boolean;
  onChange: (line?: EventLine) => void;
}) {
  const {
    locale,
    messages: { events },
  } = useLocale();
  const trigger = useRef<HTMLButtonElement>(null);
  const label = (line: EventLine) =>
    allDevices ? eventLineLabel(line, locale) : line.tag;
  const options = new Map(lines.map((line) => [eventLineKey(line), line]));
  // Keep an active filter visible when its last match ages out of the window.
  if (selected && !options.has(eventLineKey(selected))) {
    options.set(eventLineKey(selected), selected);
  }
  if (!options.size) return null;
  return (
    <Select
      value={selected ? eventLineKey(selected) : "all"}
      onValueChange={(value) => onChange(options.get(value))}
      disabled={disabled}
    >
      <SelectTrigger
        ref={trigger}
        aria-label={events.filterByLineAriaLabel}
        size="sm"
        className="w-full min-w-0 max-w-full max-sm:min-h-11 sm:w-auto sm:min-w-28 sm:max-w-80 pointer-coarse:min-h-11"
      >
        <SelectValue>
          <span className="truncate">
            {selected ? label(selected) : events.allLines}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        position="item-aligned"
        onCloseAutoFocus={() =>
          trigger.current?.scrollIntoView({ block: "nearest" })
        }
        className="max-w-[min(30rem,90vw)]"
      >
        <SelectItem value="all" className="pointer-coarse:min-h-11">
          {events.allLines}
        </SelectItem>
        {Array.from(options, ([key, line]) => (
          <SelectItem
            key={key}
            value={key}
            textValue={label(line)}
            className="wrap-anywhere whitespace-normal pointer-coarse:min-h-11"
          >
            {label(line)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function EventTable({
  rows,
  allDevices,
  onInspectLine,
}: Pick<EventsSectionProps, "allDevices" | "onInspectLine"> & {
  rows: ReloginEvent[];
}) {
  const {
    locale,
    messages: { events },
  } = useLocale();
  const { columns } = events;
  return (
    <Table
      aria-labelledby="events-title"
      className="max-lg:block lg:table-fixed"
    >
      <TableHeader className="max-lg:sr-only">
        <TableRow className="bg-muted/30 hover:bg-muted/30">
          <TableHead className="w-36 pl-6">{columns.time}</TableHead>
          {allDevices && (
            <TableHead className="w-[16%]">{columns.device}</TableHead>
          )}
          <TableHead className="w-[15%]">{columns.line}</TableHead>
          <TableHead className="w-[19%]">{columns.trigger}</TableHead>
          <TableHead className="w-44">{columns.newMac}</TableHead>
          <TableHead className="pr-6">{columns.result}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="max-lg:block">
        {rows.map((event) => {
          const trigger = describeTrigger(event.trigger, locale, event.reason);
          const device = event.device_name || event.device_ip || "—";
          const target = lineInspection(event);
          const time = formatDateTime(Date.parse(event.timestamp));
          const deviceLabel = (
            <span className="min-w-0 wrap-anywhere font-medium">
              {device}
              {event.device_ip && event.device_ip !== device && (
                <span className="block font-mono text-xs font-normal text-muted-foreground">
                  {event.device_ip}
                </span>
              )}
            </span>
          );
          return (
            <TableRow
              key={event.id}
              className="max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:items-center max-lg:gap-x-2 max-lg:px-4 max-lg:py-3 max-lg:[&>td]:p-0"
            >
              <TableCell className="pl-6 font-mono text-xs tabular-nums">
                <time dateTime={event.timestamp}>{time}</time>
              </TableCell>
              {allDevices && (
                <TableCell className="hidden whitespace-normal lg:table-cell">
                  {deviceLabel}
                </TableCell>
              )}
              <TableCell className="col-span-2 flex min-w-0 flex-wrap items-center justify-between gap-x-4 whitespace-normal max-lg:my-1 lg:table-cell">
                <span className="min-w-0 lg:hidden">{deviceLabel}</span>
                {target && onInspectLine ? (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto min-h-8 max-w-full gap-1 px-0 font-mono text-sm whitespace-normal underline underline-offset-4 max-lg:min-h-11 pointer-coarse:min-h-11"
                    aria-label={events.inspectLine(device, target.tag, time)}
                    onClick={() =>
                      onInspectLine(target.device, target.tag, target.time)
                    }
                  >
                    <span className="wrap-anywhere">{target.tag}</span>
                    <ChevronRight className="size-3.5" aria-hidden="true" />
                  </Button>
                ) : (
                  <span className="font-mono wrap-anywhere">
                    {event.tag || "—"}
                  </span>
                )}
              </TableCell>
              <TableCell className="col-span-2 whitespace-normal">
                <Badge
                  variant={TRIGGER_BADGE_VARIANT[trigger.tone]}
                  className="max-w-full wrap-anywhere whitespace-normal"
                >
                  {trigger.label}
                </Badge>
              </TableCell>
              <TableCell className="col-span-2 wrap-anywhere whitespace-normal">
                <span className="hidden font-mono text-xs tabular-nums text-muted-foreground lg:inline">
                  {event.macaddr || "—"}
                </span>
                {(event.macaddr || (!event.success && event.error)) && (
                  <details className="group mt-1 text-sm lg:hidden">
                    <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">
                      <ChevronDown
                        className="size-4 group-open:rotate-180"
                        aria-hidden="true"
                      />
                      {events.details}
                    </summary>
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 pb-1">
                      {!event.success && event.error && (
                        <>
                          <dt>{events.errorDetail}</dt>
                          <dd className="text-destructive">{event.error}</dd>
                        </>
                      )}
                      {event.macaddr && (
                        <>
                          <dt>{columns.newMac}</dt>
                          <dd className="font-mono">{event.macaddr}</dd>
                        </>
                      )}
                    </dl>
                  </details>
                )}
              </TableCell>
              <TableCell className="col-start-2 row-start-1 justify-self-end pr-6 wrap-anywhere whitespace-normal">
                {event.success ? (
                  <Badge variant="success">{events.uploaded}</Badge>
                ) : (
                  <span className="font-medium text-destructive">
                    {events.failed}
                    {event.error && (
                      <span className="hidden lg:inline"> — {event.error}</span>
                    )}
                  </span>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function EventRequestError({
  error,
  cached,
  retrying,
  retry,
}: {
  error: unknown;
  cached: boolean;
  retrying: boolean;
  retry: () => void;
}) {
  useLoginRedirect([error]);
  const { messages } = useLocale();
  return (
    <CardContent
      role="alert"
      className="flex flex-wrap items-center gap-3 py-3 text-sm"
    >
      <span className="text-destructive">
        {messages.events.queryError}
        {cached && <> {messages.events.previousResults}</>}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={retrying}
        onClick={retry}
      >
        {retrying ? messages.common.retrying : messages.common.retry}
      </Button>
    </CardContent>
  );
}

const initialSelection: EventSelection = { filter: "all", page: 1 };

export default function EventsSection(props: EventsSectionProps) {
  // Reset filters on scope changes and re-open a marker even after clearing it.
  const key = `${props.device}|${props.hours}|${props.focusBucket?.request ?? ""}`;
  return <EventHistory key={key} {...props} />;
}

function EventHistory({
  response,
  device,
  hours,
  rangeLabel,
  allDevices,
  dry,
  disable,
  dimmed,
  focusBucket,
  onInspectLine,
}: EventsSectionProps) {
  const { locale, messages } = useLocale();
  const { events } = messages;
  const title = useRef<HTMLHeadingElement>(null);
  const [selection, setSelection] = useState<EventSelection>(() => ({
    ...initialSelection,
    bucket: focusBucket?.time,
    asOf: focusBucket && response?.asOf ? Date.parse(response.asOf) : undefined,
  }));
  const { filter, line, page, bucket, asOf } = selection;
  const filtered = filter !== "all" || !!line || bucket !== undefined;
  const url = eventPageUrl(device, hours, selection);
  const request = useSWR<ReloginEventsResponse>(url, fetchJson, {
    refreshInterval: asOf === undefined ? REFRESH_INTERVAL_MS : 0,
    keepPreviousData: false,
  });
  const current = url ? request.data : response;
  const summary = current?.summary;
  const rows = current?.events.slice(0, EVENT_PAGE_SIZE) ?? [];
  const pages = Math.ceil((summary?.total ?? 0) / EVENT_PAGE_SIZE);
  const canResetPage = page > 1 || (asOf !== undefined && bucket === undefined);
  const range = locale === "en" ? rangeLabel : messages.timeRange.phrase(hours);
  const options = response ? eventLines(response.summary, allDevices) : [];
  const changeFilter = (next: Partial<EventSelection>) =>
    setSelection({
      ...selection,
      asOf: bucket !== undefined ? asOf : undefined,
      ...next,
      page: 1,
    });
  const changePage = (next: number, resumeLive = false) => {
    const anchor = current?.asOf ? Date.parse(current.asOf) : undefined;
    setSelection({
      ...selection,
      page: next,
      asOf: resumeLive ? undefined : (anchor ?? asOf),
    });
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: "start" });
  };

  let emptyText = "";
  if (url && request.isLoading && !current) emptyText = events.loading;
  else if (current && rows.length === 0) {
    if (page > 1) emptyText = events.emptyPage;
    else if (filtered) emptyText = events.emptyFiltered(range);
    else if (disable) emptyText = events.emptyDisabled;
    else if (dry) emptyText = events.emptyDry;
    else
      emptyText = allDevices
        ? events.emptyAllDevices(range)
        : events.emptySingleDevice(range);
  }

  return (
    <section
      aria-labelledby="events-title"
      data-dimmed={dimmed ? "" : undefined}
      className="dimmable min-w-0"
    >
      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-6 sm:py-5">
          <div className="flex min-w-0 flex-col gap-1">
            <CardTitle className="text-base">
              <h2
                ref={title}
                id="events-title"
                tabIndex={-1}
                className="flex scroll-mt-40 items-center gap-2 rounded-sm focus-visible:ring-2 focus-visible:ring-ring sm:scroll-mt-24"
              >
                <RefreshCw
                  className="size-4 text-muted-foreground"
                  aria-hidden="true"
                />
                {events.title}
              </h2>
            </CardTitle>
            {summary && (summary.total > 0 || filtered) ? (
              <CardDescription
                className="tabular-nums"
                aria-live="polite"
                aria-atomic="true"
              >
                {filtered
                  ? events.matchesInRange(
                      summary.total,
                      current?.rangeTotal ??
                        response?.summary.total ??
                        summary.total,
                      range,
                    )
                  : events.totalInRange(summary.total, range)}
                {summary.latest && (
                  <>
                    {events.latestPrefix}
                    <time dateTime={summary.latest}>
                      {formatDateTime(Date.parse(summary.latest))}
                    </time>
                  </>
                )}
                {asOf !== undefined && (
                  <span className="ml-2 inline-block text-xs">
                    {events.snapshot(formatDateTime(asOf))}
                  </span>
                )}
              </CardDescription>
            ) : null}
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <LineSelector
              lines={options}
              selected={line}
              allDevices={allDevices}
              disabled={dimmed}
              onChange={(next) => changeFilter({ line: next })}
            />
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              disabled={dimmed}
              className="max-w-full max-sm:w-full"
              aria-label={events.filterAriaLabel}
              value={filter}
              onValueChange={(value) => {
                if (isEventFilter(value)) changeFilter({ filter: value });
              }}
            >
              {EVENT_FILTERS.map((option) => (
                <ToggleGroupItem
                  key={option}
                  value={option}
                  className="min-w-0 px-1.5 data-[state=on]:font-medium max-sm:min-h-11 max-sm:flex-1 sm:px-2.5 pointer-coarse:min-h-11"
                >
                  {events.filters[option]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {(line || filter !== "all") && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="max-sm:min-h-11 pointer-coarse:min-h-11"
                onClick={() => setSelection(initialSelection)}
              >
                <X className="size-3.5" aria-hidden="true" />
                {events.clearFilters}
              </Button>
            )}
          </div>
        </CardHeader>
        {bucket !== undefined && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/40 px-4 py-2 text-sm tabular-nums sm:px-6">
            <span>
              {events.bucket(
                formatDateTime(bucket),
                formatDateTime(bucket + getBucketMinutes(hours) * 60_000),
              )}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:min-h-11 pointer-coarse:min-h-11"
              onClick={() =>
                changeFilter({ bucket: undefined, asOf: undefined })
              }
            >
              <X className="size-3.5" aria-hidden="true" />
              {events.clearBucket}
            </Button>
          </div>
        )}
        {response?.summary.linesTruncated && (
          <p className="px-4 py-2 text-xs text-muted-foreground sm:px-6">
            {events.limitedLines(response.summary.lineOptions.length)}
          </p>
        )}
        {url && request.error ? (
          <EventRequestError
            error={request.error}
            cached={!!current}
            retrying={request.isValidating}
            retry={() => void request.mutate()}
          />
        ) : null}
        {summary && summary.total > 0 && (
          <EventSummary summary={summary} allDevices={allDevices} />
        )}
        {emptyText ? (
          <CardContent className="py-6">
            <p role="status" className="text-sm text-muted-foreground">
              {emptyText}
            </p>
          </CardContent>
        ) : rows.length ? (
          <EventTable
            rows={rows}
            allDevices={allDevices}
            onInspectLine={dimmed ? undefined : onInspectLine}
          />
        ) : null}
        {(pages > 1 || canResetPage) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm sm:px-6">
            {canResetPage && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="max-sm:min-h-11 pointer-coarse:min-h-11"
                onClick={() => changePage(1, bucket === undefined)}
              >
                {bucket === undefined ? events.latestPage : events.firstPage}
              </Button>
            )}
            {pages >= page && (
              <div className="ml-auto flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-sm:min-h-11 pointer-coarse:min-h-11"
                  disabled={page <= 1 || dimmed}
                  onClick={() => changePage(page - 1)}
                >
                  {events.previous}
                </Button>
                <span role="status" className="text-xs tabular-nums">
                  {events.page(page, pages)}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-sm:min-h-11 pointer-coarse:min-h-11"
                  disabled={page >= pages || dimmed}
                  onClick={() => changePage(page + 1)}
                >
                  {events.next}
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>
    </section>
  );
}
