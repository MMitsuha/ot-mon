import { historyRoute } from "@/lib/history-route";
import { aggregate, PPPOE_STATUS_COLLECTION } from "@/lib/mongodb";
import { speedPipeline } from "@/lib/pipelines";
import type { SpeedDataPoint } from "@/lib/types";

export const GET = historyRoute((query) =>
  aggregate<SpeedDataPoint>(PPPOE_STATUS_COLLECTION, speedPipeline(query)),
);
