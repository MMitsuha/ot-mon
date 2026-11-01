import type { Metadata } from "next";
import { cookies } from "next/headers";
import { cache } from "react";
import Dashboard from "@/components/Dashboard";
import { ALL_DEVICES, ALL_DEVICES_NAME } from "@/lib/all-devices";
import {
  pageTitle,
  resolveDeviceSelection,
  sortDevices,
} from "@/lib/dashboard";
import {
  aggregate,
  DEVICES_COLLECTION,
  PPPOE_STATUS_COLLECTION,
} from "@/lib/mongodb";
import { devicesPipeline } from "@/lib/pipelines";
import { DEFAULT_HOURS, parseRangeParam } from "@/lib/time-range";
import type { DeviceInfo } from "@/lib/types";
import { AUTH_COOKIE_NAME } from "@/lib/web-auth";

/** How long the page waits for the device list before rendering without it. */
const DEVICE_LIST_WAIT_MS = 1000;

type SearchParams = {
  device?: string | string[];
  range?: string | string[];
};

interface HomeProps {
  searchParams: Promise<SearchParams>;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function deviceParam(query: SearchParams): string {
  return first(query.device)?.trim() ?? "";
}

/**
 * The device list, so the page opens on device names rather than IPs; the
 * title and the page share one query per request. When MongoDB is slow or
 * down the page renders without it, and the browser loads the list (and
 * reports the error) itself.
 */
const loadDevices = cache(async (): Promise<DeviceInfo[] | undefined> => {
  let stopWaiting = () => {};
  const waited = new Promise<undefined>((resolve) => {
    const timer = setTimeout(resolve, DEVICE_LIST_WAIT_MS);
    stopWaiting = () => clearTimeout(timer);
  });
  try {
    return await Promise.race([
      aggregate<DeviceInfo>(
        PPPOE_STATUS_COLLECTION,
        devicesPipeline(DEVICES_COLLECTION),
      ),
      waited,
    ]);
  } catch {
    return undefined;
  } finally {
    stopWaiting();
  }
});

export async function generateMetadata({
  searchParams,
}: HomeProps): Promise<Metadata> {
  const [query, list] = await Promise.all([searchParams, loadDevices()]);
  const requested = deviceParam(query);
  if (requested === ALL_DEVICES) {
    return { title: pageTitle(ALL_DEVICES_NAME) };
  }
  if (!list) return {};

  // The same device the dashboard will show.
  const devices = sortDevices(list);
  const selected = resolveDeviceSelection(devices, requested);
  const device = devices.find((item) => item.device_ip === selected);
  return { title: pageTitle(device?.device_name) };
}

export default async function Home({ searchParams }: HomeProps) {
  const [cookieStore, query, devices] = await Promise.all([
    cookies(),
    searchParams,
    loadDevices(),
  ]);

  return (
    <Dashboard
      initialDevice={deviceParam(query)}
      initialDevices={devices}
      initialHours={parseRangeParam(first(query.range)) ?? DEFAULT_HOURS}
      canSignOut={cookieStore.has(AUTH_COOKIE_NAME)}
    />
  );
}
