"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useState,
} from "react";
import {
  type ChartModel,
  locate,
  type SeriesTone,
  VIEW_HEIGHT,
  VIEW_WIDTH,
} from "@/lib/chart";
import { formatClock, formatDateTime, formatMonthDay } from "@/lib/format";
import { cn } from "@/lib/utils";

/** About the tooltip's width; it flips sides to stay inside the plot. */
const TOOLTIP_WIDTH = 190;
const TOOLTIP_OFFSET = 12;

const TONE_AREA_CLASS: Record<SeriesTone, string> = {
  accent: "fill-series-accent",
  ink: "fill-series-ink",
  blue: "fill-series-blue",
};

const TONE_LINE_CLASS: Record<SeriesTone, string> = {
  accent: "stroke-series-accent",
  ink: "stroke-series-ink",
  blue: "stroke-series-blue",
};

const TONE_STROKE_WIDTH: Record<SeriesTone, number> = {
  accent: 1.75,
  ink: 1.25,
  blue: 1.5,
};

const TONE_BORDER_CLASS: Record<SeriesTone, string> = {
  accent: "border-series-accent",
  ink: "border-series-ink",
  blue: "border-series-blue",
};

const TONE_LABEL_CLASS: Record<SeriesTone, string> = {
  accent: "text-series-accent-label",
  ink: "text-series-ink-label",
  blue: "text-series-blue-label",
};

const TONE_TOOLTIP_KEY_CLASS: Record<SeriesTone, string> = {
  accent: "border-t-2 border-series-accent",
  ink: "border-t-[1.5px] border-series-ink",
  blue: "border-t-[1.5px] border-series-blue",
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
}

/** Where the reader is looking: under the pointer, or a sample picked by key. */
type Hover =
  | { by: "pointer"; x: number; width: number }
  | { by: "keyboard"; time: number; width: number };

interface Readout {
  x: number;
  /** Plot width in pixels, for placing the tooltip. */
  width: number;
  time: string;
  rows: { label: string; tone: SeriesTone; value: string; y: number | null }[];
}

