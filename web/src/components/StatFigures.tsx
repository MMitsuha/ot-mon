"use client";

import type { ReactNode } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { splitMetric } from "@/lib/format";

export interface StatFigure {
  id?: string;
  label: string;
  value?: string;
  unit?: string;
  sub?: string;
  note?: string;
  warning?: boolean;
}

function Reading({ figure }: { figure: StatFigure }) {
  const metric =
    figure.value === undefined ? undefined : splitMetric(figure.value);
  const unit = metric ? (figure.unit ?? metric.unit) : "";
  const online = figure.id === "lines";
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1.5",
        online &&
          "col-span-2 sm:col-span-1 max-sm:grid max-sm:grid-cols-[auto_1fr] max-sm:items-center max-sm:gap-x-4",
      )}
    >
      <dt className="text-xs font-medium text-muted-foreground">
        {figure.label}
      </dt>
      <dd className="flex flex-wrap items-baseline gap-x-1 font-mono tabular-nums">
        <span className="text-xl leading-none font-semibold tracking-tight sm:text-2xl xl:text-3xl">
          {metric?.value ?? "–"}
        </span>
        {unit && (
          <span className="text-xs text-muted-foreground sm:text-sm">
            {unit}
          </span>
        )}
      </dd>
      <dd
        className={cn(
          "flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums",
          online &&
            "max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1 max-sm:justify-end",
        )}
      >
        {figure.sub && <span>{figure.sub}</span>}
        {figure.note && (
          <span
            className={
              figure.warning ? "font-medium text-destructive-text" : undefined
            }
          >
            {figure.note}
          </span>
        )}
      </dd>
    </div>
  );
}

export default function StatFigures({
  figures,
  dimmed,
  children,
  cpuDevices,
}: {
  figures: readonly StatFigure[];
  dimmed: boolean;
  children?: ReactNode;
  cpuDevices?: number;
}) {
  const { messages } = useLocale();
  const network = figures.filter((f) => f.id !== "cpu" && f.id !== "memory");
  const hardware = figures.filter((f) => f.id === "cpu" || f.id === "memory");
  return (
    <section aria-label={messages.overview.sectionAriaLabel} aria-busy={dimmed}>
      <Card className="gap-0 overflow-hidden py-0">
        {children}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-5 px-4 py-5 sm:grid-cols-3 sm:px-6 sm:py-6 sm:gap-x-6">
          {network.map((f) => (
            <Reading key={f.id ?? f.label} figure={f} />
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t bg-muted/30 px-4 py-3 text-xs sm:px-6">
          {hardware.map((f) => (
            <div key={f.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted-foreground">{f.label}</span>
              <span className="font-mono font-medium tabular-nums">
                {f.value ?? "–"}
              </span>
              {f.id === "cpu" && cpuDevices != null && (
                <span className="text-muted-foreground">
                  {messages.overview.devices(cpuDevices)}
                </span>
              )}
              {f.id === "memory" && (
                <span className="text-muted-foreground">{f.note}</span>
              )}
            </div>
          ))}
          <details className="ml-auto open:ml-0 open:basis-full">
            <summary className="cursor-pointer max-md:py-2 rounded-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              {messages.header.definitions}
            </summary>
            <div className="mt-2 max-w-prose space-y-1.5 text-sm">
              <p>{messages.header.formulaReporting}</p>
              <p>{messages.header.formulaOnline}</p>
              <p>{messages.header.formulaCoverage}</p>
            </div>
          </details>
        </div>
      </Card>
    </section>
  );
}
