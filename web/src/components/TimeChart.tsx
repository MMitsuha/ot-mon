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
import {
  type ChartAverage,
  type ChartMarker,
  type ChartModel,
  cursorAtTime,
  cursorStops,
  cursorTime,
  type SeriesTone,
  VIEW_HEIGHT,
  VIEW_WIDTH,
} from "@/lib/chart";
import { formatClock, formatDateTime, formatMonthDay } from "@/lib/format";
import type { Messages } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useChartCursor } from "./ChartCursor";
import { SERIES_SWATCH_CLASS } from "./Legend";

/** About the tooltip's width; it flips sides to stay inside the plot. */
const TOOLTIP_WIDTH = 208;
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
  /** The model still shows the previous selection while this one loads. */
  dimmed?: boolean;
  showAverages?: boolean;
  markers?: readonly ChartMarker[];
  details?: (time: number) => readonly { label: string; value: string }[];
}

interface Hover {
  by: "pointer" | "keyboard";
  width: number;
}

function readout(
  model: ChartModel,
  { time, sample }: NonNullable<ReturnType<typeof cursorAtTime>>,
  details: TimeChartProps["details"],
  noSampleLabel: string,
) {
  let heading = formatDateTime(time);
  // Speed details, including relogins during an outage, refer to one bucket.
  const gap =
    !sample &&
    !details &&
    model.gaps.find(({ start, end }) => time >= start && time <= end);
  if (gap) {
    const { start, end } = gap;
    const sameDay = formatMonthDay(start) === formatMonthDay(end);
    heading = `${formatDateTime(start)} – ${sameDay ? formatClock(end) : formatDateTime(end)}`;
  }

  const rows: { label: string; tone?: SeriesTone; value: string }[] =
    model.series.map(({ label, tone }, index) => {
      const value = sample?.values[index];
      return {
        label,
        tone,
        value: value == null ? noSampleLabel : model.format(value),
      };
    });
  if (details) rows.push(...details(time));
  return { heading, rows };
}

