"use client";

import { useCallback, useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AVERAGE_LINE_PROPS,
  buildTimeSeries,
  CHART_GRID_PROPS,
  CHART_MARGIN,
  CHART_RIGHT_GUTTER_WIDTH,
  CHART_Y_AXIS_WIDTH,
  chartAxisProps,
  GAP_AREA_PROPS,
  timeAxisProps,
  TOOLTIP_PROPS,
} from "@/lib/chart";
import { formatKbps, formatMs, formatPercent } from "@/lib/format";
import { averageBy, usagePercent } from "@/lib/metrics";
import type { DiskDataPoint } from "@/lib/types";
import { AreaGradient, GapPattern, useChartId } from "./ChartDefs";
import EmptyChart from "./EmptyChart";

interface DiskChartProps {
  data: DiskDataPoint[];
  hours: number;
}

interface ChartPoint {
  ts: number;
  rkbs: number | null;
  wkbs: number | null;
  rAwait: number | null;
  wAwait: number | null;
  svctm: number | null;
  util: number | null;
  usedPct: number | null;
}

const SERIES = [
  {
    key: "rkbs",
    label: "Read",
    color: "var(--color-disk-read)",
    axis: "left",
    type: "area",
    defaultOn: true,
    averagePosition: "insideTopRight",
    formatter: formatKbps,
    dashed: false,
  },
  {
    key: "wkbs",
    label: "Write",
    color: "var(--color-disk-write)",
    axis: "left",
    type: "area",
    defaultOn: true,
    averagePosition: "insideBottomRight",
    formatter: formatKbps,
    dashed: false,
  },
  {
    key: "rAwait",
    label: "R Await",
    color: "var(--color-disk-rawait)",
    axis: "right",
    type: "line",
    defaultOn: false,
    averagePosition: "insideTopLeft",
    formatter: formatMs,
    dashed: true,
  },
  {
    key: "wAwait",
    label: "W Await",
    color: "var(--color-disk-wawait)",
    axis: "right",
    type: "line",
    defaultOn: false,
    averagePosition: "insideBottomLeft",
    formatter: formatMs,
    dashed: true,
  },
  {
    key: "svctm",
    label: "Svctm",
    color: "var(--color-disk-svctm)",
    axis: "right",
    type: "line",
    defaultOn: false,
    averagePosition: "insideLeft",
    formatter: formatMs,
    dashed: true,
  },
  {
    key: "util",
    label: "Util %",
    color: "var(--color-disk-util)",
    axis: "right2",
    type: "line",
    defaultOn: false,
    averagePosition: "insideTopLeft",
    formatter: formatPercent,
    dashed: false,
  },
  {
    key: "usedPct",
    label: "Space %",
    color: "var(--color-disk-space)",
    axis: "right2",
    type: "line",
    defaultOn: false,
    averagePosition: "insideBottomRight",
    formatter: formatPercent,
    dashed: false,
  },
] as const;

function tooltipFormatter(
  value: number,
  name: string,
): [string, string] | null {
  const series = SERIES.find((s) => s.key === name || s.label === name);
  if (!series) return null;
  return [series.formatter(value), series.label];
}

