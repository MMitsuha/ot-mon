import type { ChartModel } from "@/lib/chart";
import Legend from "./Legend";
import Meter from "./Meter";
import TimeChart from "./TimeChart";
import section from "./Section.module.css";
import styles from "./DisksSection.module.css";

export interface DiskView {
  sn: string;
  /** "SSD", "HDD", or empty when the device does not say. */
  type: string;
  /** e.g. "2.7 TB of 4.0 TB" */
  capacity: string;
  percent: number;
  /** Range averages: read/write throughput, waits, service time, utilization. */
  metrics: readonly { label: string; value: string }[];
  model: ChartModel;
}

const LEGEND = [
  { label: "Read", kind: "accent" },
  { label: "Write", kind: "ink" },
] as const;

export default function DisksSection({
  disks,
  dimmed,
}: {
  /** Undefined until the first response arrives. */
  disks: readonly DiskView[] | undefined;
  dimmed: boolean;
}) {
  return (
    <section className={styles.section} aria-labelledby="disks-title">
      <div className={`${section.head} ${styles.head}`}>
        <h2 id="disks-title" className={section.title}>
          Disks
        </h2>
        {disks ? (
          <span className={section.note}>
            {disks.length} {disks.length === 1 ? "disk" : "disks"}
          </span>
        ) : null}
        <Legend items={LEGEND} className={section.end} />
      </div>

      {disks?.length === 0 ? (
        <p className={section.empty}>
          No disks reported by this device in the selected range.
        </p>
      ) : null}

      {disks?.map((disk) => (
        <article
          key={disk.sn}
          className={styles.disk}
          aria-label={`Disk ${disk.sn}`}
        >
          <div className={styles.summary}>
            <div className={styles.identity}>
              <span className={styles.serial} title={disk.sn}>
                {disk.sn}
              </span>
              {disk.type ? (
                <span className="tag tag-neutral">{disk.type}</span>
              ) : null}
            </div>
            <div className={styles.capacity}>
              <div className={styles.capacityText}>
                <span>{disk.capacity}</span>
                <span>{disk.percent.toFixed(1)}%</span>
              </div>
              <Meter
                percent={disk.percent}
                label={`Disk ${disk.sn} space in use`}
              />
            </div>
            <dl className={styles.metrics}>
              {disk.metrics.map((metric) => (
                <div key={metric.label} className={styles.metric}>
                  <dt>{metric.label}</dt>
                  <dd>{metric.value}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className={styles.chart}>
            <TimeChart
              model={disk.model}
              title={`Disk ${disk.sn} throughput`}
              height="200px"
              dimmed={dimmed}
            />
          </div>
        </article>
      ))}
    </section>
  );
}
