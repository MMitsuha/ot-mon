"use client";

import { Activity, LogOut, Moon, Sun } from "lucide-react";
import type { MouseEvent } from "react";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { useLocale } from "@/components/LocaleProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ALL_DEVICES } from "@/lib/all-devices";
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

const DISABLED_BADGE_CLASS =
  "px-1.5 py-0 text-[11px] uppercase tracking-wider text-muted-foreground";

export default function TopNav({
  devices,
  deviceIp,
  hours,
  onSelectDevice,
  canSignOut,
}: TopNavProps) {
  const { messages } = useLocale();
  const select = (event: MouseEvent<HTMLAnchorElement>, ip: string) => {
    // Plain clicks switch in place; modified clicks open the link as usual.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
      return;
    event.preventDefault();
    onSelectDevice(ip);
  };
  const items =
    devices.length === 0
      ? []
      : [
          {
            ip: ALL_DEVICES,
            name: messages.common.allDevices,
            ipLabel: "",
            disable: false,
            historical: false,
          },
          ...devices.map((device) => ({
            ip: device.device_ip,
            name: device.device_name,
            ipLabel: device.device_ip,
            disable: device.disable,
            historical: device.configured === false,
          })),
        ];

  const tabs =
    items.length > 0 &&
    items.length <= MAX_DEVICE_TABS &&
    items.every((item) => item.name.length <= 12);
  const selected = items.find((item) => item.ip === deviceIp);
  return (
    <header
      data-nav
      className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md"
    >
      <nav
        className="mx-auto flex max-w-7xl items-center gap-2 px-3 py-2 sm:gap-4 sm:px-6 sm:py-3 xl:gap-6"
        aria-label={messages.nav.dashboardAriaLabel}
      >
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-success/15 text-success dark:bg-success/20">
            <Activity className="size-4" aria-hidden="true" />
          </span>
          <span className="sr-only text-base font-semibold tracking-tight text-foreground sm:not-sr-only">
            ot-mon
          </span>
        </div>

        <div
          className={cn(
            "min-w-0 flex-1",
            devices.length === 0 && "hidden sm:block",
          )}
        >
          {items.length > 0 && (
            <div
              className={cn(
                "flex min-w-0 items-center gap-2.5",
                tabs && "xl:hidden",
              )}
            >
              <Select
                value={deviceIp}
                onValueChange={(value) => {
                  if (value) onSelectDevice(value);
                }}
              >
                <SelectTrigger
                  aria-label={messages.nav.deviceAriaLabel}
                  size="sm"
                  className="min-w-0 flex-1 bg-card max-sm:gap-1 max-sm:px-2 max-sm:text-xs sm:max-w-sm"
                >
                  <SelectValue placeholder={messages.nav.selectDevice}>
                    <span className="truncate">{selected?.name}</span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent
                  align="start"
                  className="max-w-[calc(100vw-2rem)]"
                >
                  {items.map((item) => (
                    <SelectItem
                      key={item.ip}
                      value={item.ip}
                      textValue={
                        item.ipLabel
                          ? `${item.name} ${item.ipLabel}`
                          : item.name
                      }
                    >
                      {item.ipLabel ? (
                        <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
                          <span className="whitespace-normal wrap-anywhere">
                            {item.name}
                          </span>
                          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                            {item.ipLabel}
                          </span>
                          {item.disable || item.historical ? (
                            <Badge
                              variant="outline"
                              className={cn("shrink-0", DISABLED_BADGE_CLASS)}
                            >
                              {item.historical
                                ? messages.header.historical
                                : messages.nav.disabled}
                            </Badge>
                          ) : null}
                        </span>
                      ) : (
                        <span>{item.name}</span>
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Badge
                variant="secondary"
                className="hidden shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground md:inline-flex"
              >
                {messages.nav.deviceCount(devices.length)}
              </Badge>
            </div>
          )}
          {tabs && (
            <ul
              className="hidden flex-wrap items-center gap-1 xl:flex"
              aria-label={messages.nav.devicesAriaLabel}
            >
              {items.map((item) => {
                const active = item.ip === deviceIp;
                return (
                  <li key={item.ip}>
                    <a
                      href={dashboardSearch(item.ip, hours)}
                      aria-current={active ? "page" : undefined}
                      onClick={(event) => select(event, item.ip)}
                      className={cn(
                        "inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        active
                          ? "border-border bg-card font-medium text-foreground shadow-xs"
                          : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <span>{item.name}</span>
                      {item.ipLabel ? (
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {item.ipLabel}
                        </span>
                      ) : null}
                      {item.disable || item.historical ? (
                        <Badge
                          variant="outline"
                          className={DISABLED_BADGE_CLASS}
                        >
                          {item.historical
                            ? messages.header.historical
                            : messages.nav.disabled}
                        </Badge>
                      ) : null}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:ml-0">
          <LanguageSwitcher className="max-sm:gap-1 max-sm:px-1 max-sm:[&>svg]:hidden" />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={messages.nav.toggleDarkMode}
            title={messages.nav.toggleDarkMode}
            onClick={() => toggleTheme(document.documentElement)}
          >
            <Sun className="hidden size-4 dark:block" aria-hidden="true" />
            <Moon className="block size-4 dark:hidden" aria-hidden="true" />
          </Button>
          {canSignOut ? (
            <form action="/api/auth/logout" method="post">
              <Button
                type="submit"
                variant="outline"
                size="sm"
                className="max-sm:px-1"
                aria-label={messages.nav.signOut}
              >
                <LogOut className="size-3.5" aria-hidden="true" />
                <span className="max-sm:sr-only">{messages.nav.signOut}</span>
              </Button>
            </form>
          ) : null}
        </div>
      </nav>
    </header>
  );
}
