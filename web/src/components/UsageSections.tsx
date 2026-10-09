import type { ChartModel } from "@/lib/chart";
import Meter from "./Meter";
import TimeChart from "./TimeChart";
import section from "./Section.module.css";
import styles from "./UsageSections.module.css";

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

/** CPU and memory side by side, their headings aligned on a shared grid. */
export default function UsageSections({
  cpuModel,
  memoryModel,
  cpuNote,
  memory,
  loading,
  dimmed,
}: UsageSectionsProps) {
  return (
    <div className={styles.pair}>
      <section className={styles.section} aria-labelledby="cpu-title">
        <div className={`${section.head} ${styles.head}`}>
          <h2 id="cpu-title" className={section.title}>
            CPU Usage
          </h2>
          {cpuNote ? (
            <span className={`${section.note} ${section.end}`}>{cpuNote}</span>
          ) : null}
        </div>
        <TimeChart
          model={cpuModel}
          title="CPU usage"
          height="180px"
          loading={loading}
          dimmed={dimmed}
        />
      </section>

      <section className={styles.section} aria-labelledby="memory-title">
        <div className={`${section.head} ${styles.head}`}>
          <h2 id="memory-title" className={section.title}>
            Memory Usage
          </h2>
          {memory ? (
            <div
              className={`${section.note} ${section.end} ${styles.capacity}`}
            >
              <span>
                {memory.used} / {memory.total}
              </span>
              <Meter
                className={styles.meter}
                percent={memory.percent}
                label="Memory in use"
              />
              <span>{memory.percent.toFixed(1)}%</span>
            </div>
          ) : null}
        </div>
        <TimeChart
          model={memoryModel}
          title="Memory usage"
          height="180px"
          loading={loading}
          dimmed={dimmed}
        />
      </section>
    </div>
  );
}
