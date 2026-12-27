import { queryRoute } from "@/lib/api";
import {
  lineHistoryPipeline,
  lineReloginsPipeline,
  lineSamplesPipeline,
  parseLinesQuery,
} from "@/lib/line-pipeline";
import {
  type LineRelogins,
  type LineSamples,
  linesResponse,
} from "@/lib/line-pipeline-results";
import {
  aggregate,
  PPPOE_STATUS_COLLECTION,
  RELOGIN_EVENTS_COLLECTION,
} from "@/lib/mongodb";
import type { LineHistory, LinesResponse } from "@/lib/types";

export const GET = queryRoute(
  parseLinesQuery,
  async (query): Promise<LinesResponse | LineHistory> => {
    const asOf = query.end.toISOString();
    if (query.line !== null) {
      const points = await aggregate<LineHistory["points"][number]>(
        PPPOE_STATUS_COLLECTION,
        lineHistoryPipeline(query, query.line),
      );
      return { asOf, points };
    }

    const [samples, relogins] = await Promise.all([
      aggregate<LineSamples>(
        PPPOE_STATUS_COLLECTION,
        lineSamplesPipeline(query),
      ),
      aggregate<LineRelogins>(
        RELOGIN_EVENTS_COLLECTION,
        lineReloginsPipeline(query),
      ),
    ]);
    return linesResponse(asOf, samples, relogins);
  },
);
