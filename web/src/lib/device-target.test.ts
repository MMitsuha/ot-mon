import { describe, expect, test } from "bun:test";
import { DeviceTargetError, parseDeviceTarget } from "@/lib/device-target";

describe("parseDeviceTarget", () => {
  test("normalizes an IPv4 target and applies the default port", () => {
    expect(parseDeviceTarget(" 192.168.1.1 ")).toEqual({
      deviceIp: "192.168.1.1",
      deviceOrigin: "http://192.168.1.1:8080",
    });
  });

  test("accepts an unmonitored device on an explicit port", () => {
    expect(parseDeviceTarget("10.24.7.9:8443")).toEqual({
      deviceIp: "10.24.7.9:8443",
      deviceOrigin: "http://10.24.7.9:8443",
    });
  });

  test("canonicalizes an explicit default HTTP port", () => {
    expect(parseDeviceTarget("203.0.113.4:80").deviceOrigin).toBe(
      "http://203.0.113.4",
    );
  });

  test.each([
    "",
    "all",
    "all:8080",
    "http://192.168.1.1",
    "router.lan",
    "999.1.1.1",
    "010.0.0.1",
    "192.168.1",
    "192.168.1.1.1",
    "192.168.1.1:0",
    "192.168.1.1:65536",
    "192.168.1.1/path",
    "[fd00::1]:8080",
  ])("rejects invalid target %s", (target) => {
    expect(() => parseDeviceTarget(target)).toThrow(DeviceTargetError);
  });

  test.each([
    "0.0.0.0",
    "127.0.0.1",
    "169.254.10.4",
    "239.1.2.3",
    "255.255.255.255",
  ])("rejects non-routable target %s", (target) => {
    expect(() => parseDeviceTarget(target)).toThrow("不可路由");
  });
});
