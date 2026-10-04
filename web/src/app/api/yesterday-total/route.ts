import { type NextRequest, NextResponse } from "next/server";
import { parseYesterdayQuery } from "@/lib/api";
import { aggregate, PPPOE_STATUS_COLLECTION } from "@/lib/mongodb";
import { yesterdayTotalPipeline } from "@/lib/pipelines";
import type { YesterdayTotal } from "@/lib/types";

export async function GET(request: NextRequest) {
  const query = parseYesterdayQuery(request.nextUrl.searchParams);
  if (!query.ok) {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }

  const [total] = await aggregate<YesterdayTotal>(
    PPPOE_STATUS_COLLECTION,
    yesterdayTotalPipeline(query.value),
  );

  return NextResponse.json(
    total ?? { downBytes: 0, upBytes: 0, sampleCount: 0 },
  );
}
