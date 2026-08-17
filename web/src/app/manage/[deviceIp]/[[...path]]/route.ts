import { type NextRequest, NextResponse } from "next/server";
import { DeviceAccessError, getDeviceProxyContext } from "@/lib/device-auth";
import {
  buildManageBasePath,
  buildUpstreamUrl,
  rewriteLocationHeader,
  rewriteTextResponse,
} from "@/lib/device-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UPSTREAM_TIMEOUT_MS = 60_000;

type RouteContext = {
  params: Promise<{
    deviceIp: string;
    path?: string[];
  }>;
};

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
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "set-cookie",
]);

function buildUpstreamHeaders(
  request: NextRequest,
  deviceOrigin: string,
  siteCookie: string,
): Headers {
  const headers = new Headers();

  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }

  headers.set("cookie", `site_cookie=${siteCookie}`);
  headers.set("origin", deviceOrigin);
  headers.set("referer", `${deviceOrigin}/`);

  return headers;
}

function buildResponseHeaders(
  upstreamResponse: Response,
  deviceOrigin: string,
  manageBasePath: string,
  upstreamUrl: URL,
): Headers {
  const headers = new Headers();

  for (const [name, value] of upstreamResponse.headers.entries()) {
    const lowerName = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lowerName)) {
      continue;
    }

    if (lowerName === "location") {
      headers.set(
        name,
        rewriteLocationHeader(value, deviceOrigin, manageBasePath, upstreamUrl),
      );
      continue;
    }

    headers.set(name, value);
  }

  return headers;
}

async function proxyToDevice(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { deviceIp, path = [] } = await context.params;

  let proxyContext: Awaited<ReturnType<typeof getDeviceProxyContext>>;
  try {
    proxyContext = await getDeviceProxyContext(deviceIp);
  } catch (error) {
    const status = error instanceof DeviceAccessError ? error.status : 500;
    const message =
      error instanceof Error ? error.message : "设备反代初始化失败";
    return new NextResponse(message, {
      status,
      headers: {
        "content-type": "text/plain; charset=utf-8",
      },
    });
  }
  const manageBasePath = buildManageBasePath(proxyContext.deviceIp);

  const upstreamUrl = buildUpstreamUrl(
    proxyContext.deviceOrigin,
    path,
    request.nextUrl.search,
  );

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstreamUrl, {
      method: request.method,
      headers: buildUpstreamHeaders(
        request,
        proxyContext.deviceOrigin,
        proxyContext.siteCookie,
      ),
      body:
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.arrayBuffer(),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    return new NextResponse(
      `访问设备 ${proxyContext.deviceIp} 失败: ${String(error)}`,
      {
        status: 502,
        headers: {
          "content-type": "text/plain; charset=utf-8",
        },
      },
    );
  }

  const responseHeaders = buildResponseHeaders(
    upstreamResponse,
    proxyContext.deviceOrigin,
    manageBasePath,
    upstreamUrl,
  );
  // Device responses can contain configuration data. Never let a shared
  // Cloudflare or browser cache reuse them across authenticated sessions.
  responseHeaders.set("cache-control", "private, no-store");
  const contentType = upstreamResponse.headers.get("content-type") ?? "";

  let body: BodyInit | null = null;
  if (
    request.method !== "HEAD" &&
    upstreamResponse.status !== 204 &&
    upstreamResponse.status !== 304
  ) {
    if (
      contentType.includes("text/html") ||
      contentType.includes("text/css") ||
      contentType.includes("javascript")
    ) {
      body = rewriteTextResponse(
        await upstreamResponse.text(),
        contentType,
        proxyContext.deviceOrigin,
        manageBasePath,
      );
      responseHeaders.delete("content-length");
      responseHeaders.delete("content-encoding");
    } else {
      body = upstreamResponse.body;
    }
  }

  const response = new NextResponse(body, {
    status: upstreamResponse.status,
    headers: responseHeaders,
  });

  response.cookies.set({
    name: "site_cookie",
    value: proxyContext.siteCookie,
    path: manageBasePath,
    sameSite: "lax",
  });

  return response;
}

export const GET = proxyToDevice;
export const POST = proxyToDevice;
export const PUT = proxyToDevice;
export const PATCH = proxyToDevice;
export const DELETE = proxyToDevice;
export const HEAD = proxyToDevice;
export const OPTIONS = proxyToDevice;
