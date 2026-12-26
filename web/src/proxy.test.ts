import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { AUTH_COOKIE_NAME } from "@/lib/web-auth";
import { proxy } from "@/proxy";

const AUTH_ENVIRONMENT_KEYS = [
  "WEB_API_TOKEN",
  "WEB_AUTH_SESSION_TTL_SECONDS",
  "WEB_AUTH_TRUSTED_PROXIES",
  "WEB_AUTH_LAN_BYPASS",
  "WEB_AUTH_USERNAME",
  "WEB_AUTH_PASSWORD",
  "WEB_AUTH_SECRET",
] as const;
const originalEnvironment = new Map(
  AUTH_ENVIRONMENT_KEYS.map((key) => [key, process.env[key]]),
);
const token = "fixture-for-ot-mon-web-token-tests";
const origin = "https://monitor.example";
const device = "/manage/192.0.2.8:8123";
const lan = { "x-forwarded-for": "192.168.1.20" };

beforeEach(() => {
  for (const key of AUTH_ENVIRONMENT_KEYS) delete process.env[key];
  process.env.WEB_API_TOKEN = token;
});

afterEach(() => {
  for (const key of AUTH_ENVIRONMENT_KEYS) {
    const value = originalEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function request(
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
) {
  return proxy(new NextRequest(origin + path, { method, headers }));
}

function submitLogin(body: unknown, headers: Record<string, string> = {}) {
  return login(
    new NextRequest(origin + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

function expectAllowed(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(response.headers.get("set-cookie")).toBeNull();
}

describe("LAN always has full Web access", () => {
  test.each(["192.168.0.14", "192.168.1.2", "192.168.5.20", "192.168.201.31"])(
    "allows dashboard, API and device reads and writes from %s without a server token",
    (ip) => {
      delete process.env.WEB_API_TOKEN;
      const headers = { "x-forwarded-for": ip };
      expectAllowed(request("/", headers));
      expectAllowed(request("/api/devices", headers));
      expectAllowed(request(device, headers));
      expectAllowed(request(device + "/save", headers, "POST"));
    },
  );

  test("ignores legacy settings and invalid external credentials on the LAN", () => {
    process.env.WEB_AUTH_LAN_BYPASS = "off";
    process.env.WEB_API_TOKEN = "too-short";
    process.env.WEB_AUTH_SESSION_TTL_SECONDS = "bad";
    const headers = {
      ...lan,
      authorization: "Bearer incorrect",
      cookie: `${AUTH_COOKIE_NAME}=expired`,
    };
    expectAllowed(request("/api/devices", headers));
    expectAllowed(request(device, headers, "PUT"));
    expect(request("/api/devices").status).toBe(503);
  });

  test("LAN use never creates a portable login session", async () => {
    expectAllowed(request("/", lan));
    const response = await submitLogin({}, lan);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(request("/api/devices").status).toBe(401);
  });

  test("opening a login link on the LAN goes straight to its local destination", () => {
    delete process.env.WEB_API_TOKEN;
    const response = request("/auth?next=%2F%3Frange%3D1h", {
      ...lan,
      accept: "text/html",
    });
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "", origin).href).toBe(
      origin + "/?range=1h",
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  test("retains management access after token rotation", () => {
    const headers = { ...lan, authorization: `Bearer ${token}` };
    process.env.WEB_API_TOKEN = "another-valid-token-for-a-test-fixture";
    expectAllowed(request(device, headers, "PATCH"));
    expect(
      request(device, { authorization: headers.authorization }).status,
    ).toBe(401);
  });

  test("treats external, ambiguous, and tunnel origins as non-LAN", () => {
    for (const forwarded of [
      "192.168.99.4",
      "192.168.1.20, 203.0.113.9",
      "172.18.0.1",
      "127.0.0.1",
    ]) {
      expect(
        request("/api/devices", { "x-forwarded-for": forwarded }).status,
      ).toBe(401);
    }
    expect(
      request(device, { ...lan, "cf-connecting-ip": "203.0.113.9" }).status,
    ).toBe(401);
  });

  test("fails closed when the trusted proxy configuration is unusable", () => {
    process.env.WEB_AUTH_TRUSTED_PROXIES = "192.168.1.0/33";
    expect(request("/api/devices", lan).status).toBe(503);
  });
});

describe("non-LAN access", () => {
  test("a missing token disables remote pages, login and API even in development", async () => {
    delete process.env.WEB_API_TOKEN;
    expect(request("/", { accept: "text/html" }).status).toBe(503);
    expect(request("/api/devices").status).toBe(503);
    expect(request(device).status).toBe(503);
    const response = await submitLogin({ token });
    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  test("redirects a browser navigation to login with a local return path", () => {
    const path = device + "?tab=wan";
    const response = request(path, {
      accept: "text/html,application/xhtml+xml",
    });
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "", origin);
    expect(location.origin).toBe(origin);
    expect(location.pathname).toBe("/auth");
    expect(location.searchParams.get("next")).toBe(path);
    expect(response.headers.get("www-authenticate")).toBeNull();
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  test("does not redirect HTML fetches made by a managed page to the login form", () => {
    const response = request(device, {
      accept: "text/html",
      "sec-fetch-mode": "cors",
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
  });

  test("returns a Bearer challenge for APIs and never redirects unauthenticated writes", async () => {
    for (const [method, path] of [
      ["GET", "/api/devices"],
      ["POST", device + "/save"],
      ["DELETE", device],
      ["PUT", "/v1.0/status"],
    ]) {
      const response = request(path, { accept: "text/html" }, method);
      expect(response.status).toBe(401);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("www-authenticate")).toBe(
        'Bearer realm="ot-mon"',
      );
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({
        error: "authentication required",
      });
    }
  });

  test("accepts the same Bearer token for dashboard, API and management writes", () => {
    const headers = { authorization: `Bearer ${token}` };
    expectAllowed(request("/", headers));
    expectAllowed(request("/api/devices", headers));
    expectAllowed(request(device, headers, "POST"));
  });

  test("rejects legacy credentials, URL tokens and invalid Bearer headers", () => {
    process.env.WEB_AUTH_USERNAME = "operator";
    process.env.WEB_AUTH_PASSWORD = "old-test-password";
    process.env.WEB_AUTH_SECRET = "legacy-signing-secret-for-this-test";
    const basic = Buffer.from("operator:old-test-password").toString("base64");
    expect(request(device, { authorization: `Basic ${basic}` }).status).toBe(
      401,
    );
    expect(request(device, { authorization: "Bearer wrong" }).status).toBe(401);
    expect(request(`/api/devices?token=${token}`).status).toBe(401);
    delete process.env.WEB_API_TOKEN;
    expect(request("/", { authorization: `Basic ${basic}` }).status).toBe(503);
  });

  test("login resources remain public and never become management rewrites", () => {
    delete process.env.WEB_API_TOKEN;
    const headers = { referer: origin + device + "/" };
    for (const path of [
      "/auth",
      "/api/auth/login",
      "/api/auth/logout",
      "/_next/static/chunks/login.js",
      "/icon.svg",
    ]) {
      const response = request(path, headers);
      expectAllowed(response);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    }
    expect(request("/_next/data/private.json").status).toBe(503);
  });
});

describe("browser login", () => {
  test("a remote login issues a signed HTTPS cookie accepted across all Web features", async () => {
    const response = await submitLogin({ token });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get("cache-control")).toContain("no-store");
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("ot_mon_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=lax");
    expect(setCookie).toContain("Max-Age=43200");
    expect(setCookie).not.toContain(token);

    const cookie = setCookie.split(";")[0];
    expectAllowed(request("/", { cookie }));
    expectAllowed(request("/api/devices", { cookie }));
    expectAllowed(request(device, { cookie }, "PUT"));
    process.env.WEB_API_TOKEN = "another-valid-token-for-a-test-fixture";
    expect(request("/api/devices", { cookie }).status).toBe(401);
    expectAllowed(request("/api/devices", { ...lan, cookie }));
  });

  test("honours a custom lifetime and HTTPS at the reverse proxy", async () => {
    process.env.WEB_AUTH_SESSION_TTL_SECONDS = "900";
    const response = await login(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({ token }),
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("Secure");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=900");
  });

  test("rejects legacy, absent and incorrect token submissions without setting cookies", async () => {
    for (const body of [
      { username: "operator", password: token },
      { token: token + "x" },
      { token: 42 },
      {},
    ]) {
      const response = await submitLogin(body);
      expect(response.status).toBe(401);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    expect((await submitLogin(null)).status).toBe(400);
  });

  test("clears only the browser cookie on logout", () => {
    const response = logout(
      new NextRequest(origin + "/api/auth/logout", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/auth");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(response.headers.get("set-cookie")).toContain("Secure");
    expectAllowed(request("/", lan));
  });

  test("rejects cross-site login and logout submissions", async () => {
    const headers = { "sec-fetch-site": "cross-site" };
    const signIn = await submitLogin({ token }, headers);
    const signOut = logout(
      new NextRequest(origin + "/api/auth/logout", { method: "POST", headers }),
    );
    for (const response of [signIn, signOut]) {
      expect(response.status).toBe(403);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("device management", () => {
  const referer = origin + device + "/index.html";
  test("checks authentication before rewriting same-origin assets", () => {
    const path = "/v1.0/status?full=1";
    const denied = request(path, { referer });
    expect(denied.status).toBe(401);
    expect(denied.headers.get("x-middleware-rewrite")).toBeNull();
    for (const auth of [lan, { authorization: `Bearer ${token}` }]) {
      const response = request(path, { referer, ...auth });
      expect(response.headers.get("x-middleware-rewrite")).toBe(
        origin + device + path,
      );
    }
  });

  test("ignores cross-origin and malformed referers", () => {
    for (const value of [
      "https://other.example/manage/10.0.0.1/",
      "not-a-url",
    ]) {
      const response = request("/v1.0/status", { ...lan, referer: value });
      expectAllowed(response);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    }
  });

  test("guards browser writes on direct and rewritten management routes", () => {
    const crossOriginHeaders: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { origin: "https://other.example" },
    ];
    for (const path of [device + "/save", "/v1.0/save"]) {
      for (const headers of crossOriginHeaders) {
        const response = request(path, { ...lan, ...headers, referer }, "POST");
        expect(response.status).toBe(403);
        expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      }
    }
    expectAllowed(request(device + "/save", { ...lan, origin }, "POST"));
  });

  test("uses the browser's origin behind an HTTPS reverse proxy", () => {
    const headers = {
      ...lan,
      origin,
      referer,
      host: "monitor.example",
      "x-forwarded-proto": "https",
      "sec-fetch-site": "same-origin",
    };
    const response = proxy(
      new NextRequest("http://localhost:3000/v1.0/save", {
        method: "POST",
        headers,
      }),
    );
    const destination = new URL(
      response.headers.get("x-middleware-rewrite") ?? "",
    );
    expect(destination.pathname).toBe(device + "/v1.0/save");
    expect(
      request(device, { ...headers, origin: "https://other.example" }, "POST")
        .status,
    ).toBe(403);
  });
});
