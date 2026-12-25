import { historyRoute } from "@/lib/api";
import { aggregate, HARDWARE_STATUS_COLLECTION } from "@/lib/mongodb";
import { disksPipeline } from "@/lib/pipelines";
import type { PerDiskSeries } from "@/lib/types";

export const GET = historyRoute((query) =>
  aggregate<PerDiskSeries>(HARDWARE_STATUS_COLLECTION, disksPipeline(query)),
);
