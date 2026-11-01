"use client";

import type { MouseEvent } from "react";
import { dashboardSearch } from "@/lib/dashboard";
import { crossFade } from "@/lib/motion";
import { THEME_STORAGE_KEY } from "@/lib/theme";
import type { DashboardHours } from "@/lib/time-range";
import type { DeviceInfo } from "@/lib/types";
import { ChevronDownIcon, MoonIcon, SunIcon } from "./icons";
import styles from "./TopNav.module.css";

/** Past this many devices the tabs give way to a dropdown. */
const MAX_DEVICE_TABS = 4;

interface TopNavProps {
  devices: readonly DeviceInfo[];
  deviceIp: string;
  hours: DashboardHours;
  onSelectDevice: (deviceIp: string) => void;
  /** The browser holds a login session it can end. */
  canSignOut: boolean;
}

function toggleTheme() {
  const root = document.documentElement;
  const theme = root.dataset.theme === "dark" ? "light" : "dark";
  // Every color on the page changes at once, so cross-fade the snapshot.
  crossFade(() => {
    root.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Without storage the choice lasts until the page reloads.
    }
  });
}

export default function TopNav({
  devices,
  deviceIp,
  hours,
  onSelectDevice,
  canSignOut,
}: TopNavProps) {
  const select = (event: MouseEvent<HTMLAnchorElement>, ip: string) => {
    // Plain clicks switch in place; modified clicks open the link as usual.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
      return;
    event.preventDefault();
    onSelectDevice(ip);
  };

  return (
    <div className={styles.bar}>
      <nav className={styles.nav} aria-label="Dashboard">
        <span className={styles.brand}>ot-mon</span>

        <div className={styles.devices}>
          {devices.length > MAX_DEVICE_TABS ? (
            <div className={styles.picker}>
              <span className={styles.selectWrap}>
                <select
                  aria-label="Device"
                  className={`input ${styles.select}`}
                  value={deviceIp}
                  onChange={(event) => onSelectDevice(event.target.value)}
                >
                  {devices.map((device) => (
                    <option key={device.device_ip} value={device.device_ip}>
                      {device.device_name} · {device.device_ip}
                      {device.disable ? " · Disabled" : ""}
                    </option>
                  ))}
                </select>
                <ChevronDownIcon className={styles.chevron} />
              </span>
              <span className={styles.count}>{devices.length} devices</span>
            </div>
          ) : (
            <ul className={styles.tabs} aria-label="Devices">
              {devices.map((device) => (
                <li key={device.device_ip}>
                  <a
                    className={styles.tab}
                    href={dashboardSearch(device.device_ip, hours)}
                    aria-current={
                      device.device_ip === deviceIp ? "page" : undefined
                    }
                    data-disabled={device.disable ? "" : undefined}
                    onClick={(event) => select(event, device.device_ip)}
                  >
                    <span>{device.device_name}</span>
                    <span className={styles.tabIp}>{device.device_ip}</span>
                    {device.disable ? (
                      <span className={styles.tabFlag}>Disabled</span>
                    ) : null}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={styles.actions}>
          <button
            type="button"
            className={`btn btn-ghost btn-icon ${styles.themeToggle}`}
            aria-label="Toggle dark mode"
            title="Toggle dark mode"
            onClick={toggleTheme}
          >
            <SunIcon className={styles.sun} />
            <MoonIcon className={styles.moon} />
          </button>
          {canSignOut ? (
            <form
              className={styles.signOut}
              action="/api/auth/logout"
              method="post"
            >
              <button
                type="submit"
                className={`btn btn-secondary ${styles.signOutButton}`}
              >
                退出
              </button>
            </form>
          ) : null}
        </div>
      </nav>
    </div>
  );
}
