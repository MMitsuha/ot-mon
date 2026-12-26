import type { SeriesTone } from "@/lib/chart";
import { cn } from "@/lib/utils";

export type LegendKind = SeriesTone | "average";

export const SERIES_SWATCH_CLASS: Record<SeriesTone, string> = {
  accent: "border-t-2 border-series-accent",
  ink: "border-t-[1.5px] border-series-ink",
  blue: "border-t-[1.5px] border-series-blue",
};

const SWATCH_CLASS: Record<LegendKind, string> = {
  ...SERIES_SWATCH_CLASS,
  average: "border-t border-dashed border-muted-foreground",
};

/** Line keys naming a chart's series, matching how each one is drawn. */
export default function Legend({
  items,
  className,
}: {
  items: readonly { label: string; tone: LegendKind }[];
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground",
        className,
      )}
    >
      {items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-2">
          <span
            className={cn("inline-block w-4 shrink-0", SWATCH_CLASS[item.tone])}
            aria-hidden="true"
          />
          <span>{item.label}</span>
        </span>
      ))}
    </div>
  );
}
