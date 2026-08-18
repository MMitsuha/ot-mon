import { addressIsInNetworks, parseIpv4, parseIpv4Networks } from "@/lib/ipv4";

const DEFAULT_DEVICE_PORT = 8080;
const DEVICE_TARGET_PATTERN = /^([0-9.]{7,15})(?::(\d{1,5}))?$/;

/**
 * Address ranges that can never identify a managed device: this-network,
 * loopback (the dashboard container itself), link-local, multicast, and the
 * reserved space that ends with the broadcast address.
 */
const NON_ROUTABLE_NETWORKS = parseIpv4Networks([
  "0.0.0.0/8",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "224.0.0.0/4",
  "240.0.0.0/4",
]);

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

/**
 * Validates a `ip` or `ip:port` device identifier. Devices no longer have to
 * appear in the monitored fleet, so this is the only gate on what the manage
 * proxy will contact: an IPv4 literal in routable unicast space plus a port.
 */
export function parseDeviceTarget(rawTarget: string): DeviceTarget {
  const deviceIp = rawTarget.trim();
  const match = deviceIp.match(DEVICE_TARGET_PATTERN);
  if (!match) {
    throw new DeviceTargetError("设备标识不合法");
  }

  const address = parseIpv4(match[1]);
  if (address === null) {
    throw new DeviceTargetError(`设备 IP ${match[1]} 不合法`);
  }
  if (addressIsInNetworks(address, NON_ROUTABLE_NETWORKS)) {
    throw new DeviceTargetError(`设备 IP ${match[1]} 不可路由`);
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
