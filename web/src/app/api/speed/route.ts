import { type NextRequest, NextResponse } from "next/server";
import { parseHistoryQuery } from "@/lib/api";
import { aggregate, PPPOE_STATUS_COLLECTION } from "@/lib/mongodb";
import { speedPipeline } from "@/lib/pipelines";
import type { SpeedDataPoint } from "@/lib/types";

export async function GET(request: NextRequest) {
  const query = parseHistoryQuery(request.nextUrl.searchParams);
  if (!query.ok) {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }

  const results = await aggregate<SpeedDataPoint>(
    PPPOE_STATUS_COLLECTION,
    speedPipeline(query.value),
  );

  return NextResponse.json(results);
}
