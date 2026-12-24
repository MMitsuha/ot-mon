import { type NextRequest, NextResponse } from "next/server";
import {
  type ApiQueryResult,
  type HistoryQuery,
  parseHistoryQuery,
} from "@/lib/api";

export function queryRoute<Q, T>(
  parse: (params: URLSearchParams) => ApiQueryResult<Q>,
  load: (query: Q) => Promise<T>,
) {
  return async function GET(request: NextRequest) {
    const query = parse(request.nextUrl.searchParams);
    if (!query.ok) {
      return NextResponse.json({ error: query.error }, { status: 400 });
    }
    return NextResponse.json(await load(query.value));
  };
}

export function historyRoute<T>(load: (query: HistoryQuery) => Promise<T>) {
  return queryRoute(parseHistoryQuery, load);
}
