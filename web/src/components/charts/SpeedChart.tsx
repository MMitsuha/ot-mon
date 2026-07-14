"use client";

import { useMemo } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  buildTimeSeries,
  CHART_MARGIN_WITH_RIGHT_GUTTER,
  CHART_Y_AXIS_WIDTH,
  formatTickTime,
  formatTooltipTime,
  GAP_PATTERN_PROPS,
  TOOLTIP_STYLE,
} from "@/lib/chart";
import { formatSpeed } from "@/lib/format";
import type { SpeedDataPoint } from "@/lib/types";
import EmptyChart from "./EmptyChart";

interface SpeedChartProps {
  data: SpeedDataPoint[];
  avgDown: number;
  avgUp: number;
  hours: number;
  fullscreen?: boolean;
}

interface ChartPoint {
  ts: number;
  totalDownSpeed: number | null;
  totalUpSpeed: number | null;
}

export default function SpeedChart({
  data,
  avgDown,
  avgUp,
  hours,
  fullscreen,
}: SpeedChartProps) {
  const {
    points: chartData,
    gaps,
    domainMin,
    domainMax,
    ticks,
  } = useMemo(
    () =>
      buildTimeSeries<SpeedDataPoint, ChartPoint>(
        data,
        hours,
        (point) => ({
          ts: new Date(point.timestamp).getTime(),
          totalDownSpeed: point.totalDownSpeed,
          totalUpSpeed: point.totalUpSpeed,
        }),
        (ts) => ({
          ts,
          totalDownSpeed: null,
          totalUpSpeed: null,
        }),
      ),
    [data, hours],
  );

  if (chartData.length === 0) return <EmptyChart large />;

  return (
    <ResponsiveContainer width="100%" height={fullscreen ? "100%" : 320}>
      <AreaChart data={chartData} margin={CHART_MARGIN_WITH_RIGHT_GUTTER}>
        <defs>
          <linearGradient id="downGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0ea5e9" stopOpacity={0.3} />
            <stop offset="100%" stopColor="#0ea5e9" stopOpacity={0} />
          </linearGradient>
          <linearGradient id="upGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#8b5cf6" stopOpacity={0.3} />
            <stop offset="100%" stopColor="#8b5cf6" stopOpacity={0} />
          </linearGradient>
          <pattern id="gapPattern" {...GAP_PATTERN_PROPS}>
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
          tick={{ fill: "#888", fontSize: 12 }}
        />
        <YAxis
          tickFormatter={formatSpeed}
          stroke="#555"
          tick={{ fill: "#888", fontSize: 12 }}
          width={CHART_Y_AXIS_WIDTH}
        />
        <Tooltip
          contentStyle={TOOLTIP_STYLE}
          labelFormatter={(label) => formatTooltipTime(Number(label))}
          formatter={(value, name) => [
            formatSpeed(Number(value)),
            name === "totalDownSpeed" ? "Download" : "Upload",
          ]}
        />
        {gaps.map((gap) => (
          <ReferenceArea
            key={`gap-${gap.x1}-${gap.x2}`}
            x1={gap.x1}
            x2={gap.x2}
            fill="url(#gapPattern)"
            fillOpacity={1}
            stroke="#2a2a2a"
            strokeDasharray="4 2"
          />
        ))}
        {avgDown > 0 && (
          <ReferenceLine
            y={avgDown}
            stroke="#0ea5e9"
            strokeDasharray="6 4"
            strokeOpacity={0.5}
            label={{
              value: `Avg ↓ ${formatSpeed(avgDown)}`,
              fill: "#0ea5e9",
              fontSize: 11,
              position: "insideTopRight",
            }}
          />
        )}
        {avgUp > 0 && (
          <ReferenceLine
            y={avgUp}
            stroke="#8b5cf6"
            strokeDasharray="6 4"
            strokeOpacity={0.5}
            label={{
              value: `Avg ↑ ${formatSpeed(avgUp)}`,
              fill: "#8b5cf6",
              fontSize: 11,
              position: "insideBottomRight",
            }}
          />
        )}
        <Area
          type="monotone"
          dataKey="totalDownSpeed"
          stroke="#0ea5e9"
          fill="url(#downGrad)"
          strokeWidth={2}
          dot={false}
          name="totalDownSpeed"
        />
        <Area
          type="monotone"
          dataKey="totalUpSpeed"
          stroke="#8b5cf6"
          fill="url(#upGrad)"
          strokeWidth={2}
          dot={false}
          name="totalUpSpeed"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
