"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import { useLocale } from "@/components/LocaleProvider";
import { Button } from "@/components/ui/button";
import {
  bucketInterval,
  chartInterval,
  chartKeyIndex,
  type ChartAverage,
  type ChartMarker,
  type ChartModel,
  cursorAtTime,
  cursorStops,
  cursorTime,
  markerTarget,
  type SeriesTone,
  VIEW_HEIGHT,
  VIEW_WIDTH,
} from "@/lib/chart";
import type { Messages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useChartCursor } from "./ChartCursor";
import { SERIES_SWATCH_CLASS } from "./Legend";

/** About the tooltip's width; it flips sides to stay inside the plot. */
const TOOLTIP_WIDTH = 224;
const TOOLTIP_OFFSET = 12;

const TONE_STYLE = {
  accent: {
    area: "fill-series-accent",
    line: "stroke-series-accent",
    strokeWidth: 1.75,
    border: "border-series-accent",
    label: "text-series-accent-label",
  },
  ink: {
    area: "fill-series-ink",
    line: "stroke-series-ink",
    strokeWidth: 1.25,
    border: "border-series-ink",
    label: "text-series-ink-label",
  },
  blue: {
    area: "fill-series-blue",
    line: "stroke-series-blue",
    strokeWidth: 1.5,
    border: "border-series-blue",
    label: "text-series-blue-label",
  },
} satisfies Record<SeriesTone, object>;

const AVERAGE_SIDE_CLASS: Record<ChartAverage["side"], string> = {
  left: "left-1.5",
  right: "right-1.5",
  middle: "left-1/2 -translate-x-1/2",
};

interface TimeChartProps {
  model: ChartModel;
  /** Names the chart for assistive technology, e.g. "Speed". */
  title: string;
  /** Plot height; omit to fill the parent's height. */
  height?: string;
  /** Nothing has loaded for the current selection yet. */
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  /** The model still shows the previous selection while this one loads. */
  dimmed?: boolean;
  showAverages?: boolean;
  markers?: readonly ChartMarker[];
  onInspectBucket?: (time: number) => void;
  bucketNote?: string;
  details?: (time: number) => readonly { label: string; value: string }[];
}

interface Hover {
  by: "pointer" | "keyboard";
  width: number;
}

export function chartReadout(
  model: ChartModel,
  { time, sample }: NonNullable<ReturnType<typeof cursorAtTime>>,
  details: TimeChartProps["details"],
  messages: Messages,
) {
  // Speed details, including relogins during an outage, refer to one bucket.
  const gap =
    !sample &&
    !details &&
    model.gaps.find(({ start, end }) => time >= start && time <= end);
  const heading = gap
    ? chartInterval(gap.start, gap.end)
    : bucketInterval(model, time, messages.chart.partialInterval);

  const rows: { label: string; tone?: SeriesTone; value: string }[] =
    model.series.map(({ label, tone }, index) => {
      const value = sample?.values[index];
      return {
        label,
        tone,
        value: value == null ? messages.common.noSample : model.format(value),
      };
    });
  if (details) rows.push(...details(time));
  return { heading, rows };
}

function tooltipPlacement(x: number, width: number): CSSProperties {
  const pointer = (x / 100) * width;
  if (pointer + TOOLTIP_OFFSET + TOOLTIP_WIDTH <= width) {
    return { left: `calc(${x}% + ${TOOLTIP_OFFSET}px)` };
  }
  if (pointer - TOOLTIP_OFFSET - TOOLTIP_WIDTH >= 0) {
    return { right: `calc(${100 - x}% + ${TOOLTIP_OFFSET}px)` };
  }
  // Too narrow for either side: pin it to the edge away from the pointer.
  return pointer < width / 2 ? { right: 0 } : { left: 0 };
}

function describe(
  title: string,
  model: ChartModel,
  hasMarkers: boolean,
  messages: Messages,
): string {
  if (model.empty) {
    return hasMarkers
      ? messages.chart.emptyWithMarkers(title)
      : messages.chart.emptyAriaLabel(title);
  }
  const averages = model.series.flatMap(({ average, label }) =>
    average === null ? [] : [`${label} ${model.format(average)}`],
  );
  return messages.chart.ariaLabel(
    title,
    model.samples.length,
    averages,
    hasMarkers,
  );
}

