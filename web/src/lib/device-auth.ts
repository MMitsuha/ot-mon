import "server-only";

import { createHash, createHmac } from "node:crypto";
import {
  type DeviceTarget,
  DeviceTargetError,
  parseDeviceTarget,
} from "@/lib/device-target";

const JWT_KEY = "guyf131gIS2g1";
const JWT_HEADER = Buffer.from(
  JSON.stringify({ alg: "HS256", typ: "JWT" }),
).toString("base64url");
const LOGIN_INFO_TIMEOUT_MS = 10_000;

interface LoginInfoResponse {
  result?: {
    sn?: string | null;
  } | null;
}

export interface DeviceProxyContext extends DeviceTarget {
  siteCookie: string;
}

export class DeviceAccessError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "DeviceAccessError";
  }
}

function generateSiteCookie(sn: string): string {
  const esn = createHash("md5").update(sn).digest("hex").slice(0, 8);
  const payload = Buffer.from(
    JSON.stringify({
      esn,
      exp: Math.floor(Date.now() / 1000) + 259200,
      iss: "activation",
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", JWT_KEY)
    .update(`${JWT_HEADER}.${payload}`)
    .digest("base64url");

  return `${JWT_HEADER}.${payload}.${signature}`;
}

export async function getDeviceProxyContext(
  deviceTarget: string,
): Promise<DeviceProxyContext> {
  let target: DeviceTarget;
  try {
    target = parseDeviceTarget(deviceTarget);
  } catch (error) {
    const message =
      error instanceof DeviceTargetError ? error.message : "设备标识不合法";
    throw new DeviceAccessError(message, 400);
  }
  const { deviceIp, deviceOrigin } = target;

  let response: Response;
  try {
    response = await fetch(`${deviceOrigin}/v1.0/login_info`, {
      cache: "no-store",
      signal: AbortSignal.timeout(LOGIN_INFO_TIMEOUT_MS),
    });
  } catch (error) {
    throw new DeviceAccessError(
      `获取设备 ${deviceIp} 登录信息失败: ${String(error)}`,
      502,
    );
  }

  if (!response.ok) {
    throw new DeviceAccessError(
      `设备 ${deviceIp} login_info 返回 ${response.status} ${response.statusText}`,
      502,
    );
  }

  let payload: LoginInfoResponse;
  try {
    payload = (await response.json()) as LoginInfoResponse;
  } catch (error) {
    throw new DeviceAccessError(
      `解析设备 ${deviceIp} login_info 失败: ${String(error)}`,
      502,
    );
  }

  const sn = payload.result?.sn?.trim();
  if (!sn) {
    throw new DeviceAccessError(
      `设备 ${deviceIp} login_info 未返回有效 SN`,
      502,
    );
  }

  return {
    deviceIp,
    deviceOrigin,
    siteCookie: generateSiteCookie(sn),
  };
}
