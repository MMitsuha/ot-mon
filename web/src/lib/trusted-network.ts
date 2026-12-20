import {
  addressIsInNetworks,
  type Ipv4Network,
  parseIpv4,
  parseIpv4Network,
  parseIpv4Networks,
} from "@/lib/ipv4";
import { WebAuthConfigurationError } from "@/lib/web-auth";

/**
 * Networks whose clients may use the dashboard without logging in. Every other
 * address, including the remaining RFC 1918 ranges, still needs credentials.
 */
export const INTERNAL_NETWORKS = [
  "192.168.0.0/24",
  "192.168.1.0/24",
  "192.168.5.0/24",
  "192.168.201.0/24",
] as const;

/** Reverse proxies that may append their own hop to `x-forwarded-for`. */
const DEFAULT_TRUSTED_PROXIES = ["127.0.0.0/8"] as const;

/**
 * Presence alone disqualifies the bypass: these headers mean the request
 * crossed a CDN, tunnel, or an unknown proxy, so its socket peer is not the
 * client we would be exempting. A remote attacker cannot strip them.
 * `x-forwarded-server` is deliberately absent: proxies such as Traefik add it
 * to every proxied request, including LAN traffic that never left the network.
 */
const EXTERNAL_HOP_HEADERS = [
  "forwarded",
  "via",
  "cdn-loop",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-worker",
] as const;

/**
 * Alternative client-address headers. A trusted proxy sets them to the real
 * client, so every one that is present has to agree with `x-forwarded-for`.
 */
const CLIENT_IP_HEADERS = [
  "x-real-ip",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
  "fastly-client-ip",
  "fly-client-ip",
] as const;

const MAX_FORWARDED_HOPS = 16;
const MAX_TRUSTED_PROXY_ENTRIES = 16;
const MAX_HEADER_LENGTH = 1024;
const IPV4_MAPPED_PATTERN =
  /^(?:::ffff:|::ffff:0:)(\d{1,3}(?:\.\d{1,3}){3})$/i;

export interface InternalAccessConfig {
  enabled: boolean;
  trustedProxies: readonly Ipv4Network[];
}

/**
 * Extracts an IPv4 address from one forwarded-header element, tolerating the
 * `host:port`, `[v6]:port`, IPv4-mapped, and zone-id forms proxies emit.
 * Anything that is not an IPv4 address - IPv6, garbage, an obfuscated
 * identifier - returns `null` and is treated as external.
 */
export function normalizeForwardedAddress(rawValue: string): number | null {
  let address = rawValue.trim();
  if (!address || address.length > 64) return null;

  if (address.startsWith("[")) {
    const end = address.indexOf("]");
    if (end < 0) return null;
    address = address.slice(1, end);
  } else if (address.split(":").length === 2) {
    address = address.slice(0, address.indexOf(":"));
  }

  const zone = address.indexOf("%");
  if (zone >= 0) address = address.slice(0, zone);

  const mapped = address.match(IPV4_MAPPED_PATTERN);
  if (mapped) address = mapped[1];

  return parseIpv4(address);
}

const COMPILED_INTERNAL_NETWORKS = parseIpv4Networks(INTERNAL_NETWORKS);
const COMPILED_DEFAULT_TRUSTED_PROXIES = parseIpv4Networks(
  DEFAULT_TRUSTED_PROXIES,
);

export function addressIsInternal(address: number): boolean {
  return addressIsInNetworks(address, COMPILED_INTERNAL_NETWORKS);
}

interface InternalAccessEnvironment {
  readonly WEB_AUTH_LAN_BYPASS?: string;
  readonly WEB_AUTH_TRUSTED_PROXIES?: string;
  readonly [key: string]: string | undefined;
}

export function readInternalAccessConfig(
  environment: InternalAccessEnvironment = process.env,
): InternalAccessConfig {
  // Deployments write every optional variable, so an empty value means unset.
  const rawBypass = environment.WEB_AUTH_LAN_BYPASS?.trim();
  if (rawBypass && rawBypass !== "on" && rawBypass !== "off") {
    throw new WebAuthConfigurationError(
      'WEB_AUTH_LAN_BYPASS must be "on" or "off"',
    );
  }

  const rawProxies = environment.WEB_AUTH_TRUSTED_PROXIES?.trim();
  if (!rawProxies) {
    return {
      enabled: rawBypass !== "off",
      trustedProxies: COMPILED_DEFAULT_TRUSTED_PROXIES,
    };
  }

  const entries = rawProxies.split(",").map((entry) => entry.trim());
  if (entries.length > MAX_TRUSTED_PROXY_ENTRIES) {
    throw new WebAuthConfigurationError(
      `WEB_AUTH_TRUSTED_PROXIES cannot list more than ${MAX_TRUSTED_PROXY_ENTRIES} networks`,
    );
  }

  const trustedProxies = entries.map((entry) => {
    const network = parseIpv4Network(entry);
    if (!network) {
      throw new WebAuthConfigurationError(
        `WEB_AUTH_TRUSTED_PROXIES entry "${entry}" is not an IPv4 address or CIDR`,
      );
    }
    return network;
  });

  return { enabled: rawBypass !== "off", trustedProxies };
}

/**
 * Decides whether a request may skip authentication because it came straight
 * from one of {@link INTERNAL_NETWORKS}.
 *
 * The check fails closed. It needs the whole forwarded chain to consist of
 * internal clients and trusted proxies, the nearest non-proxy hop to be
 * internal, and no CDN or tunnel marker anywhere on the request. Forging an
 * internal address therefore only works if the address survives untouched to
 * this server, which is why the public entry point must be a proxy that
 * appends to (or overwrites) `x-forwarded-for` - `cloudflared` does.
 */
export function requestIsFromInternalNetwork(
  headers: Headers,
  config: InternalAccessConfig,
): boolean {
  if (!config.enabled) return false;

  for (const name of EXTERNAL_HOP_HEADERS) {
    if (headers.has(name)) return false;
  }

  const forwardedFor = headers.get("x-forwarded-for");
  if (!forwardedFor || forwardedFor.length > MAX_HEADER_LENGTH) return false;

  const hops = forwardedFor.split(",");
  if (hops.length > MAX_FORWARDED_HOPS) return false;

  const isTrustedProxy = (address: number): boolean =>
    addressIsInNetworks(address, config.trustedProxies);

  let client: number | null = null;
  for (const hop of hops) {
    const address = normalizeForwardedAddress(hop);
    // One unknown or external hop is enough to disqualify the whole chain.
    if (address === null) return false;
    if (!addressIsInternal(address) && !isTrustedProxy(address)) return false;
    if (!isTrustedProxy(address)) client = address;
  }

  if (client === null || !addressIsInternal(client)) return false;

  for (const name of CLIENT_IP_HEADERS) {
    const value = headers.get(name);
    if (value === null) continue;

    const address = normalizeForwardedAddress(value);
    if (address === null) return false;
    if (!addressIsInternal(address) && !isTrustedProxy(address)) return false;
  }

  return true;
}