function ChartError({
  model,
  title,
  loading,
  onRetry,
}: Pick<TimeChartProps, "model" | "title" | "loading" | "onRetry">) {
  const { messages } = useLocale();
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-center gap-2 text-center text-sm font-medium"
    >
      <span>
        {model.empty
          ? messages.chart.loadFailed(title)
          : messages.chart.refreshFailed(title)}
      </span>
      {onRetry && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="pointer-events-auto max-sm:min-h-11 pointer-coarse:min-h-11"
          onClick={onRetry}
          disabled={loading}
          aria-label={messages.chart.retry(title)}
        >
          {loading ? messages.common.retrying : messages.common.retry}
        </Button>
      )}
    </div>
  );
}

/** One tab stop for the whole track. Arrow keys move between event buckets
 * without walking hundreds of intervening speed samples. */
function MarkerTrack({
  model,
  markers,
  onInspectBucket,
  onSelect,
  onClear,
}: {
  model: ChartModel;
  markers: readonly ChartMarker[];
  onInspectBucket: (time: number) => void;
  onSelect: (time: number, hover: Hover) => void;
  onClear: () => void;
}) {
  const { messages } = useLocale();
  const [selected, setSelected] = useState<number | null>(null);
  const current = markers.findIndex((marker) => marker.time === selected);
  const stop = current < 0 ? markers.length - 1 : current;
  return (
    <div
      role="group"
      aria-label={messages.speed.markerNavigation}
      className="pointer-events-none relative col-start-2 row-start-1 h-11 -translate-y-1/2 self-start"
    >
      {markers.map((marker, index) => (
        <button
          type="button"
          key={marker.time}
          data-chart-time={marker.time}
          tabIndex={index === stop ? 0 : -1}
          aria-label={messages.speed.inspectBucket(
            bucketInterval(model, marker.time, messages.chart.partialInterval),
            marker.warning,
          )}
          className="pointer-events-auto absolute inset-y-0 h-full cursor-pointer touch-pan-y rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={markerTarget(markers, index)}
          onClick={() => onInspectBucket(marker.time)}
          onPointerEnter={(event) => {
            if (!event.isPrimary) return;
            onSelect(marker.time, {
              by: "pointer",
              width: event.currentTarget.parentElement?.clientWidth ?? 0,
            });
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== "touch") onClear();
          }}
          onPointerCancel={onClear}
          onFocus={(event) => {
            setSelected(marker.time);
            onSelect(marker.time, {
              by: "keyboard",
              width: event.currentTarget.parentElement?.clientWidth ?? 0,
            });
          }}
          onBlur={onClear}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClear();
            const next = chartKeyIndex(event.key, index, markers.length);
            if (next === null) return;
            event.preventDefault();
            const target = event.currentTarget.parentElement?.children[next];
            if (target instanceof HTMLButtonElement) target.focus();
          }}
        />
      ))}
    </div>
  );
}

