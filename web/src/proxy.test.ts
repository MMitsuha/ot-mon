import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { AUTH_COOKIE_NAME, BASIC_AUTH_CHALLENGE } from "@/lib/web-auth";
import { proxy } from "@/proxy";

const AUTH_ENVIRONMENT_KEYS = [
  "WEB_AUTH_USERNAME",
  "WEB_AUTH_PASSWORD",
  "WEB_AUTH_SECRET",
  "WEB_AUTH_SESSION_TTL_SECONDS",
  "WEB_AUTH_LAN_BYPASS",
  "WEB_AUTH_TRUSTED_PROXIES",
] as const;
const originalEnvironment = new Map(
  AUTH_ENVIRONMENT_KEYS.map((key) => [key, process.env[key]]),
);
const username = "operator";
const password = "correct horse battery staple";

function clearAuthEnvironment(): void {
  for (const key of AUTH_ENVIRONMENT_KEYS) delete process.env[key];
}

/** Lower-cased cookie attributes, so an opaque token cannot fake a match. */
function cookieAttributes(setCookie: string | null): string[] {
  return (setCookie ?? "")
    .split(";")
    .slice(1)
    .map((attribute) => attribute.trim().toLowerCase());
}

function enableAuth(): void {
  process.env.WEB_AUTH_USERNAME = username;
  process.env.WEB_AUTH_PASSWORD = password;
  process.env.WEB_AUTH_SECRET = "a-secret-with-at-least-thirty-two-bytes";
}

beforeEach(clearAuthEnvironment);

