import { type NextRequest, NextResponse } from "next/server";
import {
  getMessages,
  LOCALE_COOKIE_NAME,
  resolveLocale,
} from "@/lib/i18n";
import {
  apiTokenIsValid,
  browserWriteIsCrossOrigin,
  createSessionToken,
  NO_STORE_HEADERS,
  readWebAuthConfig,
  sessionCookie,
  WebAuthConfigurationError,
} from "@/lib/web-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json(
    { error: message },
    { status, headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const locale = resolveLocale(
    request.cookies.get(LOCALE_COOKIE_NAME)?.value,
    request.headers.get("accept-language"),
  );
  const { apiErrors } = getMessages(locale).auth;

  if (browserWriteIsCrossOrigin(request)) {
    return jsonError(apiErrors.crossSite, 403);
  }

  let config;
  try {
    config = readWebAuthConfig();
  } catch (error) {
    if (error instanceof WebAuthConfigurationError) {
      return jsonError(apiErrors.misconfigured, 503);
    }
    throw error;
  }

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonError(apiErrors.invalidFormat, 400);
  }

  const { token } = body as Record<string, unknown>;
  if (typeof token !== "string" || !apiTokenIsValid(token, config)) {
    return jsonError(apiErrors.invalidToken, 401);
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: NO_STORE_HEADERS },
  );
  response.cookies.set({
    ...sessionCookie(
      request,
      createSessionToken(config),
      config.sessionTtlSeconds,
    ),
    priority: "high",
  });
  return response;
}
