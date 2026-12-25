import { parseYesterdayQuery, queryRoute } from "@/lib/api";
import { aggregate, PPPOE_STATUS_COLLECTION } from "@/lib/mongodb";
import { yesterdayTotalPipeline } from "@/lib/pipelines";
import type { YesterdayTotal } from "@/lib/types";

export const GET = queryRoute(parseYesterdayQuery, async (query) => {
  const [total] = await aggregate<YesterdayTotal>(
    PPPOE_STATUS_COLLECTION,
    yesterdayTotalPipeline(query),
  );

  return total ?? { downBytes: 0, upBytes: 0, sampleCount: 0 };
});
