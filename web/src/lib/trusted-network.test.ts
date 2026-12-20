import { describe, expect, test } from "bun:test";
import {
  type InternalAccessConfig,
  readInternalAccessConfig,
  requestIsFromInternalNetwork,
} from "@/lib/trusted-network";
import { WebAuthConfigurationError } from "@/lib/web-auth";

const CONFIG = readInternalAccessConfig({});

function internal(
  headers: Record<string, string>,
  config: InternalAccessConfig = CONFIG,
): boolean {
  return requestIsFromInternalNetwork(new Headers(headers), config);
}

describe("internal network configuration", () => {
  test("enables the bypass with loopback as the only trusted proxy", () => {
    expect(CONFIG.enabled).toBe(true);
    expect(internal({ "x-forwarded-for": "192.168.1.20, 127.0.0.1" })).toBe(
      true,
    );
  });

  test("honours the kill switch", () => {
    const disabled = readInternalAccessConfig({ WEB_AUTH_LAN_BYPASS: "off" });
    expect(disabled.enabled).toBe(false);
    expect(internal({ "x-forwarded-for": "192.168.1.20" }, disabled)).toBe(
      false,
    );
  });

  test("treats empty deployment values as unset", () => {
    expect(
      readInternalAccessConfig({
        WEB_AUTH_LAN_BYPASS: "",
        WEB_AUTH_TRUSTED_PROXIES: "",
      }),
    ).toEqual(CONFIG);
  });

  test("accepts extra trusted proxies and rejects unusable settings", () => {
    const config = readInternalAccessConfig({
      WEB_AUTH_TRUSTED_PROXIES: "172.18.0.1, 10.9.0.0/16",
    });
    expect(
      internal({ "x-forwarded-for": "192.168.5.7, 10.9.4.2" }, config),
    ).toBe(true);

    expect(() =>
      readInternalAccessConfig({ WEB_AUTH_TRUSTED_PROXIES: "not-an-ip" }),
    ).toThrow(WebAuthConfigurationError);
    expect(() =>
      readInternalAccessConfig({ WEB_AUTH_TRUSTED_PROXIES: "10.0.0.0/64" }),
    ).toThrow(WebAuthConfigurationError);
    expect(() =>
      readInternalAccessConfig({ WEB_AUTH_LAN_BYPASS: "yes" }),
    ).toThrow('must be "on" or "off"');
  });
});

describe("internal network detection", () => {
  test.each([
    "192.168.0.1",
    "192.168.1.254",
    "192.168.5.5",
    "192.168.201.99",
    "::ffff:192.168.1.7",
    "192.168.1.7:52344",
  ])("exempts client %s", (client) => {
    expect(internal({ "x-forwarded-for": client })).toBe(true);
  });

  test.each([
    "192.168.2.1",
    "192.168.200.1",
    "10.0.0.1",
    "172.16.0.1",
    "203.0.113.9",
    "2001:db8::1",
    "not-an-ip",
    "",
  ])("still authenticates client %s", (client) => {
    expect(internal({ "x-forwarded-for": client })).toBe(false);
  });

  test("authenticates when no forwarded address is available", () => {
    expect(internal({})).toBe(false);
    expect(internal({ "x-forwarded-for": "127.0.0.1" })).toBe(false);
  });
});

describe("spoofed internal addresses", () => {
  test("rejects an internal address prepended by a remote client", () => {
    // Cloudflare appends the real client, so the forged hop is not the last.
    expect(
      internal({ "x-forwarded-for": "192.168.1.20, 203.0.113.9" }),
    ).toBe(false);
  });

  test("rejects a forged chain that hides a remote hop in the middle", () => {
    expect(
      internal({
        "x-forwarded-for": "192.168.1.20, 203.0.113.9, 192.168.1.20",
      }),
    ).toBe(false);
  });

  test.each([
    "cf-connecting-ip",
    "cf-ray",
    "cdn-loop",
    "via",
    "forwarded",
  ])("rejects a request carrying %s", (header) => {
    expect(
      internal({ "x-forwarded-for": "192.168.1.20", [header]: "192.168.1.20" }),
    ).toBe(false);
  });

  test("accepts x-forwarded-server, which Traefik adds to every proxied request", () => {
    expect(
      internal({
        "x-forwarded-for": "192.168.1.20",
        "x-forwarded-server": "traefik-757b4c947c-fl482",
      }),
    ).toBe(true);
  });

  test("requires every client-address header to stay internal", () => {
    expect(
      internal({
        "x-forwarded-for": "192.168.1.20",
        "x-real-ip": "192.168.1.20",
      }),
    ).toBe(true);
    expect(
      internal({
        "x-forwarded-for": "192.168.1.20",
        "x-real-ip": "203.0.113.9",
      }),
    ).toBe(false);
    expect(
      internal({
        "x-forwarded-for": "192.168.1.20",
        "true-client-ip": "203.0.113.9",
      }),
    ).toBe(false);
  });

  test("rejects an oversized forwarded chain", () => {
    const hops = Array.from({ length: 17 }, () => "192.168.1.20").join(", ");
    expect(internal({ "x-forwarded-for": hops })).toBe(false);
  });
});
