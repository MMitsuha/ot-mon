"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { LineFocus } from "@/hooks/use-dashboard-navigation";
import { useLineHistory, useLines } from "@/hooks/use-lines";
import { ALL_DEVICES } from "@/lib/all-devices";
import {
  formatBytes,
  formatDateTime,
  formatPercent,
  formatSpeed,
} from "@/lib/format";
import {
  buildLineChart,
  LINE_COLUMNS,
  type LineSort,
  lineStatus,
  sortLines,
} from "@/lib/line-view";
import type { SpeedUnit } from "@/lib/speed-unit";
import type { DashboardHours } from "@/lib/time-range";
import type { LineSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import Legend from "./Legend";
import LineTimeline from "./LineTimeline";
import TimeChart from "./TimeChart";

interface LinesProps {
  device: string;
  hours: DashboardHours;
  unit: SpeedUnit;
  focusLine?: LineFocus;
}

const STATUS_VARIANT = {
  Connected: "success",
  Connecting: "warning",
  Disconnected: "destructive",
  Missing: "secondary",
  Stale: "secondary",
  Unknown: "outline",
} as const;

const dateTime = (iso: string | null) =>
  iso ? formatDateTime(Date.parse(iso)) : "—";

function LineError({
  subject,
  asOf,
  retrying,
  retry,
}: {
  subject: string;
  asOf?: string;
  retrying: boolean;
  retry: () => void;
}) {
  const { messages } = useLocale();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
      <span className="text-destructive">
        {messages.lines.loadError(subject, asOf ? dateTime(asOf) : undefined)}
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
    </div>
  );
}

function LineDetail({
  device,
  hours,
  unit,
  focusLine,
  line,
}: LinesProps & { line: LineSummary }) {
  const { locale, messages } = useLocale();
  const { data, failure } = useLineHistory(device, hours, line.tag);
  const chart = useMemo(
    () => data && buildLineChart(data, line, hours, unit, locale),
    [data, line, hours, unit, locale],
  );
  const speed = (value: number | null) =>
    value == null ? "—" : formatSpeed(value, unit);
  const eventTime = focusLine?.tag === line.tag ? focusLine.time : undefined;
  // Exclude the event's own bucket, which can also contain pre-redial values.
  const after =
    eventTime == null
      ? undefined
      : data?.points.find(
          (point) =>
            Date.parse(point.timestamp) > eventTime &&
            (point.down != null || point.up != null),
        );
  const metrics = [
    [messages.lines.detail.avgDown, speed(line.avgDown)],
    [messages.lines.detail.avgUp, speed(line.avgUp)],
    [messages.lines.detail.peakDown, speed(line.peakDown)],
    [messages.lines.detail.peakUp, speed(line.peakUp)],
    [
      messages.lines.detail.downloaded,
      line.downBytes == null ? "—" : formatBytes(line.downBytes),
    ],
    [
      messages.lines.detail.uploaded,
      line.upBytes == null ? "—" : formatBytes(line.upBytes),
    ],
    [messages.lines.detail.lastSeen, dateTime(line.lastSeen)],
    [messages.lines.detail.lastRelogin, dateTime(line.lastRelogin)],
  ];

  return (
    // Keep the chart inside the visible card when the table scrolls sideways.
    <div className="sticky left-0 flex w-[100cqw] flex-col gap-4 px-4 py-5 sm:px-6">
      {eventTime != null && (
        <div
          className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
          role="status"
        >
          <strong className="font-medium">
            {messages.lines.eventAt(formatDateTime(eventTime))}
          </strong>
          {after ? (
            <>
              <span>
                {messages.lines.afterEvent(dateTime(after.timestamp))}
              </span>
              <span className="font-mono tabular-nums">
                {messages.common.download} {speed(after.down)} ·{" "}
                {messages.common.upload} {speed(after.up)}
              </span>
            </>
          ) : (
            data && <span>{messages.lines.waitingAfter}</span>
          )}
        </div>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {label}
            </dt>
            <dd className="font-mono text-sm font-medium tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {failure && (
        <LineError subject={messages.lines.subjectHistory} {...failure} />
      )}
      {chart && !chart.empty ? (
        <>
          <Legend
            items={[
              ...chart.series,
              { label: messages.speed.rangeAverage, tone: "average" },
            ]}
          />
          <TimeChart
            model={chart}
            title={messages.lines.chartTitle(line.tag)}
            height="180px"
          />
        </>
      ) : !failure ? (
        <p role="status" className="text-sm text-muted-foreground">
          {chart
            ? messages.lines.noSpeedSamples
            : messages.lines.loadingHistory}
        </p>
      ) : null}
    </div>
  );
}

