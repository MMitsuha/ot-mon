"use client";

import useSWR from "swr";
import {
  REFRESH_INTERVAL_MS,
  useLoginRedirect,
} from "@/hooks/use-dashboard-data";
import { buildApiUrl, fetchJson } from "@/lib/http";
import type { DashboardHours } from "@/lib/time-range";
import type { LineHistory, LinesResponse } from "@/lib/types";

function useLineData<T extends LinesResponse | LineHistory>(
  query: Record<string, string | number>,
) {
  const { data, error, mutate, isValidating } = useSWR<T>(
    buildApiUrl("/api/lines", query),
    fetchJson,
    { refreshInterval: REFRESH_INTERVAL_MS, keepPreviousData: false },
  );
  useLoginRedirect([error]);
  return {
    data,
    failure: error
      ? { asOf: data?.asOf, retrying: isValidating, retry: () => void mutate() }
      : null,
  };
}

export function useLines(device: string, hours: DashboardHours) {
  return useLineData<LinesResponse>({ device, hours });
}

/** Mounted only for the currently expanded row. */
export function useLineHistory(
  device: string,
  hours: DashboardHours,
  line: string,
) {
  return useLineData<LineHistory>({ device, hours, line });
}
