import "server-only";

import { createHash, createHmac } from "node:crypto";

const DEFAULT_DEVICE_PORT = 8080;
const JWT_KEY = "guyf131gIS2g1";
// Matches "host" or "host:port"; host = IPv4 / hostname label chars.
const DEVICE_TARGET_PATTERN = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/;

interface LoginInfoResponse {
  result?: {
    sn?: string | null;
  } | null;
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

function parseDeviceTarget(rawTarget: string): {
  deviceIp: string;
  deviceOrigin: string;
} {
  const deviceIp = rawTarget.trim();
  const match = deviceIp.match(DEVICE_TARGET_PATTERN);
  if (!match) {
    throw new DeviceAccessError("设备标识不合法", 400);
  }

  const host = match[1];
  const port = match[2] === undefined ? DEFAULT_DEVICE_PORT : Number(match[2]);
  if (port < 1 || port > 65535) {
    throw new DeviceAccessError(`设备端口 ${match[2]} 不合法`, 400);
  }

  return {
    deviceIp,
    deviceOrigin: `http://${host}:${port}`,
  };
}

export function generateSiteCookie(sn: string): string {
  const normalizedSn = sn.trim();
  if (!normalizedSn) {
    throw new DeviceAccessError("设备 SN 为空，无法生成 site_cookie", 502);
  }

  const esn = createHash("md5").update(normalizedSn).digest("hex").slice(0, 8);
  const header = Buffer.from(
    JSON.stringify({
      alg: "HS256",
      typ: "JWT",
    }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      esn,
      exp: Math.floor(Date.now() / 1000) + 259200,
      iss: "activation",
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", JWT_KEY)
    .update(`${header}.${payload}`)
    .digest("base64url");

  return `${header}.${payload}.${signature}`;
}

export async function getDeviceProxyContext(deviceTarget: string): Promise<{
  deviceIp: string;
  deviceOrigin: string;
  siteCookie: string;
}> {
  const { deviceIp, deviceOrigin } = parseDeviceTarget(deviceTarget);

  let response: Response;
  try {
    response = await fetch(`${deviceOrigin}/v1.0/login_info`, {
      cache: "no-store",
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
    throw new DeviceAccessError(`设备 ${deviceIp} login_info 未返回有效 SN`, 502);
  }

  return {
    deviceIp,
    deviceOrigin,
    siteCookie: generateSiteCookie(sn),
  };
}