export function LineTable({
  lines,
  ...props
}: LinesProps & { lines: LineSummary[] }) {
  const { locale, messages } = useLocale();
  const [sort, setSort] = useState<LineSort>({
    key: "tag",
    direction: "ascending",
  });
  const { focusLine } = props;
  const [lastFocus, setLastFocus] = useState<LineFocus>();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [issuesFirst, setIssuesFirst] = useState(false);
  if (focusLine && focusLine !== lastFocus) {
    setLastFocus(focusLine);
    setExpanded(focusLine.tag ?? null);
    setIssuesFirst(!focusLine.tag);
  }
  const sorted = useMemo(() => {
    const rows = sortLines(lines, sort, locale);
    return issuesFirst
      ? rows.sort(
          (a, b) =>
            Number(a.status === "connected") - Number(b.status === "connected"),
        )
      : rows;
  }, [lines, sort, locale, issuesFirst]);
  const speed = (value: number | null) =>
    value === null ? "—" : formatSpeed(value, props.unit);

  if (!lines.length) return null;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-2 px-4 py-2 sm:px-6">
        <Button
          size="sm"
          variant={issuesFirst ? "default" : "outline"}
          aria-pressed={issuesFirst}
          onClick={() => setIssuesFirst(!issuesFirst)}
        >
          {messages.lines.problemsFirst}
        </Button>
        <span className="text-xs text-muted-foreground @min-[850px]:hidden">
          {messages.lines.moreColumns}
        </span>
      </div>
      {focusLine?.tag && !lines.some((row) => row.tag === focusLine.tag) && (
        <p className="px-4 py-2 text-sm text-muted-foreground" role="status">
          {messages.lines.missingLine}
        </p>
      )}
      <Table aria-labelledby="lines-title">
        <TableHeader>
          <TableRow className="bg-muted/30 hover:bg-muted/30">
            {LINE_COLUMNS.map(({ key }) => {
              const direction =
                !issuesFirst && key === sort.key ? sort.direction : undefined;
              const Icon = !direction
                ? ArrowUpDown
                : direction === "ascending"
                  ? ArrowUp
                  : ArrowDown;
              const text = key === "tag" || key === "status";
              return (
                <TableHead
                  key={key}
                  scope="col"
                  aria-sort={direction}
                  className={cn(
                    !text && "text-right",
                    key === "tag" &&
                      "sticky left-0 z-10 bg-muted pl-3 text-foreground sm:min-w-28 sm:pl-6",
                    key === "relogins" && "pr-4 sm:pr-6",
                  )}
                >
                  <button
                    type="button"
                    className="inline-flex h-11 cursor-pointer scroll-ml-36 items-center gap-1 rounded-sm uppercase hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setIssuesFirst(false);
                      setSort({
                        key,
                        direction:
                          direction === "descending" || (!direction && text)
                            ? "ascending"
                            : "descending",
                      });
                    }}
                  >
                    {messages.lines.columns[key]}
                    <Icon className="size-3.5" aria-hidden="true" />
                  </button>
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((line) => {
            const open = expanded === line.tag;
            const status = lineStatus(line.status);
            return (
              <Fragment key={line.tag}>
                <TableRow
                  data-inspect-line={
                    open && focusLine?.tag === line.tag ? "" : undefined
                  }
                  className="text-right font-mono text-xs tabular-nums"
                >
                  <TableHead
                    scope="row"
                    className="sticky left-0 z-10 bg-card py-1 pl-4 tracking-normal text-foreground normal-case sm:pl-6"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="-ml-2 h-auto min-h-10 w-max max-w-24 whitespace-normal sm:max-w-32 text-left"
                      aria-label={messages.lines.speedHistoryAriaLabel(
                        line.tag,
                      )}
                      aria-expanded={open}
                      aria-controls={open ? "line-details" : undefined}
                      onClick={() => setExpanded(open ? null : line.tag)}
                    >
                      <ChevronRight
                        className={cn(
                          "size-3.5 text-muted-foreground",
                          open && "rotate-90",
                        )}
                        aria-hidden="true"
                      />
                      <span className="wrap-anywhere">{line.tag}</span>
                    </Button>
                  </TableHead>
                  <TableCell className="py-2 text-left font-sans">
                    <Badge variant={STATUS_VARIANT[status]}>
                      {messages.lines.status[status]}
                    </Badge>
                    <div
                      className="mt-1 flex flex-col gap-x-2 font-mono text-xs tabular-nums @min-[760px]:hidden"
                      aria-hidden="true"
                    >
                      <span className="@min-[340px]:hidden">
                        {messages.lines.columns.down} {speed(line.down)}
                      </span>
                      <span>
                        {messages.lines.columns.up} {speed(line.up)}
                      </span>
                      <span>
                        {messages.lines.columns.onlineRate}{" "}
                        {line.onlineRate == null
                          ? "—"
                          : formatPercent(line.onlineRate)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {line.lastSeen
                        ? messages.lines.lastSeen(dateTime(line.lastSeen))
                        : messages.lines.noLineSamples}
                    </div>
                  </TableCell>
                  <TableCell>{speed(line.down)}</TableCell>
                  <TableCell>{speed(line.up)}</TableCell>
                  <TableCell>
                    {line.share === null ? "—" : formatPercent(line.share)}
                  </TableCell>
                  <TableCell className="py-2">
                    {line.onlineRate === null
                      ? "—"
                      : formatPercent(line.onlineRate)}
                    <div className="mt-0.5 font-sans text-xs text-muted-foreground">
                      {messages.lines.coverage(formatPercent(line.coverage))}
                    </div>
                  </TableCell>
                  <TableCell className="pr-4 sm:pr-6">
                    {line.relogins}
                  </TableCell>
                </TableRow>
                {open && (
                  <TableRow
                    id="line-details"
                    className="bg-muted/20 hover:bg-muted/20"
                  >
                    <TableCell
                      colSpan={LINE_COLUMNS.length}
                      className="p-0 whitespace-normal"
                    >
                      <LineDetail {...props} line={line} />
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}

export default function LinesSection(props: LinesProps) {
  const { device } = props;
  if (!device || device === ALL_DEVICES) return null;
  // Preserve the table state across time ranges, never across devices.
  return <DeviceLines key={device} {...props} />;
}

function DeviceLines(props: LinesProps) {
  const { messages } = useLocale();
  const { data, failure } = useLines(props.device, props.hours);
  return (
    <>
      <section aria-labelledby="lines-title">
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-4 [.border-b]:pb-4">
            <CardTitle className="text-base">
              <h2 id="lines-title">{messages.lines.title}</h2>
            </CardTitle>
            <span className="text-xs text-muted-foreground">
              {messages.lines.subtitle}
            </span>
          </CardHeader>
          {failure && (
            <CardContent className="py-4">
              <LineError subject={messages.lines.subjectStats} {...failure} />
            </CardContent>
          )}
          <CardContent className="@container px-0">
            <LineTable lines={data?.lines ?? []} {...props} />
          </CardContent>
          {!data?.lines.length && !failure ? (
            <CardContent
              className="py-5 text-sm text-muted-foreground"
              role="status"
            >
              {data
                ? messages.lines.noSamplesInRange(
                    messages.timeRange.phrase(props.hours),
                  )
                : messages.lines.loadingStats}
            </CardContent>
          ) : null}
        </Card>
      </section>
      {data?.timeline.length ? (
        <LineTimeline data={data} hours={props.hours} />
      ) : null}
    </>
  );
}
