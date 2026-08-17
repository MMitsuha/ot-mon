import { type NextRequest, NextResponse } from "next/server";
import {
  AUTH_COOKIE_NAME,
  createSessionToken,
  credentialsAreValid,
  readWebAuthConfig,
  WebAuthConfigurationError,
} from "@/lib/web-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json(
    { error: message },
    { status, headers: { "cache-control": "no-store" } },
  );
}

function usesHttps(request: NextRequest): boolean {
  const forwardedProtocol = request.headers
    .get("x-forwarded-proto")
    ?.split(",", 1)[0]
    .trim();
  return (
    request.nextUrl.protocol === "https:" ||
    forwardedProtocol === "https" ||
    process.env.NODE_ENV === "production"
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let config;
  try {
    config = readWebAuthConfig();
  } catch (error) {
    if (error instanceof WebAuthConfigurationError) {
      return jsonError("Web 认证配置不完整，请联系管理员", 503);
    }
    throw error;
  }

  if (!config) {
    return jsonError("Web 认证尚未启用", 409);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("请求格式不正确", 400);
  }

  if (!body || typeof body !== "object") {
    return jsonError("请求格式不正确", 400);
  }

  const { username, password } = body as Record<string, unknown>;
  if (
    typeof username !== "string" ||
    typeof password !== "string" ||
    username.length > 256 ||
    password.length > 2048 ||
    !credentialsAreValid(username, password, config)
  ) {
    return jsonError("用户名或密码不正确", 401);
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: { "cache-control": "no-store" } },
  );
  response.cookies.set({
    name: AUTH_COOKIE_NAME,
    value: createSessionToken(config),
    httpOnly: true,
    secure: usesHttps(request),
    sameSite: "lax",
    path: "/",
    maxAge: config.sessionTtlSeconds,
    priority: "high",
  });
  return response;
}
