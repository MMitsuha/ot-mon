import { type NextRequest, NextResponse } from "next/server";
import {
  readInternalAccessConfig,
  requestIsFromInternalNetwork,
} from "@/lib/trusted-network";
import {
  AUTH_COOKIE_NAME,
  BASIC_AUTH_CHALLENGE,
  basicAuthorizationIsValid,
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
  return (
    pathname.startsWith("/_next/static/") || pathname === "/favicon.ico"
  );
}

function authenticationRequired(request: NextRequest): NextResponse {
  const commonHeaders = {
    "cache-control": "no-store",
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
  const headers = { "cache-control": "no-store" };
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "web authentication is misconfigured" },
      { status: 503, headers },
    );
  }
  return new NextResponse("Web authentication is misconfigured", {
    status: 503,
    headers: {
      ...headers,
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

function extractManagedDevice(pathname: string): string | null {
  const match = pathname.match(MANAGE_REFERRER_PATTERN);
  return match?.[1] ?? null;
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (!isPublicAsset(pathname) && !PUBLIC_AUTH_PATHS.has(pathname)) {
    try {
      const authConfig = readWebAuthConfig();
      if (
        authConfig &&
        !requestIsFromInternalNetwork(
          request.headers,
          readInternalAccessConfig(),
        ) &&
        !basicAuthorizationIsValid(
          request.headers.get("authorization"),
          authConfig,
        ) &&
        !sessionTokenIsValid(
          request.cookies.get(AUTH_COOKIE_NAME)?.value,
          authConfig,
        )
      ) {
        return authenticationRequired(request);
      }
    } catch (error) {
      if (error instanceof WebAuthConfigurationError) {
        return authenticationMisconfigured(request);
      }
      throw error;
    }
  }

  if (
    PUBLIC_AUTH_PATHS.has(pathname) ||
    pathname.startsWith("/manage/") ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/api/")
  ) {
    return NextResponse.next();
  }

  const referer = request.headers.get("referer");
  if (!referer) {
    return NextResponse.next();
  }

  let refererUrl: URL;
  try {
    refererUrl = new URL(referer);
  } catch {
    return NextResponse.next();
  }

  if (refererUrl.origin !== request.nextUrl.origin) {
    return NextResponse.next();
  }

  const deviceIp = extractManagedDevice(refererUrl.pathname);
  if (!deviceIp) {
    return NextResponse.next();
  }

  const rewrittenUrl = request.nextUrl.clone();
  rewrittenUrl.pathname = `/manage/${deviceIp}${pathname}`;

  return NextResponse.rewrite(rewrittenUrl);
}
