import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

export const AUTH_COOKIE_NAME = "ot_mon_session";
export const BEARER_AUTH_CHALLENGE = 'Bearer realm="ot-mon"';
/** Authentication responses must never be served from a cache. */
export const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

const MIN_API_TOKEN_BYTES = 32;
const MAX_API_TOKEN_BYTES = 4096;
const BEARER_TOKEN_PATTERN = /^[A-Za-z0-9._~+/-]+=*$/;
const SESSION_VERSION = "v2";
const SESSION_KEY_INFO = `ot-mon/web/session-signing/${SESSION_VERSION}`;
const SESSION_TOKEN_PATTERN = new RegExp(
  `^${SESSION_VERSION}\\.([1-9]\\d*)\\.([A-Za-z0-9_-]{43})$`,
);
const DEFAULT_SESSION_TTL_SECONDS = 12 * 60 * 60;
const MIN_SESSION_TTL_SECONDS = 5 * 60;
const MAX_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_CLOCK_SKEW_SECONDS = 60;
const INTERNAL_ORIGIN = "http://ot-mon.local";

interface AuthEnvironment {
  readonly WEB_API_TOKEN?: string;
  readonly WEB_AUTH_SESSION_TTL_SECONDS?: string;
  readonly [key: string]: string | undefined;
}

export interface WebAuthConfig {
  apiToken: string;
  sessionTtlSeconds: number;
}

export class WebAuthConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebAuthConfigurationError";
  }
}

function parseSessionTtl(rawValue: string | undefined): number {
  if (!rawValue) return DEFAULT_SESSION_TTL_SECONDS;

  if (!/^\d+$/.test(rawValue)) {
    throw new WebAuthConfigurationError(
      "WEB_AUTH_SESSION_TTL_SECONDS must be an integer",
    );
  }

  const value = Number(rawValue);
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_SESSION_TTL_SECONDS ||
    value > MAX_SESSION_TTL_SECONDS
  ) {
    throw new WebAuthConfigurationError(
      `WEB_AUTH_SESSION_TTL_SECONDS must be between ${MIN_SESSION_TTL_SECONDS} and ${MAX_SESSION_TTL_SECONDS}`,
    );
  }

  return value;
}

function hasApiTokenFormat(token: string): boolean {
  // The Bearer alphabet is ASCII, so every accepted character is one byte.
  return (
    token.length >= MIN_API_TOKEN_BYTES &&
    token.length <= MAX_API_TOKEN_BYTES &&
    BEARER_TOKEN_PATTERN.test(token)
  );
}

export function readWebAuthConfig(
  environment: AuthEnvironment = process.env,
): WebAuthConfig {
  const apiToken = environment.WEB_API_TOKEN;
  if (!apiToken) {
    throw new WebAuthConfigurationError("WEB_API_TOKEN is required");
  }
  if (/^replace-with-/i.test(apiToken)) {
    throw new WebAuthConfigurationError(
      "The example WEB_API_TOKEN must be replaced",
    );
  }
  if (!hasApiTokenFormat(apiToken)) {
    throw new WebAuthConfigurationError(
      `WEB_API_TOKEN must be an ASCII Bearer token of ${MIN_API_TOKEN_BYTES} to ${MAX_API_TOKEN_BYTES} bytes`,
    );
  }

  return {
    apiToken,
    sessionTtlSeconds: parseSessionTtl(
      environment.WEB_AUTH_SESSION_TTL_SECONDS,
    ),
  };
}

export function apiTokenIsValid(token: string, config: WebAuthConfig): boolean {
  if (!hasApiTokenFormat(token)) return false;

  // Compare fixed-size digests even when the token lengths differ.
  const supplied = createHash("sha256").update(token).digest();
  const expected = createHash("sha256").update(config.apiToken).digest();
  return timingSafeEqual(supplied, expected);
}

export function bearerAuthorizationIsValid(
  authorization: string | null,
  config: WebAuthConfig,
): boolean {
  const match = authorization?.match(/^Bearer +(\S+)$/i);
  return !!match && apiTokenIsValid(match[1], config);
}

/** The ingress sets the browser-facing protocol when it terminates TLS. */
export function connectionUsesHttps(
  requestProtocol: string,
  forwardedProtocol: string | null,
): boolean {
  const forwarded = forwardedProtocol?.split(",", 1)[0].trim().toLowerCase();
  return requestProtocol.toLowerCase() === "https:" || forwarded === "https";
}

// Self-hosted Next.js can construct nextUrl with the internal listening
// address. The ingress preserves Host and sets the browser-facing protocol.
export function matchesRequestOrigin(request: NextRequest, origin: string) {
  const https = connectionUsesHttps(
    request.nextUrl.protocol,
    request.headers.get("x-forwarded-proto"),
  );
  const host = request.headers.get("host") ?? request.nextUrl.host;
  return origin === `${https ? "https" : "http"}://${host}`;
}

/** Non-browser clients may send neither Fetch Metadata nor Origin. */
export function browserWriteIsCrossOrigin(request: NextRequest): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return true;
  const origin = request.headers.get("origin");
  return origin !== null && !matchesRequestOrigin(request, origin);
}

/**
 * The session cookie with the attributes that issuing and clearing it share.
 * Keeping them in one place stops the two from drifting apart; a clearing
 * cookie with a different path, for example, would leave the session behind.
 */
export function sessionCookie(
  request: Pick<NextRequest, "nextUrl" | "headers">,
  value: string,
  maxAge: number,
) {
  return {
    name: AUTH_COOKIE_NAME,
    value,
    httpOnly: true,
    secure: connectionUsesHttps(
      request.nextUrl.protocol,
      request.headers.get("x-forwarded-proto"),
    ),
    sameSite: "lax",
    path: "/",
    maxAge,
  } as const;
}

function sessionPayload(expiresAt: number): string {
  return `${SESSION_VERSION}.${expiresAt}`;
}

function sessionSignature(payload: string, config: WebAuthConfig): string {
  const key = hkdfSync("sha256", config.apiToken, "", SESSION_KEY_INFO, 32);
  return createHmac("sha256", Buffer.from(key))
    .update(payload)
    .digest("base64url");
}

export function createSessionToken(
  config: WebAuthConfig,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const expiresAt = nowSeconds + config.sessionTtlSeconds;
  const payload = sessionPayload(expiresAt);
  const signature = sessionSignature(payload, config);
  return `${payload}.${signature}`;
}

export function sessionTokenIsValid(
  token: string | undefined,
  config: WebAuthConfig,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!token || token.length > 256) return false;

  const match = token.match(SESSION_TOKEN_PATTERN);
  if (!match) return false;

  const expiresAt = Number(match[1]);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= nowSeconds ||
    expiresAt >
      nowSeconds + config.sessionTtlSeconds + SESSION_CLOCK_SKEW_SECONDS
  ) {
    return false;
  }

  // Compare the canonical 43-byte base64url strings exactly as sent.
  const expected = sessionSignature(sessionPayload(expiresAt), config);
  return timingSafeEqual(Buffer.from(match[2]), Buffer.from(expected));
}

export function sanitizeNextPath(value: string | undefined): string {
  if (
    !value ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return "/";
  }

  try {
    const url = new URL(value, INTERNAL_ORIGIN);
    if (
      url.origin !== INTERNAL_ORIGIN ||
      url.pathname.startsWith("//") ||
      url.pathname === "/auth" ||
      url.pathname.startsWith("/auth/")
    ) {
      return "/";
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}
