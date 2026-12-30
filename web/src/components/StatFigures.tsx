"use client";

import { useLocale } from "@/components/LocaleProvider";
import { Card } from "@/components/ui/card";
import { splitMetric } from "@/lib/format";

export interface StatFigure {
  id?: string;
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
  const { messages } = useLocale();
  return (
    <section
      className="dimmable grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-5"
      aria-label={messages.overview.sectionAriaLabel}
      data-dimmed={dimmed ? "" : undefined}
    >
      {figures.map((figure) => {
        const metric =
          figure.value === undefined ? undefined : splitMetric(figure.value);
        const unit = metric ? (figure.unit ?? metric.unit) : "";

        return (
          <Card
            key={figure.id ?? figure.label}
            className="min-w-0 gap-1.5 px-3 py-4 last:col-span-2 sm:px-4 lg:last:col-span-1"
          >
            <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {figure.label}
            </span>
            {/* Keyed by value, so a refresh lets the new reading rise in. */}
            <div
              key={figure.value ?? ""}
              className="flex items-baseline gap-1 whitespace-nowrap animate-in fade-in slide-in-from-bottom-1 duration-200 fill-mode-backwards"
            >
              <span className="font-mono text-xl font-semibold leading-none tracking-tight tabular-nums text-foreground sm:text-2xl xl:text-3xl">
                {metric?.value ?? "–"}
              </span>
              {unit ? (
                <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums sm:text-sm">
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
