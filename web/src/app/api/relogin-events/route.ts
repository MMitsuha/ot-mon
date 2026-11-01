import { type NextRequest, NextResponse } from "next/server";
import { ALL_DEVICES } from "@/lib/all-devices";
import { parseHistoryQuery } from "@/lib/api";
import {
  aggregate,
  DEVICES_COLLECTION,
  PPPOE_STATUS_COLLECTION,
  RELOGIN_EVENTS_COLLECTION,
} from "@/lib/mongodb";
import {
  devicesPipeline,
  RELOGIN_EVENTS_LIMIT,
  reloginEventsPipeline,
} from "@/lib/pipelines";
import type {
  DeviceInfo,
  ReloginEvent,
  ReloginEventsResponse,
} from "@/lib/types";

export async function GET(request: NextRequest) {
  const query = parseHistoryQuery(request.nextUrl.searchParams);
  if (!query.ok) {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }

  let deviceIps: string[] | undefined;
  if (query.value.deviceIp === ALL_DEVICES) {
    // The fleet view covers the devices the selector lists, not devices that
    // survive only in relogin history.
    const devices = await aggregate<DeviceInfo>(
      PPPOE_STATUS_COLLECTION,
      devicesPipeline(DEVICES_COLLECTION),
    );
    deviceIps = devices.map((device) => device.device_ip);
  }

  const events = await aggregate<ReloginEvent>(
    RELOGIN_EVENTS_COLLECTION,
    reloginEventsPipeline(query.value, RELOGIN_EVENTS_LIMIT, deviceIps),
  );

  return NextResponse.json({
    events: events.slice(0, RELOGIN_EVENTS_LIMIT),
    truncated: events.length > RELOGIN_EVENTS_LIMIT,
  } satisfies ReloginEventsResponse);
}
