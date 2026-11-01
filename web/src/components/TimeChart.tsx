"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useState,
} from "react";
import { type ChartModel, locate, VIEW_HEIGHT, VIEW_WIDTH } from "@/lib/chart";
import { formatClock, formatDateTime, formatMonthDay } from "@/lib/format";
import styles from "./TimeChart.module.css";

/** About the tooltip's width; it flips sides to stay inside the plot. */
const TOOLTIP_WIDTH = 190;
const TOOLTIP_OFFSET = 12;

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
  rows: { label: string; tone: string; value: string; y: number | null }[];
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

  if (focus.kind === "gap") {
    const gap = model.gaps[focus.index];
    const sameDay = formatMonthDay(gap.start) === formatMonthDay(gap.end);
    return {
      x: Math.min(Math.max(hover.by === "pointer" ? hover.x : 0, 0), 100),
      width: hover.width,
      time: `${formatDateTime(gap.start)} – ${sameDay ? formatClock(gap.end) : formatDateTime(gap.end)}`,
      rows: model.series.map((series) => ({
        label: series.label,
        tone: series.tone,
        value: "No sample",
        y: null,
      })),
    };
  }

  const sample = model.samples[focus.index];
  return {
    x: sample.x,
    width: hover.width,
    time: formatDateTime(sample.time),
    rows: model.series.map((series, index) => {
      const value = sample.values[index];
      return {
        label: series.label,
        tone: series.tone,
        value: value === null ? "No sample" : model.format(value),
        y: sample.y[index],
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
  const averages = model.series
    .filter((series) => series.average !== null)
    .map((series) => `${series.label} ${model.format(series.average!)}`);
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
      className={styles.chart}
      data-fill={height === undefined ? "" : undefined}
      data-dimmed={dimmed ? "" : undefined}
    >
      <div className={styles.body}>
        <div className={styles.yAxis} aria-hidden="true">
          {model.yTicks.map((tick) => (
            <span
              key={tick.position}
              className={styles.yLabel}
              style={{ top: `${tick.position}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>

        <div
          className={styles.plot}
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
              className={styles.gridline}
              style={{ top: `${tick.position}%` }}
            />
          ))}

          {model.gaps.map((gap) => (
            <div
              key={gap.start}
              className={styles.gap}
              title="No samples"
              style={{ left: `${gap.left}%`, width: `${gap.width}%` }}
            />
          ))}

          <svg
            /* Remounted when the series set changes, so the wipe replays. */
            key={model.series.map((series) => series.label).join("|")}
            className={styles.svg}
            viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {model.series.map((series) =>
              series.fill && series.area ? (
                <path
                  key={`area-${series.label}`}
                  className={`${styles.area} ${styles[series.tone]}`}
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
                    className={`${styles.line} ${styles[series.tone]}`}
                    d={series.line}
                  />
                ) : null,
              )}
          </svg>

          {model.averages.map((average, index) => (
            <div
              key={index}
              className={`${styles.average} ${styles[average.tone]}`}
              style={{ top: `${average.position}%` }}
            >
              <span
                className={styles.averageLabel}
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
                className={styles.crosshair}
                style={{ left: `${active.x}%` }}
              />
              {active.rows.map((row) =>
                row.y === null ? null : (
                  <div
                    key={row.label}
                    className={`${styles.dot} ${styles[row.tone]}`}
                    style={{ left: `${active.x}%`, top: `${row.y}%` }}
                  />
                ),
              )}
              <div
                className={styles.tooltip}
                style={tooltipPlacement(active.x, active.width)}
                aria-hidden="true"
              >
                <div className={styles.tooltipTime}>{active.time}</div>
                {active.rows.map((row) => (
                  <div key={row.label} className={styles.tooltipRow}>
                    <span
                      className={`${styles.tooltipKey} ${styles[row.tone]}`}
                    />
                    <span className={styles.tooltipLabel}>{row.label}</span>
                    <span className={styles.tooltipValue}>{row.value}</span>
                  </div>
                ))}
              </div>
            </>
          ) : null}

          {model.empty ? (
            <div className={styles.message} role="status">
              {showLoading ? (
                <span className={styles.messageTitle}>Loading samples…</span>
              ) : (
                <>
                  <span className={styles.messageTitle}>
                    No samples in this range
                  </span>
                  <span className={styles.messageText}>
                    The poller has not written data for this period yet.
                  </span>
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* Outside the role="img" plot, whose contents are not announced. */}
      <span className="visually-hidden" aria-live="polite">
        {active && hover?.by === "keyboard"
          ? `${active.time}: ${active.rows.map((row) => `${row.label} ${row.value}`).join(", ")}`
          : ""}
      </span>

      <div className={styles.xAxis} aria-hidden="true">
        {model.xTicks.map((tick) => (
          <span
            key={tick.position}
            className={styles.xLabel}
            style={{ left: `${tick.position}%` }}
          >
            {tick.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
