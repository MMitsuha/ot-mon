"use client";

import useSWR from "swr";
import { useMemo, useState } from "react";
import type {
  DeviceInfo,
  SpeedDataPoint,
  HardwareDataPoint,
  PerDiskSeries,
  YesterdayTotal,
} from "@/lib/types";
import {
  getYesterdayRange,
  resolveDeviceSelection,
  sortDevices,
} from "@/lib/dashboard";
import { buildApiUrl, fetchJson } from "@/lib/http";
import type { DashboardHours } from "@/lib/time-range";

const HISTORY_REFRESH_INTERVAL_MS = 60_000;
const YESTERDAY_REFRESH_INTERVAL_MS = 5 * 60_000;

/** Polls one per-device history endpoint; idle until a device is selected. */
function useHistory<T>(path: string, device: string, hours: DashboardHours) {
  return useSWR<T>(
    device ? buildApiUrl(path, { device, hours }) : null,
    fetchJson,
    { refreshInterval: HISTORY_REFRESH_INTERVAL_MS },
  );
}

export function useDashboardData() {
  const [deviceSelection, setSelectedDevice] = useState("");
  const [hours, setHours] = useState<DashboardHours>(24);

  const devicesRequest = useSWR<DeviceInfo[]>("/api/devices", fetchJson, {
    revalidateOnFocus: false,
    onSuccess: (data) => {
      const sortedDevices = sortDevices(data);
      setSelectedDevice((current) =>
        resolveDeviceSelection(sortedDevices, current),
      );
    },
  });
  const devices = useMemo(
    () => sortDevices(devicesRequest.data ?? []),
    [devicesRequest.data],
  );
  const selectedDevice = useMemo(
    () => resolveDeviceSelection(devices, deviceSelection),
    [deviceSelection, devices],
  );

  const enabled = !!selectedDevice;

  const speedRequest = useHistory<SpeedDataPoint[]>(
    "/api/speed",
    selectedDevice,
    hours,
  );
  const hardwareRequest = useHistory<HardwareDataPoint[]>(
    "/api/hardware",
    selectedDevice,
    hours,
  );
  const disksRequest = useHistory<PerDiskSeries[]>(
    "/api/disks",
    selectedDevice,
    hours,
  );

  // Compute yesterday's [start, end) in browser-local time so the boundary
  // matches the user's wall clock regardless of server timezone. The strings
  // are stable until the next local midnight, so SWR keeps the same cache key.
  const yesterday = getYesterdayRange();

  const yesterdayRequest = useSWR<YesterdayTotal>(
    enabled
      ? buildApiUrl("/api/yesterday-total", {
          device: selectedDevice,
          start: yesterday.start,
          end: yesterday.end,
        })
      : null,
    fetchJson,
    { refreshInterval: YESTERDAY_REFRESH_INTERVAL_MS },
  );

  const retry = async () => {
    await Promise.allSettled([
      devicesRequest.mutate(),
      speedRequest.mutate(),
      hardwareRequest.mutate(),
      disksRequest.mutate(),
      yesterdayRequest.mutate(),
    ]);
  };

  const requestError =
    devicesRequest.error ??
    speedRequest.error ??
    hardwareRequest.error ??
    disksRequest.error ??
    yesterdayRequest.error;

  return {
    devices,
    selectedDevice,
    setSelectedDevice,
    hours,
    setHours,
    speedData: speedRequest.data ?? [],
    hwData: hardwareRequest.data ?? [],
    diskData: disksRequest.data ?? [],
    yesterdayTotal: yesterdayRequest.data,
    isLoading:
      devicesRequest.isLoading ||
      (enabled &&
        (speedRequest.isLoading ||
          hardwareRequest.isLoading ||
          disksRequest.isLoading ||
          yesterdayRequest.isLoading)),
    error:
      requestError instanceof Error
        ? requestError.message
        : requestError
          ? String(requestError)
          : null,
    retry,
  };
}
