import { type NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME, connectionUsesHttps } from "@/lib/web-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest): NextResponse {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json(
      { error: "cross-site logout is not allowed" },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  const response = new NextResponse(null, {
    status: 303,
    headers: {
      "cache-control": "no-store",
      location: "/auth",
    },
  });
  response.cookies.set({
    name: AUTH_COOKIE_NAME,
    value: "",
    httpOnly: true,
    secure: connectionUsesHttps(
      request.nextUrl.protocol,
      request.headers.get("x-forwarded-proto"),
    ),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
