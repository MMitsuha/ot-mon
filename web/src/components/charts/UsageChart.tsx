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
  AVERAGE_LINE_PROPS,
  buildTimeSeries,
  CHART_GRID_PROPS,
  CHART_MARGIN_WITH_RIGHT_GUTTER,
  CHART_Y_AXIS_WIDTH,
  chartAxisProps,
  GAP_AREA_PROPS,
  timeAxisProps,
  TOOLTIP_PROPS,
} from "@/lib/chart";
import { AreaGradient, GapPattern, useChartId } from "./ChartDefs";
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
  const chartId = useChartId();
  const timeSeries = useMemo(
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

  if (timeSeries.points.length === 0) return <EmptyChart />;

  const fillId = `usage-fill-${chartId}`;
  const gapPatternId = `usage-gap-${chartId}`;

  return (
    <ResponsiveContainer width="100%" height={192}>
      <AreaChart data={timeSeries.points} margin={CHART_MARGIN_WITH_RIGHT_GUTTER}>
        <defs>
          <AreaGradient id={fillId} color={color} opacity={0.25} />
          <GapPattern id={gapPatternId} />
        </defs>
        <CartesianGrid {...CHART_GRID_PROPS} />
        <XAxis {...timeAxisProps(timeSeries, hours)} {...chartAxisProps(11)} />
        <YAxis
          domain={domain}
          tickFormatter={fmt}
          {...chartAxisProps(11)}
          width={CHART_Y_AXIS_WIDTH}
        />
        <Tooltip {...TOOLTIP_PROPS} formatter={(v) => [fmt(Number(v)), label]} />
        {timeSeries.gaps.map((gap) => (
          <ReferenceArea
            key={`gap-${gap.x1}-${gap.x2}`}
            x1={gap.x1}
            x2={gap.x2}
            fill={`url(#${gapPatternId})`}
            {...GAP_AREA_PROPS}
          />
        ))}
        {avg > 0 && (
          <ReferenceLine
            y={avg}
            stroke={color}
            {...AVERAGE_LINE_PROPS}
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
          fill={`url(#${fillId})`}
          strokeWidth={1.5}
          dot={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
