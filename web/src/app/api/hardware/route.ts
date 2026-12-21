import { historyRoute } from "@/lib/history-route";
import { aggregate, HARDWARE_STATUS_COLLECTION } from "@/lib/mongodb";
import { hardwarePipeline } from "@/lib/pipelines";
import type { HardwareDataPoint } from "@/lib/types";

export const GET = historyRoute((query) =>
  aggregate<HardwareDataPoint>(
    HARDWARE_STATUS_COLLECTION,
    hardwarePipeline(query),
  ),
);
