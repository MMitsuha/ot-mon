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
import { formatSpeed } from "@/lib/format";
import type { SpeedDataPoint } from "@/lib/types";
import { AreaGradient, GapPattern, useChartId } from "./ChartDefs";
import EmptyChart from "./EmptyChart";

const DOWNLOAD_COLOR = "var(--color-download)";
const UPLOAD_COLOR = "var(--color-upload)";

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
  const chartId = useChartId();
  const timeSeries = useMemo(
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

  if (timeSeries.points.length === 0) return <EmptyChart large />;

  const downFillId = `speed-down-${chartId}`;
  const upFillId = `speed-up-${chartId}`;
  const gapPatternId = `speed-gap-${chartId}`;

  return (
    <ResponsiveContainer width="100%" height={fullscreen ? "100%" : 320}>
      <AreaChart data={timeSeries.points} margin={CHART_MARGIN_WITH_RIGHT_GUTTER}>
        <defs>
          <AreaGradient id={downFillId} color={DOWNLOAD_COLOR} opacity={0.3} />
          <AreaGradient id={upFillId} color={UPLOAD_COLOR} opacity={0.3} />
          <GapPattern id={gapPatternId} />
        </defs>
        <CartesianGrid {...CHART_GRID_PROPS} />
        <XAxis {...timeAxisProps(timeSeries, hours)} {...chartAxisProps(12)} />
        <YAxis
          tickFormatter={formatSpeed}
          {...chartAxisProps(12)}
          width={CHART_Y_AXIS_WIDTH}
        />
        <Tooltip
          {...TOOLTIP_PROPS}
          formatter={(value, name) => [
            formatSpeed(Number(value)),
            name === "totalDownSpeed" ? "Download" : "Upload",
          ]}
        />
        {timeSeries.gaps.map((gap) => (
          <ReferenceArea
            key={`gap-${gap.x1}-${gap.x2}`}
            x1={gap.x1}
            x2={gap.x2}
            fill={`url(#${gapPatternId})`}
            {...GAP_AREA_PROPS}
          />
        ))}
        {avgDown > 0 && (
          <ReferenceLine
            y={avgDown}
            stroke={DOWNLOAD_COLOR}
            {...AVERAGE_LINE_PROPS}
            label={{
              value: `Avg ↓ ${formatSpeed(avgDown)}`,
              fill: DOWNLOAD_COLOR,
              fontSize: 11,
              position: "insideTopRight",
            }}
          />
        )}
        {avgUp > 0 && (
          <ReferenceLine
            y={avgUp}
            stroke={UPLOAD_COLOR}
            {...AVERAGE_LINE_PROPS}
            label={{
              value: `Avg ↑ ${formatSpeed(avgUp)}`,
              fill: UPLOAD_COLOR,
              fontSize: 11,
              position: "insideBottomRight",
            }}
          />
        )}
        <Area
          type="monotone"
          dataKey="totalDownSpeed"
          stroke={DOWNLOAD_COLOR}
          fill={`url(#${downFillId})`}
          strokeWidth={2}
          dot={false}
          name="totalDownSpeed"
        />
        <Area
          type="monotone"
          dataKey="totalUpSpeed"
          stroke={UPLOAD_COLOR}
          fill={`url(#${upFillId})`}
          strokeWidth={2}
          dot={false}
          name="totalUpSpeed"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
