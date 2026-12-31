import { ALL_DEVICES } from "@/lib/all-devices";
import { queryRoute } from "@/lib/api";
import {
  type EventFacets,
  eventsPipeline,
  eventsResponse,
  parseEventsQuery,
} from "@/lib/events-pipeline";
import {
  aggregate,
  listDevices,
  RELOGIN_EVENTS_COLLECTION,
} from "@/lib/mongodb";

export const GET = queryRoute(parseEventsQuery, async (query) => {
  // Exclude devices that survive only in relogin history.
  const deviceIps =
    query.deviceIp === ALL_DEVICES
      ? (await listDevices()).map((device) => device.device_ip)
      : undefined;
  const [result] = await aggregate<EventFacets>(
    RELOGIN_EVENTS_COLLECTION,
    eventsPipeline(query, deviceIps),
  );

  return eventsResponse(result, query);
});
