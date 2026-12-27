"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { useLoginRedirect } from "@/hooks/use-dashboard-data";
import { buildApiUrl, fetchJson } from "@/lib/http";
import { trafficBoundaries } from "@/lib/traffic";
import type { TrafficResponse } from "@/lib/types";

export function useTraffic(device: string) {
  const [boundaries, setBoundaries] = useState(() => trafficBoundaries());
  useEffect(() => {
    // Roll over at local midnight, including after the tab has slept.
    const update = () => setBoundaries(trafficBoundaries());
    const timer = window.setTimeout(update, boundaries[30] - Date.now() + 1);
    window.addEventListener("focus", update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", update);
    };
  }, [boundaries]);

  const url = device
    ? buildApiUrl("/api/traffic", { device, days: boundaries.join(",") })
    : null;
  const result = useSWR<TrafficResponse>(url, fetchJson, {
    refreshInterval: 5 * 60_000,
    keepPreviousData: false,
  });
  useLoginRedirect([result.error]);
  return result;
}
