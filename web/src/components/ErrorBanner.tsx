import { RefreshIcon, WarningIcon } from "./icons";
import styles from "./ErrorBanner.module.css";

export default function ErrorBanner({
  detail,
  retrying,
  onRetry,
}: {
  /** What failed and how old the figures on the page are. */
  detail: string;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <div className={styles.banner} role="alert">
      <WarningIcon />
      <p className={styles.text}>
        <strong>Could not refresh the dashboard.</strong> {detail}
      </p>
      <button
        type="button"
        className="btn btn-secondary"
        disabled={retrying}
        onClick={onRetry}
      >
        <RefreshIcon />
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}