function tooltipPlacement(x: number, width: number): CSSProperties {
  const pointer = (x / 100) * width;
  if (pointer + TOOLTIP_OFFSET + TOOLTIP_WIDTH <= width) {
    return { left: `${x}%`, marginLeft: TOOLTIP_OFFSET };
  }
  if (pointer - TOOLTIP_OFFSET - TOOLTIP_WIDTH >= 0) {
    return { right: `${100 - x}%`, marginRight: TOOLTIP_OFFSET };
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
  if (model.empty) return messages.chart.emptyAriaLabel(title);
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

/** Only this layer consumes cursor updates. The SVG and axes stay static. */
function InteractivePlot({
  model,
  height,
  dimmed,
  markers,
  details,
  label,
  noSampleLabel,
  children,
}: Pick<
  TimeChartProps,
  "model" | "height" | "dimmed" | "markers" | "details"
> & {
  label: string;
  noSampleLabel: string;
  children: ReactNode;
}) {
  const { time, setTime, local } = useChartCursor();
  const [hover, setHover] = useState<Hover>({ by: "pointer", width: 0 });
  const stops = useMemo(() => cursorStops(model, markers), [model, markers]);
  const active = !dimmed && time !== null ? cursorAtTime(model, time) : null;
  const reading = active
    ? readout(model, active, local ? details : undefined, noSampleLabel)
    : null;

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (model.empty || dimmed) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width === 0) return;
    // A marker can be wider than its bucket on longer ranges.
    const marker =
      event.target instanceof HTMLElement && event.target.dataset.chartTime;
    const next = marker
      ? Number(marker)
      : cursorTime(model, ((event.clientX - left) / width) * 100);
    if (hover.by !== "pointer" || hover.width !== width) {
      setHover({ by: "pointer", width });
    }
    if (!local || next !== time) setTime(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (dimmed || stops.length === 0) return;
    const last = stops.length - 1;
    const current =
      local && hover.by === "keyboard" && time !== null
        ? stops.indexOf(time)
        : -1;
    let index: number;
    switch (event.key) {
      case "Escape":
        setTime(null);
        return;
      case "Home":
        index = 0;
        break;
      case "End":
        index = last;
        break;
      // The first arrow press starts from the newest sample or marker.
      case "ArrowLeft":
        index = current < 0 ? last : Math.max(0, current - 1);
        break;
      case "ArrowRight":
        index = current < 0 ? last : Math.min(last, current + 1);
        break;
      default:
        return;
    }
    event.preventDefault();
    setHover({ by: "keyboard", width: event.currentTarget.clientWidth });
    setTime(stops[index]);
  };

  return (
    <>
      <div
        className={cn(
          "relative touch-pan-y border-b border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-card",
          model.empty && "border-t border-border/70",
          model.empty || dimmed ? "cursor-default" : "cursor-crosshair",
        )}
        style={{ height }}
        role="img"
        aria-label={label}
        tabIndex={model.empty || dimmed ? undefined : 0}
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
        {reading && active && !local && (
          <div
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute top-1 flex max-w-full flex-wrap gap-x-3 rounded-sm bg-card/95 px-1.5 py-1 font-mono text-[11px] tabular-nums",
              active.x > 50 ? "left-1" : "right-1",
            )}
          >
            {reading.rows.map((row) => (
              <span
                key={row.label}
                className={row.tone && TONE_STYLE[row.tone].label}
              >
                {row.label} {row.value}
              </span>
            ))}
          </div>
        )}
        {reading && active && local ? (
          <div
            className="pointer-events-none absolute top-2 z-10 w-52 max-w-full rounded-md border border-border bg-popover px-2.5 py-2 font-mono text-xs tabular-nums text-popover-foreground shadow-md animate-in fade-in-0 duration-150"
            style={tooltipPlacement(active.x, hover.width)}
            aria-hidden="true"
          >
            <div className="mb-1.5 text-[10.5px] uppercase tracking-wider text-muted-foreground">
              {reading.heading}
            </div>
            <div className="flex flex-col gap-1">
              {reading.rows.map((row) => (
                <div key={row.label} className="flex items-baseline gap-1.5">
                  {row.tone ? (
                    <span
                      className={cn(
                        "inline-block w-3.5 shrink-0 self-center",
                        SERIES_SWATCH_CLASS[row.tone],
                      )}
                    />
                  ) : null}
                  <span className="flex-1 font-sans text-muted-foreground">
                    {row.label}
                  </span>
                  <span className="text-right font-medium">{row.value}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      {/* Outside the role="img" plot, whose contents are not announced. */}
      <span className="sr-only" aria-live="polite">
        {reading && local && hover.by === "keyboard"
          ? `${reading.heading}: ${reading.rows.map((row) => `${row.label} ${row.value}`).join(", ")}`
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
  dimmed = false,
  showAverages = true,
  markers,
  details,
}: TimeChartProps) {
  const { messages } = useLocale();
  const fill = height === undefined;
  const averages = showAverages ? model.averages : [];

  return (
    <figure
      className={cn(
        "dimmable m-0 flex w-full min-w-0 flex-col gap-2",
        fill && "h-full",
      )}
      data-dimmed={dimmed ? "" : undefined}
    >
      <div
        className={cn(
          "grid min-h-0 flex-1 grid-cols-[72px_minmax(0,1fr)]",
          fill && "grid-rows-[minmax(0,1fr)]",
        )}
      >
        <div className="relative" aria-hidden="true">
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
          label={describe(title, model, Boolean(markers?.length), messages)}
          noSampleLabel={messages.common.noSample}
          height={height}
          dimmed={dimmed}
          markers={markers}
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
                  "absolute whitespace-nowrap rounded-xs bg-card px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums",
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
                data-chart-time={marker.time}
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

          {model.empty ? (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center animate-in fade-in-0 duration-200"
              role="status"
            >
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
                    {messages.chart.noSamplesDescription}
                  </span>
                </>
              )}
            </div>
          ) : null}
        </InteractivePlot>
      </div>

      <div className="relative ml-[72px] h-4" aria-hidden="true">
        {model.xTicks.map((tick) => (
          <span
            key={tick.position}
            className="absolute top-0 -translate-x-1/2 whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground first:translate-x-0 last:-translate-x-full max-[400px]:even:hidden"
            style={{ left: `${tick.position}%` }}
          >
            {tick.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
