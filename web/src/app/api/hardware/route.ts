import { type NextRequest, NextResponse } from "next/server";
import { parseHistoryQuery } from "@/lib/api";
import { aggregate, HARDWARE_STATUS_COLLECTION } from "@/lib/mongodb";
import { hardwarePipeline } from "@/lib/pipelines";
import type { HardwareDataPoint } from "@/lib/types";

export async function GET(request: NextRequest) {
  const query = parseHistoryQuery(request.nextUrl.searchParams);
  if (!query.ok) {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }

  const results = await aggregate<HardwareDataPoint>(
    HARDWARE_STATUS_COLLECTION,
    hardwarePipeline(query.value),
  );

  return NextResponse.json(results);
}
