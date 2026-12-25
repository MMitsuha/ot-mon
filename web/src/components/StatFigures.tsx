import { Card } from "@/components/ui/card";
import { splitMetric } from "@/lib/format";

export interface StatFigure {
  label: string;
  /** A formatted metric such as "12.3 MB/s"; undefined before data loads. */
  value?: string;
  /** Overrides the unit split from `value`, e.g. "/ 8". */
  unit?: string;
  sub?: string;
  note?: string;
}

export default function StatFigures({
  figures,
  dimmed,
}: {
  figures: readonly StatFigure[];
  dimmed: boolean;
}) {
  return (
    <section
      className="grid grid-cols-2 gap-3 transition-opacity duration-150 ease-out sm:gap-4 md:grid-cols-3 lg:grid-cols-5 data-[dimmed]:opacity-50 data-[dimmed]:duration-300 data-[dimmed]:ease-in data-[dimmed]:delay-[var(--wait-delay)]"
      aria-label="Current figures"
      data-dimmed={dimmed ? "" : undefined}
    >
      {figures.map((figure) => {
        const metric =
          figure.value === undefined ? undefined : splitMetric(figure.value);
        const unit = metric ? (figure.unit ?? metric.unit) : "";

        return (
          <Card key={figure.label} className="min-w-0 gap-1.5 px-4 py-4">
            <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {figure.label}
            </span>
            {/* Keyed by value, so a refresh lets the new reading rise in. */}
            <div
              key={figure.value ?? ""}
              className="flex items-baseline gap-1 whitespace-nowrap animate-in fade-in slide-in-from-bottom-1 duration-200 fill-mode-backwards"
            >
              <span className="font-mono text-2xl font-semibold leading-none tracking-tight tabular-nums text-foreground sm:text-3xl">
                {metric?.value ?? "–"}
              </span>
              {unit ? (
                <span className="font-mono text-sm font-normal text-muted-foreground tabular-nums">
                  {unit}
                </span>
              ) : null}
            </div>
            {figure.sub || figure.note ? (
              <div className="mt-0.5 flex flex-col gap-0.5 text-xs text-muted-foreground tabular-nums">
                {figure.sub ? (
                  <span className="leading-snug">{figure.sub}</span>
                ) : null}
                {figure.note ? (
                  <span className="leading-snug text-muted-foreground/80">
                    {figure.note}
                  </span>
                ) : null}
              </div>
            ) : null}
          </Card>
        );
      })}
    </section>
  );
}
