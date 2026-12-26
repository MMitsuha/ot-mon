import { type NextRequest, NextResponse } from "next/server";
import {
  browserWriteIsCrossOrigin,
  NO_STORE_HEADERS,
  sessionCookie,
} from "@/lib/web-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest): NextResponse {
  if (browserWriteIsCrossOrigin(request)) {
    return NextResponse.json(
      { error: "cross-site logout is not allowed" },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const response = new NextResponse(null, {
    status: 303,
    headers: {
      ...NO_STORE_HEADERS,
      location: "/auth",
    },
  });
  response.cookies.set(sessionCookie(request, "", 0));
  return response;
}
