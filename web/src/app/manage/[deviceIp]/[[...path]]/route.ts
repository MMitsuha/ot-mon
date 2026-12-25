import { type NextRequest, NextResponse } from "next/server";
import {
  DeviceAccessError,
  type DeviceProxyContext,
  getDeviceProxyContext,
} from "@/lib/device-auth";
import {
  buildManageBasePath,
  buildProxyResponseHeaders,
  buildUpstreamHeaders,
  buildUpstreamUrl,
  isRewritableContentType,
  rewriteTextResponse,
  stripDecodedBodyHeaders,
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

function plainTextResponse(message: string, status: number): NextResponse {
  return new NextResponse(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

async function proxyToDevice(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { deviceIp, path = [] } = await context.params;

  let proxyContext: DeviceProxyContext;
  try {
    proxyContext = await getDeviceProxyContext(deviceIp);
  } catch (error) {
    const status = error instanceof DeviceAccessError ? error.status : 500;
    const message =
      error instanceof Error ? error.message : "设备反代初始化失败";
    return plainTextResponse(message, status);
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
        request.headers,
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
    return plainTextResponse(
      `访问设备 ${proxyContext.deviceIp} 失败: ${String(error)}`,
      502,
    );
  }

  const responseHeaders = buildProxyResponseHeaders(
    upstreamResponse.headers,
    proxyContext.deviceOrigin,
    manageBasePath,
    upstreamUrl,
  );
  // Device responses can contain configuration data. Never let a shared
  // Cloudflare or browser cache reuse them across authenticated sessions.
  responseHeaders.set("cache-control", "private, no-store");

  let body: BodyInit | null = null;
  if (
    request.method !== "HEAD" &&
    upstreamResponse.status !== 204 &&
    upstreamResponse.status !== 304
  ) {
    stripDecodedBodyHeaders(responseHeaders);
    const contentType = upstreamResponse.headers.get("content-type") ?? "";
    if (isRewritableContentType(contentType)) {
      body = rewriteTextResponse(
        await upstreamResponse.text(),
        contentType,
        proxyContext.deviceOrigin,
        manageBasePath,
      );
      responseHeaders.delete("content-length");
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
