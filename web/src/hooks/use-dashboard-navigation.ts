"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { ALL_DEVICES } from "@/lib/all-devices";
import { dashboardSearch } from "@/lib/dashboard";
import {
  DEFAULT_HOURS,
  parseRangeParam,
  type DashboardHours,
} from "@/lib/time-range";

export interface LineFocus {
  tag?: string;
  time?: number;
}

type View = {
  device: string;
  hours: DashboardHours;
  line?: LineFocus;
  bucket?: { time: number; request: number };
  anchor?: { id: string; offset: number };
};

function visibleHeading() {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>("main h2[id]"),
  );
  const bottom =
    document.querySelector("header[data-nav]")?.getBoundingClientRect()
      .bottom ?? 0;
  if (window.scrollY < bottom) return;
  const visible = candidates.filter(
    (node) =>
      node.getBoundingClientRect().bottom >= bottom &&
      node.getBoundingClientRect().top < window.innerHeight,
  );
  const heading =
    visible.at(-1)?.id === "events-title"
      ? visible.at(-1)
      : (visible[0] ??
        candidates
          .filter((node) => node.getBoundingClientRect().top <= bottom)
          .at(-1));
  if (heading)
    return { id: heading.id, offset: heading.getBoundingClientRect().top };
}

/** Keep a section in place as data-dependent panels above it settle. */
function restoreSection(
  { id, offset }: NonNullable<View["anchor"]>,
  focus: boolean,
) {
  const main = document.querySelector("main");
  if (!main) return;
  const nav = document.querySelector("header[data-nav]");
  let focused: HTMLElement | null = null;
  function restore() {
    const heading =
      (id === "lines-title" && focus
        ? document.querySelector<HTMLElement>("[data-inspect-line]")
        : null) ?? document.getElementById(id);
    if (!heading) {
      window.scrollTo(0, 0);
      return;
    }
    // A direct jump can arrive before the selected line is loaded. Transfer
    // focus from the section to the expanded line once, never on a refresh.
    if (focus && (!focused || document.activeElement === focused)) {
      const target =
        heading.querySelector<HTMLElement>("button[aria-expanded]") ?? heading;
      if (target !== focused) {
        if (target === heading) target.tabIndex = -1;
        target.focus({ preventScroll: true });
        focused = target;
      }
    }
    const top = (nav?.getBoundingClientRect().bottom ?? 0) + 24;
    const delta = heading.getBoundingClientRect().top - (focus ? top : offset);
    if (Math.abs(delta) >= 1) window.scrollBy(0, delta);
  }
  restore();
  const observer = new ResizeObserver(restore);
  observer.observe(main);
  const events = ["pointerdown", "wheel", "keydown", "touchstart"];
  const timer = window.setTimeout(stop, 3500);
  function stop() {
    observer.disconnect();
    clearTimeout(timer);
    for (const event of events) window.removeEventListener(event, stop);
  }
  for (const event of events)
    window.addEventListener(event, stop, { passive: true });
  return stop;
}

export function useDashboardNavigation(
  initialDevice: string,
  initialHours: DashboardHours,
) {
  const [view, setView] = useState<View>({
    device: initialDevice || ALL_DEVICES,
    hours: initialHours,
  });
  useEffect(() => {
    const canonical = dashboardSearch(
      initialDevice || ALL_DEVICES,
      initialHours,
    );
    if (location.search !== canonical)
      history.replaceState(null, "", canonical);
    const back = () => {
      const params = new URLSearchParams(location.search);
      setView({
        device: params.get("device")?.trim() || ALL_DEVICES,
        hours: parseRangeParam(params.get("range")) ?? DEFAULT_HOURS,
      });
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [initialDevice, initialHours]);

  useLayoutEffect(() => {
    const target = view.bucket
      ? "events-title"
      : view.line
        ? "lines-title"
        : undefined;
    if (target) return restoreSection({ id: target, offset: 0 }, true);
    if (view.anchor) return restoreSection(view.anchor, false);
  }, [view]);

  function navigate(
    device: string,
    hours: DashboardHours,
    jump?: Pick<View, "line" | "bucket">,
  ) {
    const search = dashboardSearch(device, hours);
    if (location.search !== search) history.pushState(null, "", search);
    setView({
      device,
      hours,
      anchor: !jump && device !== view.device ? visibleHeading() : undefined,
      ...jump,
    });
  }
  return {
    view,
    selectDevice: (ip: string) => navigate(ip, view.hours),
    setHours: (hours: DashboardHours) => navigate(view.device, hours),
    inspectLine: (ip: string, tag?: string, time?: number) =>
      navigate(ip, view.hours, {
        line: { tag, time },
      }),
    inspectBucket: (time: number) =>
      navigate(view.device, view.hours, {
        bucket: { time, request: performance.now() },
      }),
  };
}