/** Only this layer consumes cursor updates. The SVG and axes stay static. */
function InteractivePlot({
  model,
  height,
  dimmed,
  markers,
  onInspectBucket,
  bucketNote,
  averages,
  details,
  label,
  children,
}: Pick<
  TimeChartProps,
  | "model"
  | "height"
  | "dimmed"
  | "markers"
  | "details"
  | "onInspectBucket"
  | "bucketNote"
> & {
  label: string;
  averages: readonly ChartAverage[];
  children: ReactNode;
}) {
  const { messages } = useLocale();
  const { time, setTime, local } = useChartCursor();
  const [hover, setHover] = useState<Hover>({ by: "pointer", width: 0 });
  const stops = useMemo(() => cursorStops(model, markers), [model, markers]);
  const active =
    !dimmed && time !== null ? cursorAtTime(model, time, markers) : null;
  const reading = active
    ? chartReadout(model, active, local ? details : undefined, messages)
    : null;
  const selectedMarker =
    local &&
    onInspectBucket &&
    active &&
    markers?.find((marker) => marker.time === active.time);
  const track = useMemo(
    () =>
      !dimmed && markers?.length && onInspectBucket ? (
        <MarkerTrack
          model={model}
          markers={markers}
          onInspectBucket={onInspectBucket}
          onSelect={(next, hover) => {
            setHover(hover);
            setTime(next);
          }}
          onClear={() => setTime(null)}
        />
      ) : null,
    [dimmed, markers, model, onInspectBucket, setTime],
  );

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dimmed || !event.isPrimary || stops.length === 0) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width === 0) return;
    // A marker can be wider than its bucket on longer ranges.
    const marker =
      event.target instanceof HTMLElement && event.target.dataset.chartTime;
    const next = marker
      ? Number(marker)
      : cursorTime(model, ((event.clientX - left) / width) * 100, markers);
    if (hover.by !== "pointer" || hover.width !== width) {
      setHover({ by: "pointer", width });
    }
    if (!local || next !== time) setTime(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (dimmed || stops.length === 0) return;
    if (event.key === "Escape") setTime(null);
    if (selectedMarker && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      if (!event.repeat) onInspectBucket?.(selectedMarker.time);
      return;
    }
    const current =
      local && hover.by === "keyboard" && time !== null
        ? stops.indexOf(time)
        : -1;
    const index = chartKeyIndex(event.key, current, stops.length);
    if (index === null) return;
    event.preventDefault();
    setHover({ by: "keyboard", width: event.currentTarget.clientWidth });
    setTime(stops[index]);
  };

  return (
    <>
      <div
        className={cn(
          "relative col-start-2 row-start-1 touch-pan-y border-b border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-card",
          model.empty && "border-t border-border/70",
          model.empty || dimmed ? "cursor-default" : "cursor-crosshair",
        )}
        style={{ height }}
        role="img"
        aria-label={label}
        tabIndex={stops.length && !dimmed ? 0 : undefined}
        onPointerMove={onPointerMove}
        onPointerDown={onPointerMove}
        onPointerCancel={() => setTime(null)}
        onPointerLeave={(event) => {
          if (hover.by === "pointer" && event.pointerType !== "touch") {
            setTime(null);
          }
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setTime(null)}
      >
        {children}
        {active ? (
          <>
            <div
              className="pointer-events-none absolute inset-y-0 border-l border-foreground/45 animate-in fade-in-0 duration-100"
              style={{ left: `${active.x}%` }}
            />
            {active.sample?.y.map((y, index) =>
              y === null ? null : (
                <div
                  key={model.series[index].label}
                  className={cn(
                    "pointer-events-none absolute -ml-1 -mt-1 size-2 rounded-full border-2 bg-card animate-in fade-in-0 zoom-in-50 duration-150",
                    TONE_STYLE[model.series[index].tone].border,
                  )}
                  style={{ left: `${active.x}%`, top: `${y}%` }}
                />
              ),
            )}
          </>
        ) : null}
      </div>
      {track}
      {/* A narrow figure puts the readout below the axis. On wide figures
          the same content floats over the plot, away from the pointer. */}
      {reading && active ? (
        <div
          className="pointer-events-none col-start-1 col-end-3 row-start-3 min-w-0 @min-[34rem]/chart:relative @min-[34rem]/chart:col-start-2 @min-[34rem]/chart:row-start-1 @min-[34rem]/chart:z-10"
          aria-hidden="true"
        >
          <div
            className={cn(
              "flex max-w-full flex-wrap items-baseline gap-x-4 gap-y-1 text-xs tabular-nums @min-[34rem]/chart:absolute",
              local
                ? "@min-[34rem]/chart:top-2 @min-[34rem]/chart:w-56 @min-[34rem]/chart:rounded-md @min-[34rem]/chart:border @min-[34rem]/chart:bg-popover @min-[34rem]/chart:px-2.5 @min-[34rem]/chart:py-2 @min-[34rem]/chart:text-popover-foreground @min-[34rem]/chart:shadow-md"
                : "@min-[34rem]/chart:top-1 @min-[34rem]/chart:rounded-sm @min-[34rem]/chart:bg-card/95 @min-[34rem]/chart:px-1.5 @min-[34rem]/chart:py-1",
            )}
            style={
              local
                ? tooltipPlacement(active.x, hover.width)
                : active.x > 50
                  ? { left: 4 }
                  : { right: 4 }
            }
          >
            {local && (
              <span className="basis-full font-mono text-muted-foreground">
                {reading.heading}
              </span>
            )}
            {reading.rows.map((row) => (
              <span
                key={row.label}
                className={cn(
                  "flex min-w-0 items-baseline gap-1.5 wrap-anywhere",
                  local && "@min-[34rem]/chart:basis-full",
                )}
              >
                {row.tone && (
                  <span
                    className={cn(
                      "hidden w-3.5 shrink-0 self-center @min-[34rem]/chart:inline-block",
                      SERIES_SWATCH_CLASS[row.tone],
                    )}
                  />
                )}
                <span className="flex-auto text-muted-foreground">
                  {row.label}
                </span>
                <span
                  className={cn(
                    "text-right font-mono font-medium",
                    row.tone && TONE_STYLE[row.tone].label,
                  )}
                >
                  {row.value}
                </span>
              </span>
            ))}
            {local && bucketNote && (
              <span className="basis-full text-muted-foreground">
                {bucketNote}
              </span>
            )}
            {selectedMarker && (
              <span className="basis-full">{messages.speed.markerHint}</span>
            )}
          </div>
        </div>
      ) : averages.length ? (
        <div
          className="col-span-2 row-start-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs tabular-nums @min-[34rem]/chart:hidden"
          aria-hidden="true"
        >
          {averages.map((average) => (
            <span key={average.tone} className={TONE_STYLE[average.tone].label}>
              {average.label}
            </span>
          ))}
        </div>
      ) : null}
      {/* Outside the role="img" plot, whose contents are not announced. */}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {reading && local && hover.by === "keyboard"
          ? [
              reading.heading,
              ...reading.rows.map((row) => `${row.label} ${row.value}`),
              bucketNote,
              selectedMarker && messages.speed.markerHint,
            ]
              .filter(Boolean)
              .join(" · ")
          : ""}
      </span>
    </>
  );
}

