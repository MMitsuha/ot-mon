import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { ChartModel } from "@/lib/chart";
import { cn } from "@/lib/utils";
import TimeChart from "./TimeChart";

interface UsageSectionsProps {
  cpuModel: ChartModel;
  memoryModel: ChartModel;
  /** "Now 23.1% · Avg 18.7%"; omitted before data loads. */
  cpuNote?: string;
  /** The newest memory reading; omitted before data loads. */
  memory?: { used: string; total: string; percent: number };
  loading: boolean;
  dimmed: boolean;
}

/** CPU and memory side by side in responsive cards. */
export default function UsageSections({
  cpuModel,
  memoryModel,
  cpuNote,
  memory,
  loading,
  dimmed,
}: UsageSectionsProps) {
  const memoryHigh = memory !== undefined && memory.percent > 90;
  const cards = [
    {
      id: "cpu-title",
      heading: "CPU Usage",
      chartTitle: "CPU usage",
      model: cpuModel,
      summary: cpuNote ? (
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {cpuNote}
        </span>
      ) : null,
    },
    {
      id: "memory-title",
      heading: "Memory Usage",
      chartTitle: "Memory usage",
      model: memoryModel,
      summary: memory ? (
        <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs tabular-nums text-muted-foreground">
          <span>
            {memory.used} / {memory.total}
          </span>
          <Progress
            className="h-1.5 w-24"
            value={memory.percent}
            indicatorClassName={
              memoryHigh ? "bg-warning" : "bg-series-accent"
            }
            aria-label="Memory in use"
          />
          <span
            className={cn(
              "font-medium",
              memoryHigh ? "text-warning" : "text-foreground",
            )}
          >
            {memory.percent.toFixed(1)}%
          </span>
        </div>
      ) : null,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {cards.map((card) => (
        <section key={card.id} className="min-w-0" aria-labelledby={card.id}>
          <Card className="h-full">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border/60 [.border-b]:pb-4">
              <CardTitle className="text-base">
                <h2 id={card.id}>{card.heading}</h2>
              </CardTitle>
              {card.summary}
            </CardHeader>
            <CardContent className="mt-auto">
              <TimeChart
                model={card.model}
                title={card.chartTitle}
                height="180px"
                loading={loading}
                dimmed={dimmed}
              />
            </CardContent>
          </Card>
        </section>
      ))}
    </div>
  );
}
