import { ALL_DEVICES } from "@/lib/all-devices";
import { historyRoute } from "@/lib/history-route";
import {
  aggregate,
  listDevices,
  RELOGIN_EVENTS_COLLECTION,
} from "@/lib/mongodb";
import { RELOGIN_EVENTS_LIMIT, reloginEventsPipeline } from "@/lib/pipelines";
import type { ReloginEvent, ReloginEventsResponse } from "@/lib/types";

export const GET = historyRoute<ReloginEventsResponse>(async (query) => {
  // Exclude devices that survive only in relogin history.
  const deviceIps =
    query.deviceIp === ALL_DEVICES
      ? (await listDevices()).map((device) => device.device_ip)
      : undefined;
  const events = await aggregate<ReloginEvent>(
    RELOGIN_EVENTS_COLLECTION,
    reloginEventsPipeline(query, RELOGIN_EVENTS_LIMIT, deviceIps),
  );

  return {
    events: events.slice(0, RELOGIN_EVENTS_LIMIT),
    truncated: events.length > RELOGIN_EVENTS_LIMIT,
  };
});