export default function TimeChart({
  model,
  title,
  height,
  loading = false,
  error = false,
  onRetry,
  dimmed = false,
  showAverages = true,
  markers,
  onInspectBucket,
  bucketNote,
  details,
}: TimeChartProps) {
  const { messages } = useLocale();
  const fill = height === undefined;
  const averages = showAverages ? model.averages : [];
  const hasMarkers = Boolean(markers?.length);
  const label =
    model.empty && (error || loading)
      ? error
        ? messages.chart.loadFailed(title)
        : messages.chart.loadingSamples
      : describe(title, model, hasMarkers, messages);

  return (
    <figure
      className={cn(
        "@container/chart m-0 flex w-full min-w-0 flex-col gap-2",
        fill && "h-full",
      )}
    >
      {error && !model.empty && (
        <ChartError
          model={model}
          title={title}
          loading={loading}
          onRetry={onRetry}
        />
      )}
      <div
        data-dimmed={dimmed && !model.empty ? "" : undefined}
        className={cn(
          "dimmable grid min-h-0 flex-1 grid-cols-[72px_minmax(0,1fr)] gap-y-2",
          fill && "grid-rows-[minmax(0,1fr)]",
        )}
      >
        <div className="relative col-start-1 row-start-1" aria-hidden="true">
          {model.yTicks.map((tick) => (
            <span
              key={tick.position}
              className="pointer-events-none absolute right-2.5 -translate-y-1/2 whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground"
              style={{ top: `${tick.position}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>

        <InteractivePlot
          model={model}
          label={label}
          averages={averages}
          height={height}
          dimmed={dimmed}
          markers={markers}
          onInspectBucket={onInspectBucket}
          bucketNote={bucketNote}
          details={details}
        >
          {model.yTicks.map((tick) => (
            <div
              key={tick.position}
              className="pointer-events-none absolute inset-x-0 border-t border-border/70"
              style={{ top: `${tick.position}%` }}
            />
          ))}

          {model.gaps.map((gap) => (
            <div
              key={gap.start}
              className="chart-gap-pattern pointer-events-none absolute inset-y-0 border-x border-dashed border-border"
              style={{ left: `${gap.left}%`, width: `${gap.width}%` }}
            />
          ))}

          <svg
            className="pointer-events-none absolute inset-0 size-full overflow-visible"
            viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {model.series.map((series) =>
              series.fill && series.area ? (
                <path
                  key={`area-${series.label}`}
                  className={cn(
                    "chart-ink-in stroke-none opacity-[0.12]",
                    TONE_STYLE[series.tone].area,
                  )}
                  d={series.area}
                />
              ) : null,
            )}
            {/* The accent line is drawn last so it stays on top. */}
            {[...model.series]
              .sort(
                (a, b) =>
                  Number(a.tone === "accent") - Number(b.tone === "accent"),
              )
              .map((series) =>
                series.line ? (
                  <path
                    key={`line-${series.label}`}
                    className={cn(
                      "chart-ink-in fill-none",
                      TONE_STYLE[series.tone].line,
                    )}
                    strokeWidth={TONE_STYLE[series.tone].strokeWidth}
                    vectorEffect="non-scaling-stroke"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d={series.line}
                  />
                ) : null,
              )}
          </svg>

          {averages.map((average, index) => (
            <div
              key={index}
              className={cn(
                "pointer-events-none absolute inset-x-0 border-t border-dashed opacity-90",
                TONE_STYLE[average.tone].border,
              )}
              style={{ top: `${average.position}%` }}
            >
              <span
                className={cn(
                  "absolute hidden whitespace-nowrap rounded-xs bg-card px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums @min-[34rem]/chart:block",
                  TONE_STYLE[average.tone].label,
                  AVERAGE_SIDE_CLASS[average.side],
                  average.above ? "bottom-[3px]" : "top-[3px]",
                )}
              >
                {average.label}
              </span>
            </div>
          ))}

          {markers?.map((marker, index) => {
            // Adjacent event buckets would otherwise stack their diamonds.
            const dense =
              marker.x - (markers[index - 1]?.x ?? -Infinity) < 1.5 ||
              (markers[index + 1]?.x ?? Infinity) - marker.x < 1.5;
            return (
              <span
                key={marker.time}
                data-chart-time={onInspectBucket ? undefined : marker.time}
                className={cn(
                  "absolute top-0 -translate-x-1/2 -translate-y-1/2",
                  dense
                    ? "h-1.5 w-px sm:w-0.5"
                    : "size-1.5 rotate-45 ring-1 ring-card sm:size-2",
                  marker.warning ? "bg-destructive" : "bg-series-blue",
                )}
                style={{ left: `${marker.x}%` }}
              />
            );
          })}
        </InteractivePlot>

        {model.empty && (
          <div className="pointer-events-none z-10 col-span-2 row-start-1 flex flex-col items-center justify-center gap-1 px-4 text-center">
            {error ? (
              <ChartError
                model={model}
                title={title}
                loading={loading}
                onRetry={onRetry}
              />
            ) : (
              <div role="status" className="flex flex-col gap-1">
                {loading ? (
                  <span className="text-sm font-medium text-muted-foreground">
                    {messages.chart.loadingSamples}
                  </span>
                ) : (
                  <>
                    <span className="text-sm font-medium text-foreground">
                      {messages.chart.noSamplesTitle}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {hasMarkers && onInspectBucket && !dimmed
                        ? messages.speed.markerHint
                        : messages.chart.noSamplesDescription}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {(!model.empty || hasMarkers) && (
          <div
            className="relative col-start-2 row-start-2 h-4"
            aria-hidden="true"
          >
            {model.xTicks.map((tick) => (
              <span
                key={tick.position}
                className="absolute top-0 -translate-x-1/2 whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground first:translate-x-0 last:-translate-x-full @max-[26rem]/chart:even:hidden"
                style={{ left: `${tick.position}%` }}
              >
                {tick.label}
              </span>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
