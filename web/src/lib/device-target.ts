const DEFAULT_DEVICE_PORT = 8080;
const DEVICE_TARGET_PATTERN = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/;
const HOST_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export interface DeviceTarget {
  deviceIp: string;
  deviceOrigin: string;
}

export class DeviceTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeviceTargetError";
  }
}

function isValidHost(host: string): boolean {
  if (host.length > 253) return false;

  const parts = host.split(".");
  if (parts.every((part) => /^\d+$/.test(part))) {
    return (
      parts.length === 4 &&
      parts.every((part) => {
        if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return false;
        const value = Number(part);
        return value >= 0 && value <= 255;
      })
    );
  }

  return parts.every((part) => HOST_LABEL_PATTERN.test(part));
}

export function parseDeviceTarget(rawTarget: string): DeviceTarget {
  const deviceIp = rawTarget.trim();
  const match = deviceIp.match(DEVICE_TARGET_PATTERN);
  if (!match || !isValidHost(match[1])) {
    throw new DeviceTargetError("设备标识不合法");
  }

  const port = match[2] === undefined ? DEFAULT_DEVICE_PORT : Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new DeviceTargetError(`设备端口 ${match[2]} 不合法`);
  }

  return {
    deviceIp,
    deviceOrigin: new URL(`http://${match[1]}:${port}`).origin,
  };
}
