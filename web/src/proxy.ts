import { type NextRequest, NextResponse } from "next/server";
import {
  readInternalAccessConfig,
  requestIsFromInternalNetwork,
} from "@/lib/trusted-network";
import {
  AUTH_COOKIE_NAME,
  BASIC_AUTH_CHALLENGE,
  basicAuthorizationIsValid,
  NO_STORE_HEADERS,
  readWebAuthConfig,
  sessionTokenIsValid,
  WebAuthConfigurationError,
} from "@/lib/web-auth";

const MANAGE_REFERRER_PATTERN = /^\/manage\/([^/]+)(?:\/|$)/;
const PUBLIC_AUTH_PATHS = new Set([
  "/auth",
  "/api/auth/login",
  "/api/auth/logout",
]);

function isPublicAsset(pathname: string): boolean {
  return pathname.startsWith("/_next/static/") || pathname === "/icon.svg";
}

function authenticationRequired(request: NextRequest): NextResponse {
  const commonHeaders = {
    ...NO_STORE_HEADERS,
    vary: "Authorization, Cookie",
  };
  const acceptsHtml = request.headers.get("accept")?.includes("text/html");

  if (!request.nextUrl.pathname.startsWith("/api/") && acceptsHtml) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/auth";
    loginUrl.search = "";
    loginUrl.searchParams.set(
      "next",
      `${request.nextUrl.pathname}${request.nextUrl.search}`,
    );
    return NextResponse.redirect(loginUrl, { headers: commonHeaders });
  }

  return NextResponse.json(
    { error: "authentication required" },
    {
      status: 401,
      headers: {
        ...commonHeaders,
        "www-authenticate": BASIC_AUTH_CHALLENGE,
      },
    },
  );
}

function authenticationMisconfigured(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "web authentication is misconfigured" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  return new NextResponse("Web authentication is misconfigured", {
    status: 503,
    headers: {
      ...NO_STORE_HEADERS,
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

function checkAuthentication(request: NextRequest): NextResponse | null {
  try {
    const authConfig = readWebAuthConfig();
    if (!authConfig) return null;
    const authorized =
      requestIsFromInternalNetwork(
        request.headers,
        readInternalAccessConfig(),
      ) ||
      basicAuthorizationIsValid(
        request.headers.get("authorization"),
        authConfig,
      ) ||
      sessionTokenIsValid(
        request.cookies.get(AUTH_COOKIE_NAME)?.value,
        authConfig,
      );
    return authorized ? null : authenticationRequired(request);
  } catch (error) {
    if (error instanceof WebAuthConfigurationError) {
      return authenticationMisconfigured(request);
    }
    throw error;
  }
}

function manageRefererDevice(request: NextRequest): string | null {
  const referer = request.headers.get("referer");
  if (!referer) return null;

  try {
    const refererUrl = new URL(referer);
    if (refererUrl.origin !== request.nextUrl.origin) return null;
    return refererUrl.pathname.match(MANAGE_REFERRER_PATTERN)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  if (PUBLIC_AUTH_PATHS.has(pathname)) return NextResponse.next();

  if (!isPublicAsset(pathname)) {
    const denied = checkAuthentication(request);
    if (denied) return denied;
  }

  if (
    pathname.startsWith("/manage/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/api/")
  ) {
    return NextResponse.next();
  }

  const deviceIp = manageRefererDevice(request);
  if (!deviceIp) return NextResponse.next();

  const rewrittenUrl = request.nextUrl.clone();
  rewrittenUrl.pathname = `/manage/${deviceIp}${pathname}`;
  return NextResponse.rewrite(rewrittenUrl);
}
