import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import {
  apiTokenIsValid,
  AUTH_COOKIE_NAME,
  BEARER_AUTH_CHALLENGE,
  bearerAuthorizationIsValid,
  connectionUsesHttps,
  createSessionToken,
  readWebAuthConfig,
  sanitizeNextPath,
  sessionCookie,
  sessionTokenIsValid,
  WebAuthConfigurationError,
  type WebAuthConfig,
} from "@/lib/web-auth";

const API_TOKEN = "0123456789abcdefABCDEF._~+/-xyz1";
const CONFIG: WebAuthConfig = { apiToken: API_TOKEN, sessionTtlSeconds: 3600 };

describe("web auth configuration", () => {
  test("requires a token in every environment", () => {
    for (const env of [
      {},
      { NODE_ENV: "development" },
      { NODE_ENV: "production" },
      { WEB_AUTH_SESSION_TTL_SECONDS: "3600" },
      { WEB_API_TOKEN: "" },
    ]) {
      expect(() => readWebAuthConfig(env)).toThrow(WebAuthConfigurationError);
    }
  });

  test("accepts a 32-byte token and defaults to a 12-hour session", () => {
    expect(readWebAuthConfig({ WEB_API_TOKEN: API_TOKEN })).toEqual({
      apiToken: API_TOKEN,
      sessionTtlSeconds: 43_200,
    });
  });

  test("rejects placeholders, invalid lengths and malformed Bearer tokens", () => {
    for (const token of [
      "replace-with-output-of-openssl-rand-base64-32",
      "a".repeat(31),
      "a".repeat(4097),
      "=".repeat(32),
      ` ${API_TOKEN}`,
      `${API_TOKEN} `,
      `${API_TOKEN} x`,
      `${API_TOKEN}\n`,
      `${API_TOKEN}\t`,
      `${API_TOKEN}é`,
      `${API_TOKEN}:`,
      `${API_TOKEN}=x`,
    ]) {
      expect(() => readWebAuthConfig({ WEB_API_TOKEN: token })).toThrow(
        WebAuthConfigurationError,
      );
    }
  });

  test("accepts only integer TTLs from 5 minutes through 7 days", () => {
    const withTtl = (ttl: string) =>
      readWebAuthConfig({
        WEB_API_TOKEN: API_TOKEN,
        WEB_AUTH_SESSION_TTL_SECONDS: ttl,
      });
    expect(withTtl("300").sessionTtlSeconds).toBe(300);
    expect(withTtl("604800").sessionTtlSeconds).toBe(604_800);
    for (const ttl of ["299", "604801", "300.5", "3e2", " 300", "abc"]) {
      expect(() => withTtl(ttl)).toThrow(WebAuthConfigurationError);
    }
  });
});

describe("shared token authentication", () => {
  test("requires an exact, case-sensitive token without trimming", () => {
    expect(apiTokenIsValid(API_TOKEN, CONFIG)).toBe(true);
    expect(apiTokenIsValid(API_TOKEN.toLowerCase(), CONFIG)).toBe(false);
    expect(apiTokenIsValid(`${API_TOKEN} `, CONFIG)).toBe(false);
    expect(apiTokenIsValid(`${API_TOKEN}x`, CONFIG)).toBe(false);
    expect(apiTokenIsValid("", CONFIG)).toBe(false);
  });

  test("accepts a case-insensitive Bearer scheme with ASCII spaces", () => {
    expect(BEARER_AUTH_CHALLENGE).toBe('Bearer realm="ot-mon"');
    expect(bearerAuthorizationIsValid(`Bearer ${API_TOKEN}`, CONFIG)).toBe(
      true,
    );
    expect(bearerAuthorizationIsValid(`bEaReR  ${API_TOKEN}`, CONFIG)).toBe(
      true,
    );
  });

  test("accepts 4096 bytes including literal trailing padding", () => {
    const token = "a".repeat(4094) + "==";
    const config = readWebAuthConfig({ WEB_API_TOKEN: token });
    expect(apiTokenIsValid(token, config)).toBe(true);
    expect(apiTokenIsValid(token.slice(0, -1), config)).toBe(false);
    expect(bearerAuthorizationIsValid(`Bearer ${token}`, config)).toBe(true);
    const session = createSessionToken(config, 1000);
    expect(sessionTokenIsValid(session, config, 1001)).toBe(true);
  });

  test("rejects missing, incorrect, malformed or combined credentials", () => {
    for (const header of [
      null,
      "",
      "Bearer ",
      API_TOKEN,
      `Basic ${API_TOKEN}`,
      `Bearer${API_TOKEN}`,
      `Bearer\t${API_TOKEN}`,
      ` Bearer ${API_TOKEN}`,
      `Bearer ${API_TOKEN.toLowerCase()}`,
      `Bearer ${API_TOKEN} `,
      `Bearer ${API_TOKEN}\n`,
      `Bearer ${API_TOKEN} extra`,
      `Bearer ${API_TOKEN}, Bearer ${API_TOKEN}`,
    ]) {
      expect(bearerAuthorizationIsValid(header, CONFIG)).toBe(false);
    }
  });
});

