import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

export const AUTH_COOKIE_NAME = "ot_mon_session";
export const BASIC_AUTH_CHALLENGE = 'Basic realm="ot-mon", charset="UTF-8"';
/** Authentication responses must never be served from a cache. */
export const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

const SESSION_VERSION = "v1";
const DEFAULT_SESSION_TTL_SECONDS = 12 * 60 * 60;
const MIN_SESSION_TTL_SECONDS = 5 * 60;
const MAX_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_CLOCK_SKEW_SECONDS = 60;
const MAX_BASIC_HEADER_LENGTH = 4096;
const REPLACEMENT_PREFIX = "replace-with-";

interface AuthEnvironment {
  readonly NODE_ENV?: string;
  readonly WEB_AUTH_USERNAME?: string;
  readonly WEB_AUTH_PASSWORD?: string;
  readonly WEB_AUTH_SECRET?: string;
  readonly WEB_AUTH_SESSION_TTL_SECONDS?: string;
  readonly [key: string]: string | undefined;
}

export interface WebAuthConfig {
  username: string;
  password: string;
  secret: string;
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

function checkByteLength(name: string, value: string, min: number, max: number) {
  const length = Buffer.byteLength(value, "utf8");
  if (length < min) {
    throw new WebAuthConfigurationError(
      `${name} must contain at least ${min} bytes`,
    );
  }
  if (length > max) {
    throw new WebAuthConfigurationError(`${name} cannot exceed ${max} bytes`);
  }
}

export function readWebAuthConfig(
  environment: AuthEnvironment = process.env,
): WebAuthConfig | null {
  const username = environment.WEB_AUTH_USERNAME;
  const password = environment.WEB_AUTH_PASSWORD;
  const secret = environment.WEB_AUTH_SECRET;
  const sessionTtl = environment.WEB_AUTH_SESSION_TTL_SECONDS;

  if (!username && !password && !secret && !sessionTtl) {
    if (environment.NODE_ENV === "production") {
      throw new WebAuthConfigurationError(
        "Web authentication credentials are required in production",
      );
    }
    return null;
  }

  if (!username || !password || !secret) {
    throw new WebAuthConfigurationError(
      "WEB_AUTH_USERNAME, WEB_AUTH_PASSWORD, and WEB_AUTH_SECRET must be configured together",
    );
  }
  if (username !== username.trim()) {
    throw new WebAuthConfigurationError(
      "WEB_AUTH_USERNAME cannot start or end with whitespace",
    );
  }
  if (username.includes(":")) {
    throw new WebAuthConfigurationError(
      "WEB_AUTH_USERNAME cannot contain a colon",
    );
  }
  if (/\p{Cc}/u.test(username)) {
    throw new WebAuthConfigurationError(
      "WEB_AUTH_USERNAME cannot contain control characters",
    );
  }
  checkByteLength("WEB_AUTH_USERNAME", username, 1, 128);
  checkByteLength("WEB_AUTH_PASSWORD", password, 12, 1024);
  checkByteLength("WEB_AUTH_SECRET", secret, 32, 4096);
  if (
    password.startsWith(REPLACEMENT_PREFIX) ||
    secret.startsWith(REPLACEMENT_PREFIX)
  ) {
    throw new WebAuthConfigurationError(
      "example Web authentication values must be replaced",
    );
  }
  if (password === secret) {
    throw new WebAuthConfigurationError(
      "WEB_AUTH_PASSWORD and WEB_AUTH_SECRET must be different",
    );
  }

  return {
    username,
    password,
    secret,
    sessionTtlSeconds: parseSessionTtl(sessionTtl),
  };
}

function constantTimeTextEqual(actual: string, expected: string): boolean {
  const actualDigest = createHash("sha256").update(actual, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

export function credentialsAreValid(
  username: string,
  password: string,
  config: WebAuthConfig,
): boolean {
  // Evaluate both comparisons so a wrong username does not skip password work.
  const usernameMatches = constantTimeTextEqual(username, config.username);
  const passwordMatches = constantTimeTextEqual(password, config.password);
  return usernameMatches && passwordMatches;
}

export function parseBasicAuthorization(
  authorization: string | null,
): { username: string; password: string } | null {
  if (!authorization || authorization.length > MAX_BASIC_HEADER_LENGTH) {
    return null;
  }

  const match = authorization.match(/^Basic\s+([A-Za-z0-9+/]+={0,2})$/i);
  if (!match) return null;

  const encoded = match[1];
  if (encoded.length % 4 === 1) return null;

  let decoded: string;
  try {
    const bytes = Buffer.from(encoded, "base64");
    const canonicalInput = encoded.replace(/=+$/, "");
    if (bytes.toString("base64").replace(/=+$/, "") !== canonicalInput) {
      return null;
    }
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }

  const separator = decoded.indexOf(":");
  if (separator < 0) return null;

  return {
    username: decoded.slice(0, separator),
    password: decoded.slice(separator + 1),
  };
}

export function basicAuthorizationIsValid(
  authorization: string | null,
  config: WebAuthConfig,
): boolean {
  const credentials = parseBasicAuthorization(authorization);
  if (!credentials) return false;
  return credentialsAreValid(credentials.username, credentials.password, config);
}

/**
 * Decides whether the browser reached this server over TLS, so the session
 * cookie only claims `Secure` when the browser will accept it. A `Secure`
 * cookie handed out over plain HTTP - the LAN origin, which is not a trusted
 * origin - is silently discarded, and the sign-in lands back on the login page.
 */
export function connectionUsesHttps(
  requestProtocol: string,
  forwardedProtocol: string | null,
): boolean {
  const forwarded = forwardedProtocol?.split(",", 1)[0].trim().toLowerCase();
  return requestProtocol.toLowerCase() === "https:" || forwarded === "https";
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

function sessionSignature(
  payload: string,
  config: WebAuthConfig,
): Buffer {
  return createHmac("sha256", config.secret)
    .update(payload, "utf8")
    .update("\0", "utf8")
    .update(config.username, "utf8")
    .update("\0", "utf8")
    .update(config.password, "utf8")
    .digest();
}

export function createSessionToken(
  config: WebAuthConfig,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const expiresAt = nowSeconds + config.sessionTtlSeconds;
  const payload = sessionPayload(expiresAt);
  const signature = sessionSignature(payload, config).toString("base64url");
  return `${payload}.${signature}`;
}

export function sessionTokenIsValid(
  token: string | undefined,
  config: WebAuthConfig,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!token || token.length > 256) return false;

  const [version, rawExpiresAt, rawSignature, extra] = token.split(".");
  if (
    extra !== undefined ||
    version !== SESSION_VERSION ||
    !/^\d+$/.test(rawExpiresAt ?? "") ||
    !rawSignature ||
    !/^[A-Za-z0-9_-]{43}$/.test(rawSignature)
  ) {
    return false;
  }

  const expiresAt = Number(rawExpiresAt);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= nowSeconds ||
    expiresAt >
      nowSeconds + config.sessionTtlSeconds + SESSION_CLOCK_SKEW_SECONDS
  ) {
    return false;
  }

  let suppliedSignature: Buffer;
  try {
    suppliedSignature = Buffer.from(rawSignature, "base64url");
  } catch {
    return false;
  }

  const expectedSignature = sessionSignature(
    sessionPayload(expiresAt),
    config,
  );
  return (
    suppliedSignature.length === expectedSignature.length &&
    timingSafeEqual(suppliedSignature, expectedSignature)
  );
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
    const url = new URL(value, "http://ot-mon.local");
    if (
      url.origin !== "http://ot-mon.local" ||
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
