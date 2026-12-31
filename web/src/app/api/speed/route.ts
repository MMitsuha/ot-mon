import { historyRoute } from "@/lib/api";
import {
  aggregate,
  monitoredFleet,
  PPPOE_STATUS_COLLECTION,
} from "@/lib/mongodb";
import { speedDetailsPipeline, speedPipeline } from "@/lib/pipelines";
import { type SpeedFacets, speedHistory } from "@/lib/range-statistics";
import type { SpeedDataPoint, SpeedHistory } from "@/lib/types";

export const GET = historyRoute<SpeedDataPoint[] | SpeedHistory>(
  async (query, stats) => {
    if (!stats) {
      return aggregate<SpeedDataPoint>(
        PPPOE_STATUS_COLLECTION,
        speedPipeline(query),
      );
    }
    const [[facets], monitored] = await Promise.all([
      aggregate<SpeedFacets>(
        PPPOE_STATUS_COLLECTION,
        speedDetailsPipeline(query),
      ),
      monitoredFleet(query.deviceIp),
    ]);
    return speedHistory(query, facets, monitored && new Set(monitored));
  },
);
