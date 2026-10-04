export function buildManageBasePath(deviceIp: string): string {
  // Keep ":" readable so a manually-edited host:port URL stays clean.
  return `/manage/${encodeURIComponent(deviceIp).replace(/%3A/gi, ":")}`;
}

/** Browser request headers the device UI needs; everything else is dropped. */
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "pragma",
  "user-agent",
  "x-requested-with",
] as const;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  // Device cookies are replaced with a path-scoped proxy cookie.
  "set-cookie",
]);

export function buildUpstreamUrl(
  deviceOrigin: string,
  path: readonly string[],
  search: string,
): URL {
  const encodedPath = path
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const url = new URL(`${deviceOrigin}/${encodedPath}`);
  url.search = search;
  return url;
}

export function buildUpstreamHeaders(
  requestHeaders: Headers,
  deviceOrigin: string,
  siteCookie: string,
): Headers {
  const headers = new Headers();

  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = requestHeaders.get(name);
    if (value) {
      headers.set(name, value);
    }
  }

  headers.set("cookie", `site_cookie=${siteCookie}`);
  // Avoid compression where possible. Fetch transparently decodes encoded
  // responses, so preserving the upstream representation headers is unsafe.
  headers.set("accept-encoding", "identity");
  headers.set("origin", deviceOrigin);
  headers.set("referer", `${deviceOrigin}/`);

  return headers;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ensureBaseHref(html: string, manageBasePath: string): string {
  const href = `${manageBasePath}/`;
  const basePattern = /<base\b[^>]*>/i;
  if (basePattern.test(html)) {
    return html.replace(basePattern, (tag) => {
      const hrefPattern = /\bhref\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i;
      if (hrefPattern.test(tag)) {
        return tag.replace(hrefPattern, `href="${href}"`);
      }
      return tag.replace(/^<base\b/i, `<base href="${href}"`);
    });
  }

  return html.replace(/<head([^>]*)>/i, `<head$1><base href="${href}">`);
}

export function rewriteLocationHeader(
  location: string,
  deviceOrigin: string,
  manageBasePath: string,
  requestUrl: string | URL = `${deviceOrigin}/`,
): string {
  try {
    const target = new URL(location, requestUrl);
    if (target.origin !== deviceOrigin) return location;
    return `${manageBasePath}${target.pathname}${target.search}${target.hash}`;
  } catch {
    return location;
  }
}

export function buildProxyResponseHeaders(
  upstreamHeaders: Headers,
  deviceOrigin: string,
  manageBasePath: string,
  upstreamUrl: URL,
): Headers {
  const blockedHeaders = new Set(HOP_BY_HOP_HEADERS);
  for (const token of (upstreamHeaders.get("connection") ?? "").split(",")) {
    const name = token.trim().toLowerCase();
    if (name) blockedHeaders.add(name);
  }

  const headers = new Headers();
  for (const [name, value] of upstreamHeaders.entries()) {
    const lowerName = name.toLowerCase();
    if (blockedHeaders.has(lowerName)) continue;

    headers.set(
      name,
      lowerName === "location"
        ? rewriteLocationHeader(
            value,
            deviceOrigin,
            manageBasePath,
            upstreamUrl,
          )
        : value,
    );
  }

  return headers;
}

/**
 * Node's Fetch implementation transparently decodes gzip/br/deflate bodies
 * while retaining the upstream representation headers. Those headers must not
 * reach the browser, otherwise it tries to decode the already-decoded bytes.
 */
export function stripDecodedBodyHeaders(headers: Headers): void {
  if (!headers.has("content-encoding")) return;
  headers.delete("content-encoding");
  headers.delete("content-length");
}

export function isRewritableContentType(contentType: string): boolean {
  const normalized = contentType.toLowerCase();
  return (
    normalized.includes("text/html") ||
    normalized.includes("text/css") ||
    normalized.includes("javascript")
  );
}

export function rewriteTextResponse(
  body: string,
  contentType: string,
  deviceOrigin: string,
  manageBasePath: string,
): string {
  const normalizedContentType = contentType.toLowerCase();
  const proxiedRoot = `${manageBasePath}/`;
  let rewritten = body.replace(
    new RegExp(escapeRegExp(deviceOrigin), "g"),
    manageBasePath,
  );

  if (normalizedContentType.includes("text/html")) {
    rewritten = ensureBaseHref(rewritten, manageBasePath);
    rewritten = rewritten.replace(
      /((?:href|src|action)\s*=\s*["'])\/(?!\/|manage\/)/gi,
      `$1${manageBasePath}/`,
    );
  }

  if (
    normalizedContentType.includes("text/html") ||
    normalizedContentType.includes("javascript")
  ) {
    rewritten = rewritten.replace(
      /((?:window\.)?routerBase\s*=\s*["'])\/(["'])/gi,
      `$1${proxiedRoot}$2`,
    );
    rewritten = rewritten.replace(
      /((?:window\.)?(?:publicPath|basename)\s*[:=]\s*["'])\/(["'])/gi,
      `$1${proxiedRoot}$2`,
    );
    rewritten = rewritten.replace(
      /([A-Za-z_$][\w$]*\.p\s*=\s*["'])\/(["'])/g,
      `$1${proxiedRoot}$2`,
    );
    rewritten = rewritten.replace(
      /(["'])\/(?!manage\/)(v1\.0|cgi-bin|static|assets|js|css|img|images|login|logout)/gi,
      `$1${manageBasePath}/$2`,
    );
  }

  if (
    normalizedContentType.includes("text/html") ||
    normalizedContentType.includes("text/css")
  ) {
    rewritten = rewritten.replace(
      /url\((["']?)\/(?!\/|manage\/)/gi,
      `url($1${manageBasePath}/`,
    );
  }

  return rewritten;
}
