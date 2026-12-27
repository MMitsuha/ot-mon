import { historyRoute } from "@/lib/api";
import { aggregate, HARDWARE_STATUS_COLLECTION } from "@/lib/mongodb";
import { disksDetailsPipeline, disksPipeline } from "@/lib/pipelines";
import { type DiskFacets, diskHistory } from "@/lib/range-statistics";
import type { PerDiskSeries } from "@/lib/types";

export const GET = historyRoute(async (query, stats) => {
  if (!stats) {
    return aggregate<PerDiskSeries>(
      HARDWARE_STATUS_COLLECTION,
      disksPipeline(query),
    );
  }
  const [facets] = await aggregate<DiskFacets>(
    HARDWARE_STATUS_COLLECTION,
    disksDetailsPipeline(query),
  );
  return diskHistory(facets);
});
