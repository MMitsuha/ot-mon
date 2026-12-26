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
const INTERNAL_NETWORKS = [
  "192.168.0.0/24",
  "192.168.1.0/24",
  "192.168.5.0/24",
  "192.168.201.0/24",
] as const;

/** Proxy hops are never proof that a LAN client is present. */
const DEFAULT_TRUSTED_PROXIES = ["127.0.0.0/8"] as const;

/**
 * Presence alone disqualifies the bypass: these headers mean the request
 * crossed a CDN, tunnel, or an unknown proxy, so its socket peer is not the
 * client we would be exempting.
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
const IPV4_MAPPED_PREFIX = /^::ffff:(?:0:)?/i;

export interface InternalAccessConfig {
  trustedProxies: readonly Ipv4Network[];
}

/**
 * Extracts an IPv4 address from one forwarded-header element, tolerating the
 * `host:port`, `[v6]:port` and IPv4-mapped forms proxies emit.
 * Anything that is not an IPv4 address - IPv6, garbage, an obfuscated
 * identifier - returns `null` and is treated as external.
 */
function normalizeForwardedAddress(rawValue: string): number | null {
  const value = rawValue.trim();
  if (!value || value.length > 64) return null;
  const match = value.match(/^(?:\[([^\]]+)\]|([0-9.]+))(?::(\d{1,5}))?$/);
  if (match?.[3] && (Number(match[3]) < 1 || Number(match[3]) > 65535)) {
    return null;
  }
  const address = match?.[1] ?? match?.[2] ?? value;
  return parseIpv4(address.replace(IPV4_MAPPED_PREFIX, ""));
}

const COMPILED_INTERNAL_NETWORKS = parseIpv4Networks(INTERNAL_NETWORKS);
const COMPILED_DEFAULT_TRUSTED_PROXIES = parseIpv4Networks(
  DEFAULT_TRUSTED_PROXIES,
);

function addressIsInternal(address: number): boolean {
  return addressIsInNetworks(address, COMPILED_INTERNAL_NETWORKS);
}

interface InternalAccessEnvironment {
  readonly WEB_AUTH_TRUSTED_PROXIES?: string;
  readonly [key: string]: string | undefined;
}

export function readInternalAccessConfig(
  environment: InternalAccessEnvironment = process.env,
): InternalAccessConfig {
  const rawProxies = environment.WEB_AUTH_TRUSTED_PROXIES?.trim();
  if (!rawProxies) {
    return { trustedProxies: COMPILED_DEFAULT_TRUSTED_PROXIES };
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

  return { trustedProxies };
}

/** Start with the socket peer, before Next.js fills in X-Forwarded-For. */
export function clientAddressChain(
  peer: string | undefined,
  forwarded: string | undefined,
  config: InternalAccessConfig,
): string {
  if (!peer) return "";
  if (forwarded === undefined) return peer;
  const address = normalizeForwardedAddress(peer);
  if (
    address === null ||
    !addressIsInNetworks(address, config.trustedProxies)
  ) {
    // An unrecognised intermediary cannot vouch for a client, even when
    // the intermediary itself is in one of the four LANs.
    return "";
  }
  return forwarded;
}

/**
 * Decides whether a request may skip authentication because it came straight
 * from one of {@link INTERNAL_NETWORKS}.
 *
 * The chain must include a LAN client and only LAN or trusted proxy hops.
 * The ingress must preserve the real client address and external markers.
 */
export function requestIsFromInternalNetwork(
  headers: Headers,
  config: InternalAccessConfig,
): boolean {
  if (EXTERNAL_HOP_HEADERS.some((name) => headers.has(name))) return false;

  const forwardedFor = headers.get("x-forwarded-for");
  if (!forwardedFor || forwardedFor.length > MAX_HEADER_LENGTH) return false;

  const hops = forwardedFor.split(",");
  if (hops.length > MAX_FORWARDED_HOPS) return false;

  const isTrustedProxy = (address: number): boolean =>
    addressIsInNetworks(address, config.trustedProxies);

  let hasClient = false;
  for (const hop of hops) {
    const address = normalizeForwardedAddress(hop);
    if (address === null) return false;
    if (isTrustedProxy(address)) continue;
    // Every non-proxy hop must be internal, including the nearest one.
    if (!addressIsInternal(address)) return false;
    hasClient = true;
  }
  if (!hasClient) return false;

  for (const name of CLIENT_IP_HEADERS) {
    const value = headers.get(name);
    if (value === null) continue;

    const address = normalizeForwardedAddress(value);
    if (address === null) return false;
    if (!addressIsInternal(address) && !isTrustedProxy(address)) return false;
  }

  return true;
}
