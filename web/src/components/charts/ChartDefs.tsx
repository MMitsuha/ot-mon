"use client";

import { useId } from "react";

const GAP_PATTERN_PROPS = {
  width: 6,
  height: 6,
  patternUnits: "userSpaceOnUse",
  patternTransform: "rotate(45)",
} as const;

/** A per-chart id that is safe to reference from `url(#...)`. */
export function useChartId(): string {
  return useId().replace(/[^\w-]/g, "");
}

/** Diagonal hatching that marks sampling gaps. Render inside `<defs>`. */
export function GapPattern({ id }: { id: string }) {
  return (
    <pattern id={id} {...GAP_PATTERN_PROPS}>
      <line
        x1="0"
        y1="0"
        x2="0"
        y2="6"
        stroke="var(--chart-gap)"
        strokeWidth="1.5"
      />
    </pattern>
  );
}

/** Top-to-bottom fade from `color` to transparent. Render inside `<defs>`. */
export function AreaGradient({
  id,
  color,
  opacity,
}: {
  id: string;
  color: string;
  opacity: number;
}) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={color} stopOpacity={opacity} />
      <stop offset="100%" stopColor={color} stopOpacity={0} />
    </linearGradient>
  );
}
