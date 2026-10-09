import { type NextRequest, NextResponse } from "next/server";
import { parseHistoryQuery } from "@/lib/api";
import { aggregate, RELOGIN_EVENTS_COLLECTION } from "@/lib/mongodb";
import { RELOGIN_EVENTS_LIMIT, reloginEventsPipeline } from "@/lib/pipelines";
import type { ReloginEvent, ReloginEventsResponse } from "@/lib/types";

export async function GET(request: NextRequest) {
  const query = parseHistoryQuery(request.nextUrl.searchParams);
  if (!query.ok) {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }

  const events = await aggregate<ReloginEvent>(
    RELOGIN_EVENTS_COLLECTION,
    reloginEventsPipeline(query.value),
  );

  return NextResponse.json({
    events: events.slice(0, RELOGIN_EVENTS_LIMIT),
    truncated: events.length > RELOGIN_EVENTS_LIMIT,
  } satisfies ReloginEventsResponse);
}
