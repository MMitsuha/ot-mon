import { historyRoute } from "@/lib/api";
import {
  aggregate,
  monitoredFleet,
  HARDWARE_STATUS_COLLECTION,
} from "@/lib/mongodb";
import { hardwareDetailsPipeline, hardwarePipeline } from "@/lib/pipelines";
import { type HardwareFacets, rangeEnd } from "@/lib/range-statistics";
import type { HardwareDataPoint, HardwareHistory } from "@/lib/types";

export const GET = historyRoute<HardwareDataPoint[] | HardwareHistory>(
  async (query, stats) => {
    if (!stats) {
      return aggregate<HardwareDataPoint>(
        HARDWARE_STATUS_COLLECTION,
        hardwarePipeline(query),
      );
    }
    const [facets] = await aggregate<HardwareFacets>(
      HARDWARE_STATUS_COLLECTION,
      hardwareDetailsPipeline(query, await monitoredFleet(query.deviceIp)),
    );
    return {
      asOf: rangeEnd(query).toISOString(),
      points: facets.points,
      summary: facets.stats[0] ?? null,
      current: facets.current[0] ?? null,
    };
  },
);
