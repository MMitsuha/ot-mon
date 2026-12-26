import { describe, expect, test } from "bun:test";
import {
  buildManageBasePath,
  buildProxyResponseHeaders,
  buildUpstreamHeaders,
  buildUpstreamUrl,
  isRewritableContentType,
  rewriteLocationHeader,
  rewriteTextResponse,
  stripDecodedBodyHeaders,
} from "@/lib/device-proxy";

const ORIGIN = "http://10.0.0.1:8080";
const BASE = "/manage/10.0.0.1";

describe("device proxy paths", () => {
  test("builds a readable base path for an explicit port", () => {
    expect(buildManageBasePath("router.lan:8443")).toBe(
      "/manage/router.lan:8443",
    );
  });

  test("encodes upstream path segments and preserves the query", () => {
    const url = buildUpstreamUrl(
      ORIGIN,
      ["static", "file name?x.js"],
      "?version=1",
    );
    expect(url.href).toBe(
      "http://10.0.0.1:8080/static/file%20name%3Fx.js?version=1",
    );
  });

  test("rewrites same-device redirects and preserves external redirects", () => {
    expect(rewriteLocationHeader("/login?next=%2F", ORIGIN, BASE)).toBe(
      "/manage/10.0.0.1/login?next=%2F",
    );
    expect(
      rewriteLocationHeader("https://example.com/login", ORIGIN, BASE),
    ).toBe("https://example.com/login");
  });

  test("resolves a relative redirect against the current upstream path", () => {
    expect(
      rewriteLocationHeader(
        "next?step=2",
        ORIGIN,
        BASE,
        `${ORIGIN}/wizard/current`,
      ),
    ).toBe(`${BASE}/wizard/next?step=2`);
  });

  test("drops static and Connection-nominated hop-by-hop headers", () => {
    const upstreamHeaders = new Headers({
      connection: "keep-alive, x-upstream-private",
      "keep-alive": "timeout=5",
      "x-upstream-private": "secret",
      location: "/login",
      "x-device": "router",
    });
    const headers = buildProxyResponseHeaders(
      upstreamHeaders,
      ORIGIN,
      BASE,
      new URL(`${ORIGIN}/status`),
    );

    expect(headers.get("connection")).toBeNull();
    expect(headers.get("keep-alive")).toBeNull();
    expect(headers.get("x-upstream-private")).toBeNull();
    expect(headers.get("location")).toBe(`${BASE}/login`);
    expect(headers.get("x-device")).toBe("router");
  });

  test("forwards only allowlisted browser headers upstream", () => {
    const headers = buildUpstreamHeaders(
      new Headers({
        accept: "text/html",
        "accept-language": "zh-CN",
        "user-agent": "browser",
        "x-requested-with": "XMLHttpRequest",
        authorization: "Bearer sample-web-api-token",
        cookie: "ot_mon_session=token",
        "x-forwarded-for": "192.168.1.20",
        "accept-encoding": "gzip, br",
      }),
      ORIGIN,
      "device-jwt",
    );

    expect(headers.get("accept")).toBe("text/html");
    expect(headers.get("accept-language")).toBe("zh-CN");
    expect(headers.get("user-agent")).toBe("browser");
    expect(headers.get("x-requested-with")).toBe("XMLHttpRequest");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-forwarded-for")).toBeNull();
    // Dashboard credentials never reach the device; it gets its own cookie.
    expect(headers.get("cookie")).toBe("site_cookie=device-jwt");
  });

  test("presents upstream requests as same-origin and uncompressed", () => {
    const headers = buildUpstreamHeaders(new Headers(), ORIGIN, "device-jwt");

    expect(headers.get("accept-encoding")).toBe("identity");
    expect(headers.get("origin")).toBe(ORIGIN);
    expect(headers.get("referer")).toBe(`${ORIGIN}/`);
  });

  test("removes stale representation headers after Fetch decoding", () => {
    const headers = new Headers({
      "content-encoding": "gzip",
      "content-length": "25",
      "content-type": "application/json",
    });
    stripDecodedBodyHeaders(headers);
    expect(headers.get("content-encoding")).toBeNull();
    expect(headers.get("content-length")).toBeNull();
    expect(headers.get("content-type")).toBe("application/json");
  });
});

describe("rewriteTextResponse", () => {
  test("adds a base and rewrites root-relative HTML URLs", () => {
    const rewritten = rewriteTextResponse(
      '<html><head></head><body><a href="/status"><img src="/img/a.png"><form action="/save"></form></body></html>',
      "text/html",
      ORIGIN,
      BASE,
    );
    expect(rewritten).toContain(`<base href="${BASE}/">`);
    expect(rewritten).toContain(`href="${BASE}/status"`);
    expect(rewritten).toContain(`src="${BASE}/img/a.png"`);
    expect(rewritten).toContain(`action="${BASE}/save"`);
  });

  test("updates an existing base tag instead of adding a duplicate", () => {
    const rewritten = rewriteTextResponse(
      '<html><head><base target="_blank" href="/old/"></head></html>',
      "text/html",
      ORIGIN,
      BASE,
    );
    expect(rewritten.match(/<base\b/gi)).toHaveLength(1);
    expect(rewritten).toContain(`href="${BASE}/"`);
    expect(rewritten).toContain('target="_blank"');
  });

  test("updates an unquoted base href and spaced HTML attributes", () => {
    const rewritten = rewriteTextResponse(
      '<html><head><base href=/old/></head><body><a href = "/status"></a></body></html>',
      "text/html",
      ORIGIN,
      BASE,
    );
    expect(rewritten.match(/<base\b/gi)).toHaveLength(1);
    expect(rewritten).toContain(`href="${BASE}/"`);
    expect(rewritten).toContain(`href = "${BASE}/status"`);
  });

  test("rewrites JavaScript public paths and CSS root URLs", () => {
    expect(
      rewriteTextResponse(
        'window.routerBase = "/"; const api = "/v1.0/status";',
        "application/javascript",
        ORIGIN,
        BASE,
      ),
    ).toBe(
      `window.routerBase = "${BASE}/"; const api = "${BASE}/v1.0/status";`,
    );
    expect(
      rewriteTextResponse(
        "body { background: url('/images/bg.png') }",
        "text/css",
        ORIGIN,
        BASE,
      ),
    ).toBe(`body { background: url('${BASE}/images/bg.png') }`);
  });

  test("matches media types case-insensitively", () => {
    expect(isRewritableContentType("Text/HTML; Charset=UTF-8")).toBeTrue();
    expect(
      rewriteTextResponse(
        '<html><head></head><a href="/status">status</a></html>',
        "Text/HTML; Charset=UTF-8",
        ORIGIN,
        BASE,
      ),
    ).toContain(`href="${BASE}/status"`);
  });
});