afterEach(() => {
  for (const key of AUTH_ENVIRONMENT_KEYS) {
    const value = originalEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("Web authentication boundary", () => {
  test("preserves the unauthenticated local-development mode", () => {
    const response = proxy(
      new NextRequest("http://localhost:3000/manage/10.0.0.1", {
        headers: { accept: "text/html" },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test("redirects an unauthenticated browser without triggering a native prompt", () => {
    enableAuth();
    const response = proxy(
      new NextRequest("https://monitor.example/manage/10.0.0.1?tab=wan", {
        headers: { accept: "text/html,application/xhtml+xml" },
      }),
    );

    const location = new URL(response.headers.get("location") ?? "");
    expect(response.status).toBe(307);
    expect(location.origin).toBe("https://monitor.example");
    expect(location.pathname).toBe("/auth");
    expect(location.searchParams.get("next")).toBe(
      "/manage/10.0.0.1?tab=wan",
    );
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  test("challenges unauthenticated API clients with Basic Auth", async () => {
    enableAuth();
    const response = proxy(
      new NextRequest("https://monitor.example/api/devices"),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      BASIC_AUTH_CHALLENGE,
    );
    expect(await response.json()).toEqual({
      error: "authentication required",
    });
  });

  test("accepts a valid Basic Authorization header", () => {
    enableAuth();
    const authorization = `Basic ${Buffer.from(
      `${username}:${password}`,
    ).toString("base64")}`;
    const response = proxy(
      new NextRequest("https://monitor.example/api/devices", {
        headers: { authorization },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test("never rewrites the public auth page into the device proxy", () => {
    enableAuth();
    const response = proxy(
      new NextRequest("https://monitor.example/auth", {
        headers: {
          referer: "https://monitor.example/manage/10.0.0.1/",
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  test("allows static chunks but does not exempt every internal Next.js path", () => {
    enableAuth();
    const staticResponse = proxy(
      new NextRequest(
        "https://monitor.example/_next/static/chunks/login.js",
      ),
    );
    const internalResponse = proxy(
      new NextRequest("https://monitor.example/_next/data/private.json"),
    );

    expect(staticResponse.status).toBe(200);
    expect(staticResponse.headers.get("x-middleware-next")).toBe("1");
    expect(internalResponse.status).toBe(401);
  });

  test("serves the site icon to the login page", () => {
    enableAuth();
    const response = proxy(new NextRequest("https://monitor.example/icon.svg"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test("fails closed when auth configuration is incomplete", () => {
    process.env.WEB_AUTH_USERNAME = username;
    const response = proxy(
      new NextRequest("https://monitor.example/manage/10.0.0.1", {
        headers: { accept: "text/html" },
      }),
    );

    expect(response.status).toBe(503);
  });
});

describe("internal network access", () => {
  test("lets a LAN client through without credentials", () => {
    enableAuth();
    const response = proxy(
      new NextRequest("http://192.168.1.10:3000/", {
        headers: { accept: "text/html", "x-forwarded-for": "192.168.1.20" },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test("lets a LAN client manage a device without credentials", () => {
    enableAuth();
    const response = proxy(
      new NextRequest("http://192.168.1.10:3000/manage/192.168.201.9:8080", {
        headers: { accept: "text/html", "x-forwarded-for": "192.168.5.3" },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  test("still authenticates a client outside the four LAN networks", () => {
    enableAuth();
    const response = proxy(
      new NextRequest("https://monitor.example/api/devices", {
        headers: { "x-forwarded-for": "192.168.99.4" },
      }),
    );

    expect(response.status).toBe(401);
  });

  test("still authenticates a remote client forging a LAN address", () => {
    enableAuth();
    const forgedChain = proxy(
      new NextRequest("https://monitor.example/api/devices", {
        headers: { "x-forwarded-for": "192.168.1.20, 203.0.113.9" },
      }),
    );
    const forgedThroughTunnel = proxy(
      new NextRequest("https://monitor.example/api/devices", {
        headers: {
          "x-forwarded-for": "192.168.1.20",
          "cf-connecting-ip": "203.0.113.9",
        },
      }),
    );

    expect(forgedChain.status).toBe(401);
    expect(forgedThroughTunnel.status).toBe(401);
  });

  test("authenticates every client once the bypass is switched off", () => {
    enableAuth();
    process.env.WEB_AUTH_LAN_BYPASS = "off";
    const response = proxy(
      new NextRequest("http://192.168.1.10:3000/api/devices", {
        headers: { "x-forwarded-for": "192.168.1.20" },
      }),
    );

    expect(response.status).toBe(401);
  });

  test("fails closed when the trusted proxy list is unusable", () => {
    enableAuth();
    process.env.WEB_AUTH_TRUSTED_PROXIES = "192.168.1.0/33";
    const response = proxy(
      new NextRequest("http://192.168.1.10:3000/api/devices", {
        headers: { "x-forwarded-for": "192.168.1.20" },
      }),
    );

    expect(response.status).toBe(503);
  });
});

describe("browser login", () => {
  test("issues a secure, HTTP-only signed session without echoing credentials", async () => {
    enableAuth();
    const response = await login(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({ username, password }),
      }),
    );

    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(response.status).toBe(200);
    expect(setCookie).toContain("ot_mon_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=lax");
    expect(setCookie).toContain("Max-Age=43200");
    expect(setCookie).not.toContain(password);

    const session = response.cookies.get(AUTH_COOKIE_NAME)?.value;
    const protectedResponse = proxy(
      new NextRequest("https://monitor.example/", {
        headers: { cookie: `${AUTH_COOKIE_NAME}=${session}` },
      }),
    );
    expect(protectedResponse.status).toBe(200);
    expect(protectedResponse.headers.get("x-middleware-next")).toBe("1");
  });

  test("keeps the session usable when the dashboard is served over plain HTTP", async () => {
    enableAuth();
    const response = await login(
      new NextRequest("http://192.168.1.17:3001/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-proto": "http",
        },
        body: JSON.stringify({ username, password }),
      }),
    );

    // A `Secure` cookie is dropped by the browser on an http:// origin, which
    // would bounce the freshly signed-in client back to the login page.
    expect(response.status).toBe(200);
    expect(cookieAttributes(response.headers.get("set-cookie"))).not.toContain(
      "secure",
    );

    const session = response.cookies.get(AUTH_COOKIE_NAME)?.value;
    const withSession = proxy(
      new NextRequest("http://192.168.1.17:3001/", {
        headers: {
          accept: "text/html",
          cookie: `${AUTH_COOKIE_NAME}=${session}`,
        },
      }),
    );
    const withoutSession = proxy(
      new NextRequest("http://192.168.1.17:3001/", {
        headers: { accept: "text/html" },
      }),
    );

    expect(withSession.status).toBe(200);
    expect(withSession.headers.get("x-middleware-next")).toBe("1");
    expect(withoutSession.status).toBe(307);
  });

  test("rejects invalid credentials without creating a session", async () => {
    enableAuth();
    const response = await login(
      new NextRequest("https://monitor.example/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password: "incorrect password" }),
      }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  test("clears the browser session with a same-origin relative redirect", () => {
    const response = logout(
      new NextRequest("http://internal-origin:3000/api/auth/logout", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/auth");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    // The clearing cookie has to travel the same way the session did.
    expect(cookieAttributes(response.headers.get("set-cookie"))).not.toContain(
      "secure",
    );

    const overTls = logout(
      new NextRequest("https://monitor.example/api/auth/logout", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    expect(cookieAttributes(overTls.headers.get("set-cookie"))).toContain(
      "secure",
    );
  });

  test("rejects cross-site logout submissions", async () => {
    const response = logout(
      new NextRequest("https://monitor.example/api/auth/logout", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual({
      error: "cross-site logout is not allowed",
    });
  });
});

describe("device manage referer rewriting", () => {
  test("rewrites root-relative requests from a same-origin manage page", () => {
    const response = proxy(
      new NextRequest("http://localhost:3000/v1.0/status?full=1", {
        headers: {
          referer: "http://localhost:3000/manage/10.0.0.1:8080/index.html",
        },
      }),
    );

    expect(response.headers.get("x-middleware-rewrite")).toBe(
      "http://localhost:3000/manage/10.0.0.1:8080/v1.0/status?full=1",
    );
  });

  test("ignores cross-origin and malformed referers", () => {
    const crossOrigin = proxy(
      new NextRequest("http://localhost:3000/v1.0/status", {
        headers: { referer: "https://other.example/manage/10.0.0.1/" },
      }),
    );
    const malformed = proxy(
      new NextRequest("http://localhost:3000/v1.0/status", {
        headers: { referer: "not-a-url" },
      }),
    );

    expect(crossOrigin.headers.get("x-middleware-rewrite")).toBeNull();
    expect(malformed.headers.get("x-middleware-rewrite")).toBeNull();
  });
});
