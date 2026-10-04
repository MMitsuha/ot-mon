import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import {
  AUTH_COOKIE_NAME,
  basicAuthorizationIsValid,
  connectionUsesHttps,
  createSessionToken,
  credentialsAreValid,
  parseBasicAuthorization,
  readWebAuthConfig,
  sanitizeNextPath,
  sessionCookie,
  sessionTokenIsValid,
  WebAuthConfigurationError,
  type WebAuthConfig,
} from "@/lib/web-auth";

const CONFIG: WebAuthConfig = {
  username: "operator",
  password: "correct horse battery staple",
  secret: "a-secret-with-at-least-thirty-two-bytes",
  sessionTtlSeconds: 3600,
};

describe("web auth configuration", () => {
  test("keeps authentication disabled when every setting is absent", () => {
    expect(readWebAuthConfig({})).toBeNull();
  });

  test("requires authentication credentials in production", () => {
    expect(() => readWebAuthConfig({ NODE_ENV: "production" })).toThrow(
      "required in production",
    );
  });

  test("loads a complete configuration and its default session TTL", () => {
    expect(
      readWebAuthConfig({
        WEB_AUTH_USERNAME: CONFIG.username,
        WEB_AUTH_PASSWORD: CONFIG.password,
        WEB_AUTH_SECRET: CONFIG.secret,
      }),
    ).toEqual({ ...CONFIG, sessionTtlSeconds: 43_200 });
  });

  test("rejects partial or weak configurations", () => {
    expect(() =>
      readWebAuthConfig({ WEB_AUTH_USERNAME: "operator" }),
    ).toThrow(WebAuthConfigurationError);
    expect(() =>
      readWebAuthConfig({
        WEB_AUTH_USERNAME: "operator",
        WEB_AUTH_PASSWORD: "too-short",
        WEB_AUTH_SECRET: CONFIG.secret,
      }),
    ).toThrow("at least 12 bytes");
    expect(() =>
      readWebAuthConfig({
        WEB_AUTH_USERNAME: "operator",
        WEB_AUTH_PASSWORD: CONFIG.password,
        WEB_AUTH_SECRET: "too-short",
      }),
    ).toThrow("at least 32 bytes");
    expect(() =>
      readWebAuthConfig({
        WEB_AUTH_USERNAME: "operator",
        WEB_AUTH_PASSWORD: "same-value-with-at-least-thirty-two-bytes",
        WEB_AUTH_SECRET: "same-value-with-at-least-thirty-two-bytes",
      }),
    ).toThrow("must be different");
    expect(() =>
      readWebAuthConfig({
        WEB_AUTH_USERNAME: "operator",
        WEB_AUTH_PASSWORD: "replace-with-a-random-password",
        WEB_AUTH_SECRET: CONFIG.secret,
      }),
    ).toThrow("must be replaced");
  });
});

describe("Basic authentication", () => {
  test("parses UTF-8 credentials and keeps colons in the password", () => {
    const header = `Basic ${Buffer.from("操作员:pass:word").toString("base64")}`;
    expect(parseBasicAuthorization(header)).toEqual({
      username: "操作员",
      password: "pass:word",
    });
  });

  test("accepts only the configured credentials", () => {
    const validHeader = `Basic ${Buffer.from(
      `${CONFIG.username}:${CONFIG.password}`,
    ).toString("base64")}`;

    expect(basicAuthorizationIsValid(validHeader, CONFIG)).toBe(true);
    expect(
      credentialsAreValid(CONFIG.username, "incorrect password", CONFIG),
    ).toBe(false);
    expect(parseBasicAuthorization("Bearer token")).toBeNull();
    expect(parseBasicAuthorization("Basic !!!")).toBeNull();
  });
});

describe("signed auth sessions", () => {
  test("accepts an unexpired token", () => {
    const token = createSessionToken(CONFIG, 1000);
    expect(sessionTokenIsValid(token, CONFIG, 1001)).toBe(true);
  });

  test("rejects expired, tampered, and credential-invalidated tokens", () => {
    const token = createSessionToken(CONFIG, 1000);
    expect(sessionTokenIsValid(token, CONFIG, 4600)).toBe(false);
    expect(sessionTokenIsValid(`${token}x`, CONFIG, 1001)).toBe(false);
    expect(
      sessionTokenIsValid(
        token,
        { ...CONFIG, password: "a different valid password" },
        1001,
      ),
    ).toBe(false);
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
    const plain = new NextRequest("http://192.168.1.17:3001/api/auth/logout");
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
    expect(sanitizeNextPath("/\\evil.example/path")).toBe("/");
    expect(sanitizeNextPath("https://evil.example/path")).toBe("/");
    expect(sanitizeNextPath("/auth")).toBe("/");
    expect(sanitizeNextPath("/auth/")).toBe("/");
  });
});
