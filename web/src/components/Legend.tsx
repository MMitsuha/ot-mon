import type { SeriesTone } from "@/lib/chart";
import styles from "./Section.module.css";

export type LegendKind = SeriesTone | "average";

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
      className={className ? `${styles.legend} ${className}` : styles.legend}
    >
      {items.map((item) => (
        <span key={item.label} className={styles.legendItem}>
          <span
            className={styles.key}
            data-kind={item.tone}
            aria-hidden="true"
          />
          {item.label}
        </span>
      ))}
    </div>
  );
}