describe("signed auth sessions", () => {
  test("uses the application-specific v2 signing key", () => {
    // HMAC-SHA256 over "v2.4600" with the 32-byte HKDF-SHA256 key
    // derived from API_TOKEN, empty salt and info "ot-mon/web/session-signing/v2".
    expect(createSessionToken(CONFIG, 1000)).toBe(
      "v2.4600.ZkGKVP7wrutbr3tJD6PFN0MOZNVGOr6sZgUdCKlu2-w",
    );
  });

  test("issues a v2 session without the API token and expires it on time", () => {
    const token = createSessionToken(CONFIG, 1000);
    expect(token).toMatch(/^v2\.4600\.[A-Za-z0-9_-]{43}$/);
    expect(token).not.toContain(API_TOKEN);
    expect(sessionTokenIsValid(token, CONFIG, 4599)).toBe(true);
    expect(sessionTokenIsValid(token, CONFIG, 4600)).toBe(false);
  });

  test("rejects prior versions, altered payloads and invalid signatures", () => {
    const token = createSessionToken(CONFIG, 1000);
    for (const invalid of [
      undefined,
      API_TOKEN,
      token.replace("v2.", "v1."),
      token.replace(".4600.", ".4601."),
      token.replace(".4600.", ".04600."),
      "v2.4600." + "A".repeat(43),
      token.slice(0, -1) + "x",
      `${token}x`,
    ]) {
      expect(sessionTokenIsValid(invalid, CONFIG, 1001)).toBe(false);
    }
  });

  test("rotating the API token invalidates existing sessions", () => {
    const token = createSessionToken(CONFIG, 1000);
    const rotated = { ...CONFIG, apiToken: API_TOKEN.toLowerCase() };
    expect(sessionTokenIsValid(token, rotated, 1001)).toBe(false);
  });

  test("allows at most 60 seconds of forward clock skew", () => {
    const token = createSessionToken(CONFIG, 1060);
    expect(sessionTokenIsValid(token, CONFIG, 1000)).toBe(true);
    expect(sessionTokenIsValid(token, CONFIG, 999)).toBe(false);
  });
});

describe("session cookie transport", () => {
  test("recognises TLS from the request itself or the nearest proxy hop", () => {
    expect(connectionUsesHttps("https:", null)).toBe(true);
    expect(connectionUsesHttps("http:", "https")).toBe(true);
    expect(connectionUsesHttps("http:", "https, http")).toBe(true);
    expect(connectionUsesHttps("http:", " HTTPS ")).toBe(true);
  });

  test("reports plain HTTP so the cookie stays acceptable on a LAN origin", () => {
    expect(connectionUsesHttps("http:", null)).toBe(false);
    expect(connectionUsesHttps("http:", "http")).toBe(false);
    expect(connectionUsesHttps("http:", "http, https")).toBe(false);
  });

  test("builds the session cookie with its shared security attributes", () => {
    expect(
      sessionCookie(
        new NextRequest("https://monitor.example/api/auth/login"),
        "token",
        3600,
      ),
    ).toEqual({
      name: AUTH_COOKIE_NAME,
      value: "token",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 3600,
    });
  });

  test("marks the session cookie Secure only when TLS reached the client", () => {
    const plain = new NextRequest("http://localhost:3000/api/auth/logout");
    const proxied = new NextRequest("http://localhost:3000/api/auth/logout", {
      headers: { "x-forwarded-proto": "https" },
    });
    expect(sessionCookie(plain, "", 0).secure).toBe(false);
    expect(sessionCookie(proxied, "", 0).secure).toBe(true);
  });
});

describe("post-login destinations", () => {
  test("keeps safe same-origin paths", () => {
    expect(sanitizeNextPath("/manage/10.0.0.1?tab=wan#status")).toBe(
      "/manage/10.0.0.1?tab=wan#status",
    );
  });

  test("rejects external, malformed, and recursive login destinations", () => {
    expect(sanitizeNextPath("//evil.example/path")).toBe("/");
    expect(sanitizeNextPath("/some/..//other.example/path")).toBe("/");
    expect(sanitizeNextPath("/\\evil.example/path")).toBe("/");
    expect(sanitizeNextPath("https://evil.example/path")).toBe("/");
    expect(sanitizeNextPath("/auth")).toBe("/");
    expect(sanitizeNextPath("/auth/")).toBe("/");
  });
});
