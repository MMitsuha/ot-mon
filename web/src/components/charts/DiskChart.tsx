"use client";

import { useCallback, useId, useMemo, useState } from "react";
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
  buildTimeSeries,
  formatTickTime,
  formatTooltipTime,
  GAP_PATTERN_PROPS,
  TOOLTIP_STYLE,
} from "@/lib/chart";
import { formatKbps, formatMs, formatPercent } from "@/lib/format";
import { averageBy, usagePercent } from "@/lib/metrics";
import type { DiskDataPoint } from "@/lib/types";
import EmptyChart from "./EmptyChart";

interface DiskChartProps {
  data: DiskDataPoint[];
  hours: number;
  yAxisWidth?: {
    left?: number;
    right?: number;
  };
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
    color: "#0ea5e9",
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
    color: "#8b5cf6",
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
    color: "#f59e0b",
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
    color: "#ef4444",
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
    color: "#10b981",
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
    color: "#06b6d4",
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
    color: "#ec4899",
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

export default function DiskChart({ data, hours, yAxisWidth }: DiskChartProps) {
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(
    () => new Set(SERIES.filter((s) => !s.defaultOn).map((s) => s.key)),
  );
  const chartId = useId().replace(/:/g, "");
  const leftYAxisWidth = yAxisWidth?.left ?? 90;
  const rightYAxisWidth = yAxisWidth?.right ?? 52;

  const toggleSeries = useCallback((key: string) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const {
    points: chartData,
    gaps,
    domainMin,
    domainMax,
    ticks,
  } = useMemo(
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

  if (chartData.length === 0) return <EmptyChart />;

  return (
    <ResponsiveContainer width="100%" height={220}>
      <ComposedChart data={chartData}>
        <defs>
          {SERIES.filter((series) => series.type === "area").map((series) => (
            <linearGradient
              key={series.key}
              id={`dg-${series.key}-${chartId}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={series.color} stopOpacity={0.25} />
              <stop offset="100%" stopColor={series.color} stopOpacity={0} />
            </linearGradient>
          ))}
          <pattern id={`dgap-${chartId}`} {...GAP_PATTERN_PROPS}>
            <line x1="0" y1="0" x2="0" y2="6" stroke="#333" strokeWidth="1.5" />
          </pattern>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="#222" vertical={false} />
        <XAxis
          dataKey="ts"
          type="number"
          scale="time"
          domain={[domainMin, domainMax]}
          ticks={ticks}
          tickFormatter={(timestamp) => formatTickTime(timestamp, hours)}
          stroke="#555"
          tick={{ fill: "#888", fontSize: 11 }}
        />
        <YAxis
          yAxisId="left"
          tickFormatter={formatKbps}
          stroke="#555"
          tick={{ fill: "#888", fontSize: 11 }}
          width={leftYAxisWidth}
        />
        <YAxis
          yAxisId="right"
          orientation="right"
          tickFormatter={formatMs}
          stroke="#555"
          tick={{ fill: "#888", fontSize: 11 }}
          width={rightYAxisWidth}
        />
        <YAxis yAxisId="right2" hide domain={[0, 100]} />
        <Tooltip
          contentStyle={TOOLTIP_STYLE}
          labelFormatter={(l) => formatTooltipTime(Number(l))}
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
                          color: isHidden ? "#555" : s.color,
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
        {gaps.map((gap) => (
          <ReferenceArea
            key={`gap-${gap.x1}-${gap.x2}`}
            x1={gap.x1}
            x2={gap.x2}
            yAxisId="right2"
            fill={`url(#dgap-${chartId})`}
            fillOpacity={1}
            stroke="#2a2a2a"
            strokeDasharray="4 2"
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
              strokeDasharray="6 4"
              strokeOpacity={0.5}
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
