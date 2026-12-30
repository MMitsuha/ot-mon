"use client";

import {
  type KeyboardEvent,
  type PointerEvent,
  useMemo,
  useState,
} from "react";
import { useChartCursor } from "@/components/ChartCursor";
import { useLocale } from "@/components/LocaleProvider";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { chartX } from "@/lib/chart";
import { formatAxisTime, formatDateTime } from "@/lib/format";
import {
  buildLineTimeline,
  describeLineBucket,
  LINE_STATES,
  lineTimelinePosition,
  timelineReadout,
} from "@/lib/line-view";
import type { DashboardHours } from "@/lib/time-range";
import type { LinesResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

const STATE_COLOR = {
  connected: "text-success",
  connecting: "text-warning",
  offline: "text-destructive",
  missing: "text-muted-foreground",
  unknown: "text-border",
} as const;

/** The top four pixels hold event ticks, even over a gap in device samples. */
function renderBands({ rows, width }: ReturnType<typeof buildLineTimeline>) {
  return rows.map(({ tag, paths }) => (
    <div
      key={tag}
      className="pointer-events-none relative h-8"
      aria-hidden="true"
    >
      <div className="chart-gap-pattern absolute inset-x-0 top-2 h-5 rounded-xs" />
      <svg
        viewBox={`0 -20 ${width} 120`}
        preserveAspectRatio="none"
        className="absolute inset-x-0 bottom-1 h-6 w-full"
      >
        {LINE_STATES.map((state) =>
          paths[state] ? (
            <path
              key={state}
              className={cn("fill-current", STATE_COLOR[state])}
              d={paths[state]}
              stroke={state === "offline" ? "currentColor" : "none"}
              vectorEffect="non-scaling-stroke"
            />
          ) : null,
        )}
        {paths.relogins && (
          <path
            d={paths.relogins}
            className="stroke-series-blue"
            strokeWidth={2.5}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
    </div>
  ));
}

export default function LineTimeline({
  data,
  hours,
}: {
  data: LinesResponse;
  hours: DashboardHours;
}) {
  const { locale, messages } = useLocale();
  const stateLabels = {
    connected: messages.lines.status.Connected,
    connecting: messages.lines.status.Connecting,
    offline: messages.lines.status.Disconnected,
    missing: messages.lines.status.Missing,
    unknown: messages.lines.status.Unknown,
  };
  const guide = messages.lines.timeline.guide;
  const model = useMemo(() => buildLineTimeline(data, hours), [data, hours]);
  const bands = useMemo(() => renderBands(model), [model]);
  const { start, end, interval, width, rows } = model;
  const { time, setTime, local } = useChartCursor();
  const [focus, setFocus] = useState<{ tag: string; keyboard: boolean } | null>(
    null,
  );
  const cursor = time !== null && time >= start && time < end ? time : null;
  const row = local ? rows.findIndex((item) => item.tag === focus?.tag) : -1;
  const active = row >= 0 && cursor !== null ? rows[row] : null;
  const reading =
    active && cursor !== null
      ? `${active.tag} · ${formatDateTime(cursor)} · ${describeLineBucket(active.samples.get(cursor), locale)}`
      : null;

  function select(column: number, row: number, keyboard: boolean) {
    const point = lineTimelinePosition(model, column, row);
    if (!point) return;
    if (!local || time !== point.time) setTime(point.time);
    if (focus?.tag !== point.tag || focus.keyboard !== keyboard) {
      setFocus({ tag: point.tag, keyboard });
    }
  }

  function clear() {
    setFocus(null);
    setTime(null);
  }

  function onPointer(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    select(
      ((event.clientX - rect.left) / rect.width) * width,
      ((event.clientY - rect.top) / rect.height) * rows.length,
      false,
    );
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const column = cursor === null ? width : (cursor - start) / interval;
    const line = Math.max(row, 0);
    switch (event.key) {
      case "Home":
        select(0, line, true);
        break;
      case "End":
        select(width, line, true);
        break;
      case "ArrowLeft":
        select(cursor === null ? width : column - 1, line, true);
        break;
      case "ArrowRight":
        select(column + 1, line, true);
        break;
      case "ArrowUp":
        select(column, line - 1, true);
        break;
      case "ArrowDown":
        select(column, row + 1, true);
        break;
      case "Escape":
        clear();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return (
    <section aria-labelledby="timeline-title">
      <Card className="gap-4">
        <CardHeader className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border/60 [.border-b]:pb-4">
          <CardTitle className="text-base">
            <h2 id="timeline-title">{messages.lines.timeline.title}</h2>
          </CardTitle>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
            {LINE_STATES.map((state) =>
              state === "unknown" &&
              !rows.some((item) => item.paths.unknown) ? null : (
                <span key={state} className="inline-flex items-center gap-1.5">
                  <span
                    className={cn(
                      "size-2.5 rounded-xs bg-current",
                      STATE_COLOR[state],
                    )}
                  />
                  {stateLabels[state]}
                </span>
              ),
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="chart-gap-pattern size-2.5 rounded-xs border" />
              {messages.common.noSamples}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-0.5 bg-series-blue" />
              {messages.lines.timeline.relogin}
            </span>
          </div>
        </CardHeader>
        <CardContent>
          <figure className="m-0 space-y-2">
            <div className="grid grid-cols-[72px_minmax(0,1fr)]">
              <div
                className="pr-2 font-mono text-xs tabular-nums"
                aria-hidden="true"
              >
                {rows.map(({ tag }, index) => (
                  <div
                    key={tag}
                    title={tag}
                    className={cn(
                      "h-8 truncate leading-8",
                      index !== row && "text-muted-foreground",
                    )}
                  >
                    {tag}
                  </div>
                ))}
              </div>
              <div
                className="relative cursor-crosshair touch-pan-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-card"
                role="img"
                tabIndex={0}
                aria-label={messages.lines.timeline.plotAriaLabel(guide)}
                onPointerDown={onPointer}
                onPointerMove={onPointer}
                onPointerCancel={clear}
                onPointerLeave={(event) => {
                  if (!focus?.keyboard && event.pointerType === "mouse")
                    clear();
                }}
                onKeyDown={navigate}
                onBlur={clear}
              >
                {bands}
                {active && (
                  <div
                    className="pointer-events-none absolute inset-x-0 mt-2 h-5 ring-1 ring-ring ring-offset-1 ring-offset-card"
                    style={{ top: `${(100 * row) / rows.length}%` }}
                  />
                )}
                {cursor !== null && (
                  <div
                    className="pointer-events-none absolute inset-y-0 border-l border-foreground ring-1 ring-card/60"
                    style={{ left: `${chartX(model, cursor)}%` }}
                  />
                )}
              </div>
              <div
                className="relative col-start-2 mt-1 h-4 font-mono text-[11px] tabular-nums text-muted-foreground"
                aria-hidden="true"
              >
                {[0, 0.25, 0.5, 0.75, 1].map((fraction, i) => (
                  <span
                    key={fraction}
                    className={cn(
                      "absolute -translate-x-1/2 first:translate-x-0 last:-translate-x-full",
                      i % 2 === 1 && "hidden sm:block",
                    )}
                    style={{ left: `${fraction * 100}%` }}
                  >
                    {formatAxisTime(start + fraction * (end - start), hours)}
                  </span>
                ))}
              </div>
            </div>
            <figcaption className="wrap-anywhere text-xs tabular-nums">
              {reading ?? (
                <span className="text-muted-foreground">
                  {cursor === null
                    ? messages.lines.timeline.inspectHint(guide)
                    : `${formatDateTime(cursor)} · ${timelineReadout(rows, cursor, locale)}`}
                </span>
              )}
              <span className="sr-only" aria-live="polite" aria-atomic="true">
                {focus?.keyboard ? reading : null}
              </span>
            </figcaption>
          </figure>
        </CardContent>
      </Card>
    </section>
  );
}
