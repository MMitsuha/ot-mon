import { type NextRequest, NextResponse } from "next/server";
import {
  apiTokenIsValid,
  browserWriteIsCrossOrigin,
  createSessionToken,
  NO_STORE_HEADERS,
  readWebAuthConfig,
  sessionCookie,
  WebAuthConfigurationError,
} from "@/lib/web-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json(
    { error: message },
    { status, headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (browserWriteIsCrossOrigin(request)) {
    return jsonError("不允许跨站登录", 403);
  }

  let config;
  try {
    config = readWebAuthConfig();
  } catch (error) {
    if (error instanceof WebAuthConfigurationError) {
      return jsonError("暂时无法从外网登录，请检查服务端令牌及会话配置", 503);
    }
    throw error;
  }

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonError("请求格式不正确", 400);
  }

  const { token } = body as Record<string, unknown>;
  if (typeof token !== "string" || !apiTokenIsValid(token, config)) {
    return jsonError("API Token 不正确", 401);
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: NO_STORE_HEADERS },
  );
  response.cookies.set({
    ...sessionCookie(
      request,
      createSessionToken(config),
      config.sessionTtlSeconds,
    ),
    priority: "high",
  });
  return response;
}
