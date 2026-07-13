export function buildManageBasePath(deviceIp: string): string {
  // Keep ":" readable so a manually-edited host:port URL stays clean.
  return `/manage/${encodeURIComponent(deviceIp).replace(/%3A/gi, ":")}`;
}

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

export function rewriteTextResponse(
  body: string,
  contentType: string,
  deviceOrigin: string,
  manageBasePath: string,
): string {
  const proxiedRoot = `${manageBasePath}/`;
  let rewritten = body.replace(
    new RegExp(escapeRegExp(deviceOrigin), "g"),
    manageBasePath,
  );

  if (contentType.includes("text/html")) {
    rewritten = ensureBaseHref(rewritten, manageBasePath);
    rewritten = rewritten.replace(
      /((?:href|src|action)\s*=\s*["'])\/(?!\/|manage\/)/gi,
      `$1${manageBasePath}/`,
    );
  }

  if (contentType.includes("text/html") || contentType.includes("javascript")) {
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

  if (contentType.includes("text/html") || contentType.includes("text/css")) {
    rewritten = rewritten.replace(
      /url\((["']?)\/(?!\/|manage\/)/gi,
      `url($1${manageBasePath}/`,
    );
  }

  return rewritten;
}
