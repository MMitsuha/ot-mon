"use client";

import { Activity, LogOut, Moon, Sun } from "lucide-react";
import type { MouseEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ALL_DEVICES, ALL_DEVICES_NAME } from "@/lib/all-devices";
import { dashboardSearch } from "@/lib/dashboard";
import { toggleTheme } from "@/lib/theme";
import type { DashboardHours } from "@/lib/time-range";
import type { DeviceInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Past this many tabs, including the fleet view, they give way to a dropdown. */
const MAX_DEVICE_TABS = 4;

interface TopNavProps {
  devices: readonly DeviceInfo[];
  deviceIp: string;
  hours: DashboardHours;
  onSelectDevice: (deviceIp: string) => void;
  /** The browser holds a login session it can end. */
  canSignOut: boolean;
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
  const tabCount = devices.length + (devices.length > 0 ? 1 : 0);

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
      <nav
        className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2.5 px-4 py-3 sm:px-6"
        aria-label="Dashboard"
      >
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-success/15 text-success dark:bg-success/20">
            <Activity className="size-4" aria-hidden="true" />
          </span>
          <span className="text-base font-semibold tracking-tight text-foreground">
            ot-mon
          </span>
        </div>

        <div
          className={cn(
            "order-last min-w-0 basis-full sm:order-none sm:flex-1 sm:basis-0",
            devices.length === 0 && "hidden sm:block",
          )}
        >
          {tabCount > MAX_DEVICE_TABS ? (
            <div className="flex min-w-0 items-center gap-2.5">
              <Select
                value={deviceIp}
                onValueChange={(value) => {
                  if (value) onSelectDevice(value);
                }}
              >
                <SelectTrigger
                  aria-label="Device"
                  size="sm"
                  className="min-w-0 flex-1 bg-card sm:min-w-64 sm:flex-initial"
                >
                  <SelectValue placeholder="Select device" />
                </SelectTrigger>
                <SelectContent align="start">
                  {devices.length > 0 ? (
                    <SelectItem value={ALL_DEVICES} textValue={ALL_DEVICES_NAME}>
                      <span>{ALL_DEVICES_NAME}</span>
                    </SelectItem>
                  ) : null}
                  {devices.map((device) => (
                    <SelectItem
                      key={device.device_ip}
                      value={device.device_ip}
                      textValue={`${device.device_name} ${device.device_ip}`}
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <span className="truncate">{device.device_name}</span>
                        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                          {device.device_ip}
                        </span>
                        {device.disable ? (
                          <Badge
                            variant="outline"
                            className="shrink-0 px-1.5 py-0 text-[10px] uppercase tracking-wider text-muted-foreground"
                          >
                            Disabled
                          </Badge>
                        ) : null}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Badge
                variant="secondary"
                className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground"
              >
                {devices.length} devices
              </Badge>
            </div>
          ) : (
            <ul
              className="flex flex-wrap items-center gap-1"
              aria-label="Devices"
            >
              {devices.length > 0 ? (
                <li>
                  <a
                    href={dashboardSearch(ALL_DEVICES, hours)}
                    aria-current={
                      deviceIp === ALL_DEVICES ? "page" : undefined
                    }
                    onClick={(event) => select(event, ALL_DEVICES)}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                      deviceIp === ALL_DEVICES
                        ? "border-border bg-card font-medium text-foreground shadow-xs"
                        : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <span>{ALL_DEVICES_NAME}</span>
                  </a>
                </li>
              ) : null}
              {devices.map((device) => {
                const active = device.device_ip === deviceIp;
                return (
                  <li key={device.device_ip}>
                    <a
                      href={dashboardSearch(device.device_ip, hours)}
                      aria-current={active ? "page" : undefined}
                      data-disabled={device.disable ? "" : undefined}
                      onClick={(event) => select(event, device.device_ip)}
                      className={cn(
                        "inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        active
                          ? "border-border bg-card font-medium text-foreground shadow-xs"
                          : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                        device.disable && !active && "opacity-75",
                      )}
                    >
                      <span>{device.device_name}</span>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {device.device_ip}
                      </span>
                      {device.disable ? (
                        <Badge
                          variant="outline"
                          className="px-1.5 py-0 text-[10px] uppercase tracking-wider text-muted-foreground"
                        >
                          Disabled
                        </Badge>
                      ) : null}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2 sm:ml-0">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Toggle dark mode"
            title="Toggle dark mode"
            onClick={() => toggleTheme(document.documentElement)}
          >
            <Sun className="hidden size-4 dark:block" aria-hidden="true" />
            <Moon className="block size-4 dark:hidden" aria-hidden="true" />
          </Button>
          {canSignOut ? (
            <form action="/api/auth/logout" method="post">
              <Button type="submit" variant="outline" size="sm">
                <LogOut className="size-3.5" aria-hidden="true" />
                退出
              </Button>
            </form>
          ) : null}
        </div>
      </nav>
    </header>
  );
}
