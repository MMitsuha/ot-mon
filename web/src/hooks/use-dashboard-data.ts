"use client";

import { useEffect } from "react";
import useSWR from "swr";
import { getYesterdayRange, sortDevices } from "@/lib/dashboard";
import { buildApiUrl, fetchJson, isUnauthorized } from "@/lib/http";
import type { DashboardHours } from "@/lib/time-range";
import type {
  DeviceInfo,
  HardwareDataPoint,
  PerDiskSeries,
  ReloginEventsResponse,
  SpeedDataPoint,
  YesterdayTotal,
} from "@/lib/types";

export const REFRESH_INTERVAL_MS = 60_000;
const YESTERDAY_REFRESH_INTERVAL_MS = 5 * 60_000;

type Query = Record<string, string | number>;
type RangeQuery = { hours: DashboardHours };

/** A response with the request it answers and the time it arrived. */
export interface Snapshot<T, Q extends Query = RangeQuery> {
  device: string;
  query: Q;
  payload: T;
  fetchedAt: number;
}

export interface Resource<T, Q extends Query = RangeQuery> {
  /**
   * The newest response. While another device or range loads this is still
   * the previous one, so the page can hold its frame instead of flashing.
   */
  snapshot: Snapshot<T, Q> | undefined;
  /** The snapshot answers a different request than the current one. */
  stale: boolean;
  /** No response to the current request has arrived yet. */
  loading: boolean;
  error: unknown;
  retry: () => Promise<unknown>;
}

type RequestKey<Q extends Query> = readonly [
  path: string,
  device: string,
  query: Q,
];

async function fetchSnapshot<T, Q extends Query>([
  path,
  device,
  query,
]: RequestKey<Q>): Promise<Snapshot<T, Q>> {
  const payload = await fetchJson<T>(buildApiUrl(path, { device, ...query }));
  return { device, query, payload, fetchedAt: Date.now() };
}

function sameQuery(a: Query, b: Query): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
}

function useResource<T, Q extends Query>(
  path: string,
  device: string,
  query: Q,
  refreshInterval: number,
): Resource<T, Q> {
  const { data, error, isLoading, mutate } = useSWR<Snapshot<T, Q>>(
    device ? ([path, device, query] as const) : null,
    fetchSnapshot<T, Q>,
    { refreshInterval, keepPreviousData: true },
  );

  return {
    snapshot: data,
    stale:
      data !== undefined &&
      (data.device !== device || !sameQuery(data.query, query)),
    loading: isLoading,
    error,
    retry: () => mutate(),
  };
}

/** `initial` is the list the server rendered the page with, if it had one. */
export function useDevices(initial?: DeviceInfo[]) {
  const { data, error, isLoading, mutate } = useSWR<DeviceInfo[]>(
    "/api/devices",
    fetchJson,
    {
      refreshInterval: REFRESH_INTERVAL_MS,
      // Fetched for this page load already; asking again would only repeat it.
      fallbackData: initial,
      revalidateOnMount: initial === undefined,
    },
  );

  return {
    /** Sorted by name; undefined until a list arrives. */
    devices: data ? sortDevices(data) : undefined,
    loading: isLoading,
    error,
    retry: () => mutate(),
  };
}

export function useDeviceData(device: string, hours: DashboardHours) {
  const history: RangeQuery = { hours };
  const speed = useResource<SpeedDataPoint[], RangeQuery>(
    "/api/speed",
    device,
    history,
    REFRESH_INTERVAL_MS,
  );
  const hardware = useResource<HardwareDataPoint[], RangeQuery>(
    "/api/hardware",
    device,
    history,
    REFRESH_INTERVAL_MS,
  );
  const disks = useResource<PerDiskSeries[], RangeQuery>(
    "/api/disks",
    device,
    history,
    REFRESH_INTERVAL_MS,
  );
  const events = useResource<ReloginEventsResponse, RangeQuery>(
    "/api/relogin-events",
    device,
    history,
    REFRESH_INTERVAL_MS,
  );
  // Yesterday's [start, end) in browser-local time, so the boundary matches
  // the user's wall clock. The strings stay the same until the next local
  // midnight, so the request only changes then.
  const yesterday = useResource<YesterdayTotal, { start: string; end: string }>(
    "/api/yesterday-total",
    device,
    getYesterdayRange(),
    YESTERDAY_REFRESH_INTERVAL_MS,
  );

  const all = [speed, hardware, disks, events, yesterday];
  const ranged = [speed, hardware, disks, events];
  // The daily total refreshes on its own slower cadence, so it does not
  // count towards how fresh the page is. A snapshot held from another range
  // still shows this device, so it still dates the page.
  const fetchedAt = ranged.map((resource) =>
    resource.snapshot?.device === device ? resource.snapshot.fetchedAt : null,
  );

  return {
    speed,
    hardware,
    disks,
    events,
    yesterday,
    loading: all.some((resource) => resource.loading),
    /**
     * Another device or range is still loading. Sections hold their previous
     * figures until all of it arrives, so the page changes once, not in steps.
     */
    switching: ranged.some((resource) => resource.stale && resource.loading),
    error: all.find((resource) => resource.error)?.error,
    /** When the oldest figure on the page was fetched. */
    updatedAt: fetchedAt.every((time) => time !== null)
      ? Math.min(...(fetchedAt as number[]))
      : undefined,
    retry: () => Promise.allSettled(all.map((resource) => resource.retry())),
  };
}

/** Sends the browser to the login page once the session has expired. */
export function useLoginRedirect(errors: readonly unknown[]) {
  const expired = errors.some(isUnauthorized);
  useEffect(() => {
    if (!expired) return;
    const next = `${window.location.pathname}${window.location.search}`;
    window.location.assign(`/auth?next=${encodeURIComponent(next)}`);
  }, [expired]);
}
