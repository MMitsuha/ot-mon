"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo } from "react";
import useSWR from "swr";
import { EVENT_PAGE_SIZE } from "@/lib/events";
import { sortDevices } from "@/lib/dashboard";
import { buildApiUrl, fetchJson, isUnauthorized } from "@/lib/http";
import type { DashboardHours } from "@/lib/time-range";
import type {
  DeviceInfo,
  HardwareHistory,
  PerDiskSeries,
  ReloginEventsResponse,
  SpeedHistory,
} from "@/lib/types";

export const REFRESH_INTERVAL_MS = 60_000;

type Query = Record<string, string | number>;
type RangeQuery = { hours: DashboardHours };

/** A response with the request it answers and the time it arrived. */
interface Snapshot<T, Q extends Query = RangeQuery> {
  device: string;
  query: Q;
  payload: T;
  fetchedAt: number;
}

interface Resource<T, Q extends Query = RangeQuery> {
  /** Only the active device and range may supply visible values. */
  snapshot: Snapshot<T, Q> | undefined;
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

function useResource<T, Q extends Query = RangeQuery>(
  path: string,
  device: string,
  query: Q,
  refreshInterval = REFRESH_INTERVAL_MS,
): Resource<T, Q> {
  const { data, error, isLoading, mutate } = useSWR<Snapshot<T, Q>>(
    device ? ([path, device, query] as const) : null,
    fetchSnapshot<T, Q>,
    { refreshInterval, keepPreviousData: false },
  );

  return {
    snapshot:
      data?.device === device && sameQuery(data.query, query)
        ? data
        : undefined,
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

  const devices = useMemo(() => (data ? sortDevices(data) : undefined), [data]);
  return {
    devices,
    loading: isLoading,
    error,
    retry: () => mutate(),
  };
}

export function useDeviceData(device: string, hours: DashboardHours) {
  const history = { hours, stats: 1 };
  const speed = useResource<SpeedHistory>("/api/speed", device, history);
  const hardware = useResource<HardwareHistory>(
    "/api/hardware",
    device,
    history,
  );
  const disks = useResource<PerDiskSeries[]>("/api/disks", device, history);
  const events = useResource<
    ReloginEventsResponse,
    RangeQuery & { limit: number }
  >("/api/relogin-events", device, { hours, limit: EVENT_PAGE_SIZE });

  const ranged = [speed, hardware, disks, events];
  const fetchedAt = ranged.map((resource) => resource.snapshot?.fetchedAt);

  return {
    speed,
    hardware,
    disks,
    events,
    loading: ranged.some((resource) => resource.loading),
    updatedAt: fetchedAt.every((time) => time !== undefined)
      ? Math.min(...fetchedAt)
      : undefined,
    retry: () => Promise.allSettled(ranged.map((resource) => resource.retry())),
  };
}

/** Sends the browser to the login page once the session has expired. */
export function useLoginRedirect(errors: readonly unknown[]) {
  const router = useRouter();
  const expired = errors.some(isUnauthorized);
  useEffect(() => {
    if (!expired) return;
    const next = `${window.location.pathname}${window.location.search}`;
    router.replace(`/auth?next=${encodeURIComponent(next)}`);
  }, [expired, router]);
}