function readout(model: ChartModel, hover: Hover | null): Readout | null {
  if (!hover || model.empty) return null;

  const focus =
    hover.by === "pointer"
      ? locate(model, hover.x)
      : {
          kind: "sample" as const,
          index: model.samples.findIndex(
            (sample) => sample.time === hover.time,
          ),
        };
  if (!focus || focus.index < 0) return null;

  const pointerX =
    hover.by === "pointer" ? Math.min(Math.max(hover.x, 0), 100) : 0;
  const sample = focus.kind === "sample" ? model.samples[focus.index] : null;
  let time: string;
  if (sample) {
    time = formatDateTime(sample.time);
  } else {
    const { start, end } = model.gaps[focus.index];
    const sameDay = formatMonthDay(start) === formatMonthDay(end);
    time = `${formatDateTime(start)} – ${sameDay ? formatClock(end) : formatDateTime(end)}`;
  }

  return {
    x: sample?.x ?? pointerX,
    width: hover.width,
    time,
    rows: model.series.map(({ label, tone }, index) => {
      const value = sample?.values[index];
      return {
        label,
        tone,
        value: value == null ? "No sample" : model.format(value),
        y: sample?.y[index] ?? null,
      };
    }),
  };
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

function describe(title: string, model: ChartModel): string {
  if (model.empty) return `${title}: no samples in this range`;
  const averages = model.series.flatMap(({ average, label }) =>
    average === null ? [] : [`${label} ${model.format(average)}`],
  );
  return `${title}: ${model.samples.length} samples${
    averages.length ? `, averaging ${averages.join(", ")}` : ""
  }. Use the arrow keys to read individual samples.`;
}

export default function TimeChart({
  model,
  title,
  height,
  loading = false,
  dimmed = false,
}: TimeChartProps) {
  const [hover, setHover] = useState<Hover | null>(null);
  const active = readout(model, hover);
  const showLoading = model.empty && loading;

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (model.empty) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    setHover({
      by: "pointer",
      x: ((event.clientX - rect.left) / rect.width) * 100,
      width: rect.width,
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { samples } = model;
    if (samples.length === 0) return;
    if (event.key === "Escape") {
      setHover(null);
      return;
    }

    const last = samples.length - 1;
    const current =
      hover?.by === "keyboard"
        ? samples.findIndex((sample) => sample.time === hover.time)
        : -1;
    const steps: Record<string, number> = {
      ArrowLeft: Math.max(0, current - 1),
      ArrowRight: Math.min(last, current + 1),
      Home: 0,
      End: last,
    };
    if (!(event.key in steps)) return;
    event.preventDefault();
    // The first arrow press starts from the newest sample.
    const index =
      current < 0 && event.key.startsWith("Arrow") ? last : steps[event.key];
    setHover({
      by: "keyboard",
      time: samples[index].time,
      width: event.currentTarget.clientWidth,
    });
  };

  return (
    <figure
      className="group m-0 flex w-full min-w-0 flex-col gap-2 transition-opacity duration-150 ease-out data-[fill]:h-full data-[dimmed]:opacity-50 data-[dimmed]:duration-300 data-[dimmed]:ease-in data-[dimmed]:delay-[var(--wait-delay)]"
      data-fill={height === undefined ? "" : undefined}
      data-dimmed={dimmed ? "" : undefined}
    >
      <div className="grid min-h-0 flex-1 grid-cols-[72px_minmax(0,1fr)] group-data-[fill]:grid-rows-[minmax(0,1fr)]">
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

        <div
          className="relative cursor-crosshair touch-pan-y border-b border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-card data-[empty]:cursor-default data-[empty]:border-t data-[empty]:border-border/70"
          style={height === undefined ? undefined : { height }}
          data-chart-plot=""
          data-empty={model.empty ? "" : undefined}
          role="img"
          aria-label={describe(title, model)}
          tabIndex={model.empty ? undefined : 0}
          onPointerMove={onPointerMove}
          onPointerDown={onPointerMove}
          onPointerLeave={() => {
            if (hover?.by === "pointer") setHover(null);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setHover(null)}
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
              className="chart-gap-pattern absolute inset-y-0 border-x border-dashed border-border"
              title="No samples"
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
                    TONE_AREA_CLASS[series.tone],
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
                      TONE_LINE_CLASS[series.tone],
                    )}
                    strokeWidth={TONE_STROKE_WIDTH[series.tone]}
                    vectorEffect="non-scaling-stroke"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d={series.line}
                  />
                ) : null,
              )}
          </svg>

          {model.averages.map((average, index) => (
            <div
              key={index}
              className={cn(
                "pointer-events-none absolute inset-x-0 border-t border-dashed opacity-90",
                TONE_BORDER_CLASS[average.tone],
              )}
              style={{ top: `${average.position}%` }}
            >
              <span
                className={cn(
                  "absolute whitespace-nowrap rounded-xs bg-card px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums",
                  TONE_LABEL_CLASS[average.tone],
                  average.side === "left" && "left-1.5",
                  average.side === "right" && "right-1.5",
                  average.side === "middle" && "left-1/2 -translate-x-1/2",
                  average.above ? "bottom-[3px]" : "top-[3px]",
                )}
                data-side={average.side}
                data-place={average.above ? "above" : "below"}
              >
                {average.label}
              </span>
            </div>
          ))}

          {active ? (
            <>
              <div
                className="pointer-events-none absolute inset-y-0 border-l border-foreground/45 animate-in fade-in-0 duration-100"
                style={{ left: `${active.x}%` }}
              />
              {active.rows.map((row) =>
                row.y === null ? null : (
                  <div
                    key={row.label}
                    className={cn(
                      "pointer-events-none absolute -ml-1 -mt-1 size-2 rounded-full border-2 bg-card animate-in fade-in-0 zoom-in-50 duration-150",
                      TONE_BORDER_CLASS[row.tone],
                    )}
                    style={{ left: `${active.x}%`, top: `${row.y}%` }}
                  />
                ),
              )}
              <div
                className="pointer-events-none absolute top-2 z-10 min-w-[176px] rounded-md border border-border bg-popover px-3 py-2 font-mono text-xs tabular-nums text-popover-foreground shadow-md animate-in fade-in-0 duration-150"
                style={tooltipPlacement(active.x, active.width)}
                aria-hidden="true"
              >
                <div className="mb-1.5 whitespace-nowrap text-[10.5px] uppercase tracking-wider text-muted-foreground">
                  {active.time}
                </div>
                <div className="flex flex-col gap-1">
                  {active.rows.map((row) => (
                    <div
                      key={row.label}
                      className="flex items-center gap-2 whitespace-nowrap"
                    >
                      <span
                        className={cn(
                          "inline-block w-3.5 shrink-0",
                          TONE_TOOLTIP_KEY_CLASS[row.tone],
                        )}
                      />
                      <span className="flex-1 font-sans text-muted-foreground">
                        {row.label}
                      </span>
                      <span className="pl-3 font-medium text-popover-foreground">
                        {row.value}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : null}

          {model.empty ? (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center animate-in fade-in-0 duration-200"
              role="status"
            >
              {showLoading ? (
                <span className="text-sm font-medium text-muted-foreground">
                  Loading samples…
                </span>
              ) : (
                <>
                  <span className="text-sm font-medium text-foreground">
                    No samples in this range
                  </span>
                  <span className="text-xs text-muted-foreground">
                    The poller has not written data for this period yet.
                  </span>
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Outside the role="img" plot, whose contents are not announced. */}
      <span className="sr-only" aria-live="polite">
        {active && hover?.by === "keyboard"
          ? `${active.time}: ${active.rows.map((row) => `${row.label} ${row.value}`).join(", ")}`
          : ""}
      </span>

      <div className="relative ml-[72px] h-4" aria-hidden="true">
        {model.xTicks.map((tick) => (
          <span
            key={tick.position}
            className="absolute top-0 -translate-x-1/2 whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground first:translate-x-0 last:-translate-x-full"
            style={{ left: `${tick.position}%` }}
          >
            {tick.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
