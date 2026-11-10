"use client";

import { useSyncExternalStore } from "react";
import {
  DEFAULT_SPEED_UNIT,
  parseSpeedUnit,
  SPEED_UNIT_STORAGE_KEY,
  type SpeedUnit,
} from "@/lib/speed-unit";

const listeners = new Set<() => void>();

/** A choice the browser would not store; it lasts until the page reloads. */
let unsaved: SpeedUnit | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Fires when another tab changes the choice, so every tab follows it.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function getSnapshot(): SpeedUnit {
  if (unsaved) return unsaved;
  try {
    return parseSpeedUnit(localStorage.getItem(SPEED_UNIT_STORAGE_KEY));
  } catch {
    return DEFAULT_SPEED_UNIT;
  }
}

const getServerSnapshot = () => DEFAULT_SPEED_UNIT;

function setSpeedUnit(unit: SpeedUnit) {
  try {
    localStorage.setItem(SPEED_UNIT_STORAGE_KEY, unit);
    unsaved = undefined;
  } catch {
    unsaved = unit;
  }
  for (const listener of listeners) listener();
}

/**
 * The unit network speeds are shown in, and its setter. The choice belongs to
 * the reader rather than to the view, so it is kept in the browser, like the
 * theme, and not in the URL. The server renders the default; a stored choice
 * takes over once the page hydrates, before any speed has loaded.
 */
export function useSpeedUnit(): [SpeedUnit, (unit: SpeedUnit) => void] {
  const unit = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return [unit, setSpeedUnit];
}
