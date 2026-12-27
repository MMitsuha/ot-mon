"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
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
import { type DashboardHours, rangeLabel } from "@/lib/time-range";
import type { LineSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import Legend from "./Legend";
import LineTimeline from "./LineTimeline";
import TimeChart from "./TimeChart";

interface LinesProps {
  device: string;
  hours: DashboardHours;
  unit: SpeedUnit;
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
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
      <span className="text-destructive">
        Could not load {subject}.
        {asOf && ` Showing data from ${dateTime(asOf)}.`}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={retrying}
        onClick={retry}
      >
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

function LineDetail({
  device,
  hours,
  unit,
  line,
}: LinesProps & { line: LineSummary }) {
  const { data, failure } = useLineHistory(device, hours, line.tag);
  const chart = useMemo(
    () => data && buildLineChart(data, line, hours, unit),
    [data, line, hours, unit],
  );
  // A line with only a relogin in range has no measured rates or traffic.
  const speed = (value: number) =>
    line.coverage ? formatSpeed(value, unit) : "—";
  const metrics = [
    ["Avg down", speed(line.avgDown)],
    ["Avg up", speed(line.avgUp)],
    ["Peak down", speed(line.peakDown)],
    ["Peak up", speed(line.peakUp)],
    ["Downloaded", line.coverage ? formatBytes(line.downBytes) : "—"],
    ["Uploaded", line.coverage ? formatBytes(line.upBytes) : "—"],
    ["Last seen", dateTime(line.lastSeen)],
    ["Last relogin", dateTime(line.lastRelogin)],
  ];

  return (
    // Keep the chart inside the visible card when the table scrolls sideways.
    <div className="sticky left-0 flex w-[100cqw] flex-col gap-4 px-4 py-5 sm:px-6">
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
      {failure && <LineError subject="line history" {...failure} />}
      {chart && !chart.empty ? (
        <>
          <Legend
            items={[
              ...chart.series,
              { label: "Range average", tone: "average" },
            ]}
          />
          <TimeChart model={chart} title={`${line.tag} speed`} height="180px" />
        </>
      ) : !failure ? (
        <p role="status" className="text-sm text-muted-foreground">
          {chart ? "No speed samples in this range." : "Loading line history…"}
        </p>
      ) : null}
    </div>
  );
}

export function LineTable({
  lines,
  ...props
}: LinesProps & { lines: LineSummary[] }) {
  const [sort, setSort] = useState<LineSort>({
    key: "tag",
    direction: "ascending",
  });
  const [expanded, setExpanded] = useState<string | null>(null);
  const sorted = useMemo(() => sortLines(lines, sort), [lines, sort]);
  const speed = (value: number | null) =>
    value === null ? "—" : formatSpeed(value, props.unit);

  return (
    <Table aria-labelledby="lines-title">
      <TableHeader>
        <TableRow className="bg-muted/30 hover:bg-muted/30">
          {LINE_COLUMNS.map(({ key, label }) => {
            const direction = key === sort.key ? sort.direction : undefined;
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
                    "sticky left-0 z-10 min-w-28 bg-muted pl-4 sm:pl-6",
                  key === "relogins" && "pr-4 sm:pr-6",
                )}
              >
                <button
                  type="button"
                  className="inline-flex h-10 cursor-pointer scroll-ml-36 items-center gap-1 rounded-sm uppercase hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() =>
                    setSort({
                      key,
                      direction:
                        direction === "descending" || (!direction && text)
                          ? "ascending"
                          : "descending",
                    })
                  }
                >
                  {label}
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
              <TableRow className="text-right font-mono text-xs tabular-nums">
                <TableHead
                  scope="row"
                  className="sticky left-0 z-10 bg-card py-1 pl-4 tracking-normal text-foreground normal-case sm:pl-6"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-ml-2 h-auto min-h-10 w-max max-w-32 whitespace-normal text-left"
                    aria-label={`${line.tag} speed history`}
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
                  <Badge variant={STATUS_VARIANT[status]}>{status}</Badge>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {line.lastSeen
                      ? `Last seen ${dateTime(line.lastSeen)}`
                      : "No line samples"}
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
                    Coverage {formatPercent(line.coverage)}
                  </div>
                </TableCell>
                <TableCell className="pr-4 sm:pr-6">{line.relogins}</TableCell>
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
  );
}

export default function LinesSection(props: LinesProps) {
  const { device, hours } = props;
  if (!device || device === ALL_DEVICES) return null;
  // Reset expansion even if another selection has a cached line with the same tag.
  return <DeviceLines key={`${device}|${hours}`} {...props} />;
}

function DeviceLines(props: LinesProps) {
  const { data, failure } = useLines(props.device, props.hours);
  return (
    <>
      <section aria-labelledby="lines-title">
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-4 [.border-b]:pb-4">
            <CardTitle className="text-base">
              <h2 id="lines-title">Line Statistics</h2>
            </CardTitle>
            <span className="text-xs text-muted-foreground">
              Upload share by bytes · Coverage by device samples
            </span>
          </CardHeader>
          {failure && (
            <CardContent className="py-4">
              <LineError subject="line statistics" {...failure} />
            </CardContent>
          )}
          {data?.lines.length ? (
            <CardContent className="@container px-0">
              <LineTable lines={data.lines} {...props} />
            </CardContent>
          ) : !failure ? (
            <CardContent
              className="py-5 text-sm text-muted-foreground"
              role="status"
            >
              {data
                ? `No line samples in the last ${rangeLabel(props.hours)}.`
                : "Loading line statistics…"}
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
