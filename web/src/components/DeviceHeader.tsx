import { Fragment } from "react";
import { buildManageBasePath } from "@/lib/device-proxy";
import { DASHBOARD_TIME_RANGES, type DashboardHours } from "@/lib/time-range";
import { ExternalLinkIcon } from "./icons";
import Segmented from "./Segmented";
import styles from "./DeviceHeader.module.css";

const RANGE_OPTIONS = DASHBOARD_TIME_RANGES.map((range) => ({
  value: range.hours,
  label: range.label,
}));

export function RangeControl({
  name,
  hours,
  onChange,
}: {
  name: string;
  hours: DashboardHours;
  onChange: (hours: DashboardHours) => void;
}) {
  return (
    <Segmented
      name={name}
      label="Time range"
      options={RANGE_OPTIONS}
      value={hours}
      onChange={onChange}
    />
  );
}

interface DeviceHeaderProps {
  /** Empty until a device is selected. */
  deviceIp: string;
  /** Undefined while the device list loads. */
  deviceName?: string;
  dry: boolean;
  /** Disabled devices offer no controls. */
  disable: boolean;
  /** Short facts under the name, e.g. "7 of 8 lines connected". */
  details: readonly string[];
  loading: boolean;
  hours: DashboardHours;
  onHoursChange: (hours: DashboardHours) => void;
}

export default function DeviceHeader({
  deviceIp,
  deviceName,
  dry,
  disable,
  details,
  loading,
  hours,
  onHoursChange,
}: DeviceHeaderProps) {
  return (
    <header className={styles.header}>
      <div className={styles.identity}>
        <span className={styles.kicker}>
          {deviceIp ? `Device · ${deviceIp}` : "Device"}
        </span>
        <h1 key={deviceIp} className={styles.name}>
          {deviceName || deviceIp || " "}
        </h1>
        <p className={styles.status}>
          {details.map((detail, index) => (
            <Fragment key={detail}>
              {index > 0 ? <span aria-hidden="true">·</span> : null}
              <span>{detail}</span>
            </Fragment>
          ))}
          {disable ? (
            <span className={`tag tag-neutral ${styles.mode}`}>
              Disabled · not monitored
            </span>
          ) : dry ? (
            <span className={`tag tag-outline ${styles.mode}`}>
              Dry · monitor only
            </span>
          ) : null}
        </p>
      </div>

      <div className={styles.controls}>
        {/* Always mounted, so the live region exists before it has news. */}
        <span className={styles.loading} role="status">
          {loading ? (
            <span className={styles.loadingText}>Loading…</span>
          ) : null}
        </span>
        <RangeControl name="range" hours={hours} onChange={onHoursChange} />
        {deviceIp && !disable ? (
          <a
            className="btn btn-primary"
            href={buildManageBasePath(deviceIp)}
            target="_blank"
            rel="noopener"
          >
            Manage
            <ExternalLinkIcon />
          </a>
        ) : null}
      </div>
    </header>
  );
}
