import {
  DISK_CHARTS,
  type DiskChart,
  type DiskSeriesKey,
} from "@/lib/disk-charts";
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
  /** One chart per unit that has a shown series, in `DISK_CHARTS` order. */
  charts: readonly DiskChart[];
}

interface DisksSectionProps {
  /** Undefined until the first response arrives. */
  disks: readonly DiskView[] | undefined;
  /** The series every disk's charts plot. */
  shown: ReadonlySet<DiskSeriesKey>;
  onToggle: (key: DiskSeriesKey) => void;
  /** The series is one average across every device's disks. */
  allDevices: boolean;
  dimmed: boolean;
}

export default function DisksSection({
  disks,
  shown,
  onToggle,
  allDevices,
  dimmed,
}: DisksSectionProps) {
  return (
    <section className={styles.section} aria-labelledby="disks-title">
      <div className={`${section.head} ${styles.head}`}>
        <h2 id="disks-title" className={section.title}>
          Disks
        </h2>
        {disks ? (
          <span className={section.note}>
            {allDevices
              ? "Fleet average"
              : `${disks.length} ${disks.length === 1 ? "disk" : "disks"}`}
          </span>
        ) : null}
        <div className={`${styles.series} ${section.end}`}>
          {DISK_CHARTS.map((chart) => (
            <div key={chart.key} className={styles.seriesGroup}>
              <span id={`disk-series-${chart.key}`} className={styles.label}>
                {chart.title}
              </span>
              <div
                className="seg"
                role="group"
                aria-labelledby={`disk-series-${chart.key}`}
              >
                {chart.series.map((series) => (
                  <label key={series.key} className="seg-opt">
                    <input
                      type="checkbox"
                      checked={shown.has(series.key)}
                      onChange={() => onToggle(series.key)}
                    />
                    <span
                      className={section.key}
                      data-kind={series.tone}
                      aria-hidden="true"
                    />
                    {series.label}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {disks?.length === 0 ? (
        <p className={section.empty}>
          {allDevices
            ? "No disks reported by any device in the selected range."
            : "No disks reported by this device in the selected range."}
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
              <span className={styles.serial}>{disk.sn}</span>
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
          <div className={styles.charts}>
            {disk.charts.map((chart) => (
              <div key={chart.key} className={styles.chart}>
                <div className={styles.chartHead}>
                  <span className={styles.label}>{chart.title}</span>
                  <Legend
                    items={chart.model.series.map((series) => ({
                      label: series.label,
                      kind: series.tone,
                    }))}
                  />
                </div>
                <TimeChart
                  model={chart.model}
                  title={
                    allDevices
                      ? `All devices ${chart.title.toLowerCase()}`
                      : `Disk ${disk.sn} ${chart.title.toLowerCase()}`
                  }
                  height={disk.charts.length > 1 ? "150px" : "200px"}
                  dimmed={dimmed}
                />
              </div>
            ))}
            {disk.charts.length === 0 ? (
              <p className={section.empty}>Pick a series above to chart it.</p>
            ) : null}
          </div>
        </article>
      ))}
    </section>
  );
}
