import { splitMetric } from "@/lib/format";
import styles from "./StatFigures.module.css";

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
      className={styles.figures}
      aria-label="Current figures"
      data-dimmed={dimmed ? "" : undefined}
    >
      {figures.map((figure) => {
        const metric =
          figure.value === undefined ? undefined : splitMetric(figure.value);
        return (
          <div key={figure.label} className={styles.figure}>
            <span className={styles.label}>{figure.label}</span>
            {/* Keyed by value, so a refresh lets the new reading rise in. */}
            <div key={figure.value ?? ""} className={styles.value}>
              <span className={styles.number}>{metric?.value ?? "–"}</span>
              {metric ? (
                <span className={styles.unit}>
                  {figure.unit ?? metric.unit}
                </span>
              ) : null}
            </div>
            {figure.sub ? (
              <span className={styles.sub}>{figure.sub}</span>
            ) : null}
            {figure.note ? (
              <span className={styles.note}>{figure.note}</span>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
