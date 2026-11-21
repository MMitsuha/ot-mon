import styles from "./Section.module.css";

/** A 4px capacity bar; turns darker past 90%. */
export default function Meter({
  percent,
  label,
  className,
}: {
  percent: number;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={className ? `${styles.meter} ${className}` : styles.meter}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent * 10) / 10}
    >
      <span
        className={styles.meterFill}
        data-full={percent > 90 ? "" : undefined}
        style={{ transform: `scaleX(${percent / 100})` }}
      />
    </span>
  );
}
