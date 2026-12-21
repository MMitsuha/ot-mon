import { type NextRequest, NextResponse } from "next/server";
import { type HistoryQuery, parseHistoryQuery } from "@/lib/api";

export function historyRoute<T>(load: (query: HistoryQuery) => Promise<T>) {
  return async function GET(request: NextRequest) {
    const query = parseHistoryQuery(request.nextUrl.searchParams);
    if (!query.ok) {
      return NextResponse.json({ error: query.error }, { status: 400 });
    }
    return NextResponse.json(await load(query.value));
  };
}
