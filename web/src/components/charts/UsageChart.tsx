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
import EmptyChart from "./EmptyChart";

interface UsageChartProps {
  data: { timestamp: string; value: number }[];
  color: string;
  label: string;
  avg: number;
  hours: number;
  unit?: string;
  domain?: [number, number];
  formatter?: (v: number) => string;
}

export default function UsageChart({
  data,
  color,
  label,
  avg,
  hours,
  unit = "%",
  domain = [0, 100],
  formatter,
}: UsageChartProps) {
  const {
    points: chartData,
    gaps,
    domainMin,
    domainMax,
    ticks,
  } = useMemo(
    () =>
      buildTimeSeries<
        { timestamp: string; value: number },
        { ts: number; value: number | null }
      >(
        data,
        hours,
        (point) => ({
          ts: new Date(point.timestamp).getTime(),
          value: point.value,
        }),
        (ts) => ({ ts, value: null }),
      ),
    [data, hours],
  );

  const fmt = formatter ?? ((v: number) => `${v.toFixed(1)}${unit}`);

  if (chartData.length === 0) return <EmptyChart />;

  return (
    <ResponsiveContainer width="100%" height={192}>
      <AreaChart data={chartData} margin={CHART_MARGIN_WITH_RIGHT_GUTTER}>
        <defs>
          <linearGradient id={`grad-${label}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.25} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
          <pattern id={`gapPat-${label}`} {...GAP_PATTERN_PROPS}>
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
          domain={domain}
          tickFormatter={fmt}
          stroke="#555"
          tick={{ fill: "#888", fontSize: 11 }}
          width={CHART_Y_AXIS_WIDTH}
        />
        <Tooltip
          contentStyle={TOOLTIP_STYLE}
          labelFormatter={(l) => formatTooltipTime(Number(l))}
          formatter={(v) => [fmt(Number(v)), label]}
        />
        {gaps.map((gap) => (
          <ReferenceArea
            key={`gap-${gap.x1}-${gap.x2}`}
            x1={gap.x1}
            x2={gap.x2}
            fill={`url(#gapPat-${label})`}
            fillOpacity={1}
            stroke="#2a2a2a"
            strokeDasharray="4 2"
          />
        ))}
        {avg > 0 && (
          <ReferenceLine
            y={avg}
            stroke={color}
            strokeDasharray="6 4"
            strokeOpacity={0.5}
            label={{
              value: `Avg ${fmt(avg)}`,
              fill: color,
              fontSize: 10,
              position: "insideTopRight",
            }}
          />
        )}
        <Area
          type="monotone"
          dataKey="value"
          stroke={color}
          fill={`url(#grad-${label})`}
          strokeWidth={1.5}
          dot={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
