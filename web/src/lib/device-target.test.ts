import { describe, expect, test } from "bun:test";
import { DeviceTargetError, parseDeviceTarget } from "@/lib/device-target";

describe("parseDeviceTarget", () => {
  test("normalizes an IPv4 target and applies the default port", () => {
    expect(parseDeviceTarget(" 192.168.1.1 ")).toEqual({
      deviceIp: "192.168.1.1",
      deviceOrigin: "http://192.168.1.1:8080",
    });
  });

  test("accepts a hostname with an explicit port", () => {
    expect(parseDeviceTarget("router-1.lan:8443")).toEqual({
      deviceIp: "router-1.lan:8443",
      deviceOrigin: "http://router-1.lan:8443",
    });
  });

  test("canonicalizes an explicit default HTTP port", () => {
    expect(parseDeviceTarget("router.lan:80").deviceOrigin).toBe(
      "http://router.lan",
    );
  });

  test.each([
    "",
    "http://router.lan",
    "999.1.1.1",
    "010.0.0.1",
    "router..lan",
    "-router.lan",
    "router.lan:0",
    "router.lan:65536",
    "router.lan/path",
  ])("rejects invalid target %s", (target) => {
    expect(() => parseDeviceTarget(target)).toThrow(DeviceTargetError);
  });
});