export default function DiskChart({ data, hours }: DiskChartProps) {
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(
    () => new Set(SERIES.filter((s) => !s.defaultOn).map((s) => s.key)),
  );
  const chartId = useChartId();

  const toggleSeries = useCallback((key: string) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const timeSeries = useMemo(
    () =>
      buildTimeSeries<DiskDataPoint, ChartPoint>(
        data,
        hours,
        (point) => ({
          ts: new Date(point.timestamp).getTime(),
          rkbs: point.rkbs,
          wkbs: point.wkbs,
          rAwait: point.rAwait,
          wAwait: point.wAwait,
          svctm: point.svctm,
          util: point.util,
          usedPct:
            point.total > 0 ? usagePercent(point.used, point.total) : null,
        }),
        (ts) => ({
          ts,
          rkbs: null,
          wkbs: null,
          rAwait: null,
          wAwait: null,
          svctm: null,
          util: null,
          usedPct: null,
        }),
      ),
    [data, hours],
  );

  const averages = useMemo(
    () => ({
      rkbs: averageBy(data, (point) => point.rkbs),
      wkbs: averageBy(data, (point) => point.wkbs),
      rAwait: averageBy(data, (point) => point.rAwait),
      wAwait: averageBy(data, (point) => point.wAwait),
      svctm: averageBy(data, (point) => point.svctm),
      util: averageBy(data, (point) => point.util),
      usedPct: averageBy(data, (point) =>
        point.total > 0 ? usagePercent(point.used, point.total) : Number.NaN,
      ),
    }),
    [data],
  );

  if (timeSeries.points.length === 0) return <EmptyChart />;

  const gapPatternId = `dgap-${chartId}`;

  return (
    <ResponsiveContainer width="100%" height={220}>
      <ComposedChart data={timeSeries.points} margin={CHART_MARGIN}>
        <defs>
          {SERIES.filter((series) => series.type === "area").map((series) => (
            <AreaGradient
              key={series.key}
              id={`dg-${series.key}-${chartId}`}
              color={series.color}
              opacity={0.25}
            />
          ))}
          <GapPattern id={gapPatternId} />
        </defs>
        <CartesianGrid {...CHART_GRID_PROPS} />
        <XAxis {...timeAxisProps(timeSeries, hours)} {...chartAxisProps(11)} />
        <YAxis
          yAxisId="left"
          tickFormatter={formatKbps}
          {...chartAxisProps(11)}
          width={CHART_Y_AXIS_WIDTH}
        />
        <YAxis
          yAxisId="right"
          orientation="right"
          tickFormatter={formatMs}
          {...chartAxisProps(11)}
          width={CHART_RIGHT_GUTTER_WIDTH}
        />
        <YAxis yAxisId="right2" hide domain={[0, 100]} />
        <Tooltip
          {...TOOLTIP_PROPS}
          formatter={(value, name) =>
            tooltipFormatter(Number(value), String(name))
          }
        />
        <Legend
          content={() => (
            <ul
              style={{
                display: "flex",
                justifyContent: "center",
                gap: 12,
                listStyle: "none",
                margin: 0,
                padding: "8px 0 0",
                fontSize: 11,
              }}
            >
              {SERIES.map((s) => {
                const isHidden = hiddenSeries.has(s.key);
                return (
                  <li
                    key={s.key}
                    style={{
                      display: "flex",
                      alignItems: "center",
                    }}
                  >
                    <button
                      type="button"
                      aria-pressed={!isHidden}
                      onClick={() => toggleSeries(s.key)}
                      className="border-0 bg-transparent p-0 text-inherit"
                      style={{
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          display: "inline-block",
                          width: 10,
                          height: 10,
                          borderRadius: s.type === "area" ? 2 : 0,
                          backgroundColor:
                            s.type === "area" ? s.color : "transparent",
                          borderBottom:
                            s.type === "line" ? `2px solid ${s.color}` : "none",
                          opacity: isHidden ? 0.3 : 1,
                        }}
                      />
                      <span
                        style={{
                          color: isHidden ? "var(--text-dim)" : s.color,
                          textDecoration: isHidden ? "line-through" : "none",
                        }}
                      >
                        {s.label}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        />
        {/* Gap areas */}
        {timeSeries.gaps.map((gap) => (
          <ReferenceArea
            key={`gap-${gap.x1}-${gap.x2}`}
            x1={gap.x1}
            x2={gap.x2}
            yAxisId="right2"
            fill={`url(#${gapPatternId})`}
            {...GAP_AREA_PROPS}
          />
        ))}
        {/* Average reference lines */}
        {SERIES.map((series) => {
          const average = averages[series.key];
          return !hiddenSeries.has(series.key) && average > 0 ? (
            <ReferenceLine
              key={`average-${series.key}`}
              yAxisId={series.axis}
              y={average}
              stroke={series.color}
              {...AVERAGE_LINE_PROPS}
              label={{
                value: `Avg ${series.formatter(average)}`,
                fill: series.color,
                fontSize: 10,
                position: series.averagePosition,
              }}
            />
          ) : null;
        })}
        {SERIES.map((series) =>
          series.type === "area" ? (
            <Area
              key={series.key}
              yAxisId={series.axis}
              type="monotone"
              dataKey={series.key}
              name={series.label}
              stroke={series.color}
              fill={`url(#dg-${series.key}-${chartId})`}
              strokeWidth={1.5}
              dot={false}
              hide={hiddenSeries.has(series.key)}
            />
          ) : (
            <Line
              key={series.key}
              yAxisId={series.axis}
              type="monotone"
              dataKey={series.key}
              name={series.label}
              stroke={series.color}
              strokeWidth={1.5}
              strokeDasharray={series.dashed ? "4 2" : undefined}
              dot={false}
              hide={hiddenSeries.has(series.key)}
            />
          ),
        )}
        <Line
          yAxisId="right2"
          dataKey={() => 0}
          stroke="none"
          dot={false}
          activeDot={false}
          legendType="none"
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
