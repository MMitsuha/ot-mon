import { describe, expect, test } from "bun:test";
import {
  buildManageBasePath,
  buildUpstreamUrl,
  rewriteLocationHeader,
  rewriteTextResponse,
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
});
