"use client";

import { useEffect, useRef, useState } from "react";
import type { ChartModel } from "@/lib/chart";
import {
  isOpacityTransitionEnd,
  prefersReducedMotion,
  transitionTimeMs,
} from "@/lib/motion";
import { SPEED_UNIT_OPTIONS, type SpeedUnit } from "@/lib/speed-unit";
import type { DashboardHours } from "@/lib/time-range";
import { RangeControl } from "./DeviceHeader";
import { CollapseIcon, ExpandIcon } from "./icons";
import Legend from "./Legend";
import Segmented from "./Segmented";
import TimeChart from "./TimeChart";
import section from "./Section.module.css";
import styles from "./SpeedSection.module.css";

const DOWNLOAD = { label: "Download", tone: "ink" } as const;
const UPLOAD = { label: "Upload", tone: "accent" } as const;
const LEGEND = [
  DOWNLOAD,
  UPLOAD,
  { label: "Range average", tone: "average" },
] as const;

interface SpeedSectionProps {
  model: ChartModel;
  loading: boolean;
  dimmed: boolean;
  /** "设备2 · 192.168.1.102 · 24H", shown in fullscreen. */
  context: string;
  /** The newest download and upload speeds, formatted. */
  download: string;
  upload: string;
  /** The unit the model and the readings are already formatted in. */
  unit: SpeedUnit;
  onUnitChange: (unit: SpeedUnit) => void;
  hours: DashboardHours;
  onHoursChange: (hours: DashboardHours) => void;
}

function UnitControl({
  name,
  unit,
  onChange,
}: {
  name: string;
  unit: SpeedUnit;
  onChange: (unit: SpeedUnit) => void;
}) {
  return (
    <Segmented
      name={name}
      label="Speed unit"
      options={SPEED_UNIT_OPTIONS}
      value={unit}
      onChange={onChange}
    />
  );
}

export default function SpeedSection(props: SpeedSectionProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <section className={styles.section} aria-labelledby="speed-title">
      <div className={section.head}>
        <h2 id="speed-title" className={section.title}>
          Speed
        </h2>
        <Legend items={LEGEND} className={styles.legend} />
        <div className={`${styles.actions} ${section.end}`}>
          <UnitControl
            name="speed-unit"
            unit={props.unit}
            onChange={props.onUnitChange}
          />
          <button
            ref={trigger}
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Fullscreen"
            title="Fullscreen"
            onClick={() => setFullscreen(true)}
          >
            <ExpandIcon />
          </button>
        </div>
      </div>
      <TimeChart
        model={props.model}
        title="Speed"
        height="320px"
        loading={props.loading}
        dimmed={props.dimmed}
      />
      {fullscreen ? (
        <SpeedFullscreen
          {...props}
          onClose={() => {
            setFullscreen(false);
            trigger.current?.focus();
          }}
        />
      ) : null}
    </section>
  );
}

function SpeedFullscreen({
  model,
  loading,
  dimmed,
  context,
  download,
  upload,
  unit,
  onUnitChange,
  hours,
  onHoursChange,
  onClose,
}: SpeedSectionProps & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  const exitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    // Unmounting removes the dialog, which also takes it out of the modal
    // layer, so there is nothing to undo here.
    if (!dialog.current?.open) dialog.current?.showModal();
    exit.current?.focus();
    return () => clearTimeout(exitTimer.current);
  }, []);

  // Escape and the exit button fade the dialog out before closing it; the
  // element cannot animate once React has unmounted it.
  const requestClose = () => {
    const element = dialog.current;
    if (!element || leaving.current) return;
    leaving.current = true;
    if (prefersReducedMotion()) {
      element.close();
      return;
    }
    element.dataset.closing = "";
    const exitMs = transitionTimeMs(window.getComputedStyle(element));
    if (exitMs === 0) {
      element.close();
      return;
    }
    // The opacity transition normally closes first; this is only a fallback.
    exitTimer.current = setTimeout(() => element.close(), exitMs);
  };

  return (
    // Exit and Escape both close the dialog natively, which fires onClose.
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="speed-fullscreen-title"
      onCancel={(event) => {
        // Escape: dismiss with the same fade as the button.
        event.preventDefault();
        requestClose();
      }}
      onTransitionEnd={(event) => {
        if (!leaving.current || !isOpacityTransitionEnd(event)) return;
        clearTimeout(exitTimer.current);
        event.currentTarget.close();
      }}
      onClose={(event) => {
        // A close event can arrive after the dialog was opened again.
        if (!event.currentTarget.open) onClose();
      }}
    >
      <div className={styles.head}>
        <div className={styles.title}>
          <h2 id="speed-fullscreen-title">Speed</h2>
          <span className={section.note}>{context}</span>
        </div>
        <div className={styles.readings}>
          <span className={styles.reading}>
            <Legend items={[DOWNLOAD]} />
            <span className={styles.readingValue}>{download}</span>
          </span>
          <span className={styles.reading}>
            <Legend items={[UPLOAD]} />
            <span className={styles.readingValue}>{upload}</span>
          </span>
        </div>
        <div className={styles.controls}>
          <UnitControl
            name="speed-unit-fullscreen"
            unit={unit}
            onChange={onUnitChange}
          />
          <RangeControl
            name="range-fullscreen"
            hours={hours}
            onChange={onHoursChange}
          />
          <button
            ref={exit}
            type="button"
            className="btn btn-secondary"
            aria-label="Exit fullscreen"
            onClick={requestClose}
          >
            <CollapseIcon />
            Exit
          </button>
        </div>
      </div>
      <div className={styles.chart}>
        <TimeChart
          model={model}
          title="Speed"
          loading={loading}
          dimmed={dimmed}
        />
      </div>
    </dialog>
  );
}
