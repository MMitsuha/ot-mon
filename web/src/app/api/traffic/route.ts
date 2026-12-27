import { ALL_DEVICES } from "@/lib/all-devices";
import { queryRoute } from "@/lib/api";
import { aggregate, listDevices, PPPOE_STATUS_COLLECTION } from "@/lib/mongodb";
import {
  parseTrafficQuery,
  trafficPipeline,
  trafficResponse,
  type TrafficRow,
} from "@/lib/traffic-api";

export const GET = queryRoute(parseTrafficQuery, async (query) => {
  const [rows, devices] = await Promise.all([
    aggregate<TrafficRow>(PPPOE_STATUS_COLLECTION, trafficPipeline(query)),
    query.deviceIp === ALL_DEVICES ? listDevices() : [],
  ]);
  return trafficResponse(query, rows, devices);
});
