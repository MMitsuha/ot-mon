import { describe, expect, test } from "bun:test";
import {
  clientAddressChain,
  type InternalAccessConfig,
  readInternalAccessConfig,
  requestIsFromInternalNetwork,
} from "@/lib/trusted-network";
import { WebAuthConfigurationError } from "@/lib/web-auth";

const CONFIG = readInternalAccessConfig({});

describe("address provenance at the Node HTTP listener", () => {
  const client = "192.168.1.34";

  test("keeps the actual address of a direct client", () => {
    expect(clientAddressChain(client, undefined, CONFIG)).toBe(client);
    expect(clientAddressChain(undefined, undefined, CONFIG)).toBe("");
  });

  test("accepts forwarded clients only from explicit proxy peers", () => {
    const ingress = readInternalAccessConfig({
      WEB_AUTH_TRUSTED_PROXIES: "10.42.0.10",
    });
    expect(clientAddressChain("::ffff:10.42.0.10", client, ingress)).toBe(
      client,
    );
    expect(clientAddressChain("10.42.0.10", client, CONFIG)).toBe("");
    expect(clientAddressChain("127.0.0.1", client, CONFIG)).toBe(client);
    expect(clientAddressChain("127.0.0.1", client, ingress)).toBe("");
    expect(clientAddressChain(undefined, client, CONFIG)).toBe("");
  });

  test("an unrecognised intermediary on a LAN is not the client", () => {
    expect(clientAddressChain(client, "203.0.113.15", CONFIG)).toBe("");
    expect(clientAddressChain("203.0.113.15", client, CONFIG)).toBe("");
  });
});

function internal(
  headers: Record<string, string>,
  config: InternalAccessConfig = CONFIG,
): boolean {
  return requestIsFromInternalNetwork(new Headers(headers), config);
}

describe("internal network configuration", () => {
  test("uses only loopback for trusted proxy hops by default", () => {
    expect(internal({ "x-forwarded-for": "192.168.1.20, 127.0.0.1" })).toBe(
      true,
    );
    expect(internal({ "x-forwarded-for": "192.168.1.20, 172.18.0.1" })).toBe(
      false,
    );
  });

  test("the obsolete LAN switch cannot disable LAN access", () => {
    const legacy = readInternalAccessConfig({ WEB_AUTH_LAN_BYPASS: "off" });
    expect(internal({ "x-forwarded-for": "192.168.1.20" }, legacy)).toBe(true);
  });

  test("treats empty deployment values as unset", () => {
    expect(
      readInternalAccessConfig({
        WEB_AUTH_TRUSTED_PROXIES: "",
      }),
    ).toEqual(CONFIG);
  });

  test("a custom proxy list replaces the default and never grants client access", () => {
    const config = readInternalAccessConfig({
      WEB_AUTH_TRUSTED_PROXIES: "172.18.0.1, 10.9.0.0/16",
    });
    expect(
      internal({ "x-forwarded-for": "192.168.5.7, 10.9.4.2" }, config),
    ).toBe(true);
    expect(
      internal({ "x-forwarded-for": "192.168.5.7, 127.0.0.1" }, config),
    ).toBe(false);
    expect(internal({ "x-forwarded-for": "10.9.4.2" }, config)).toBe(false);
  });

  test("rejects unusable proxy settings", () => {
    expect(() =>
      readInternalAccessConfig({ WEB_AUTH_TRUSTED_PROXIES: "not-an-ip" }),
    ).toThrow(WebAuthConfigurationError);
    expect(() =>
      readInternalAccessConfig({ WEB_AUTH_TRUSTED_PROXIES: "10.0.0.0/64" }),
    ).toThrow(WebAuthConfigurationError);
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
    "[::ffff:192.168.1.7]:443",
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
    "192.168.1.7:invalid",
    "192.168.1.7:65536",
    "192.168.1.7%invalid",
    "[::ffff:192.168.1.7]trailing",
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
    expect(internal({ "x-forwarded-for": "192.168.1.20, 203.0.113.9" })).toBe(
      false,
    );
  });

  test("rejects a forged chain that hides a remote hop in the middle", () => {
    expect(
      internal({
        "x-forwarded-for": "192.168.1.20, 203.0.113.9, 192.168.1.20",
      }),
    ).toBe(false);
  });

  test.each(["cf-connecting-ip", "cf-ray", "cdn-loop", "via", "forwarded"])(
    "rejects a request carrying %s",
    (header) => {
      expect(
        internal({
          "x-forwarded-for": "192.168.1.20",
          [header]: "192.168.1.20",
        }),
      ).toBe(false);
    },
  );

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
