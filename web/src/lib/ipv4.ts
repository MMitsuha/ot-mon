const IPV4_PATTERN = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;

/** An IPv4 network stored as a normalized base address plus its netmask. */
export interface Ipv4Network {
  base: number;
  mask: number;
}

/**
 * Parses a canonical dotted-quad address into its 32-bit value. Leading zeros
 * are rejected so no octet can be read as octal by a different parser.
 */
export function parseIpv4(value: string): number | null {
  if (!IPV4_PATTERN.test(value)) return null;

  let address = 0;
  for (const part of value.split(".")) {
    const octet = Number(part);
    if (octet > 255) return null;
    // Multiply instead of shifting: bitwise operators are signed 32-bit.
    address = address * 256 + octet;
  }
  return address;
}

/** Parses `a.b.c.d` or `a.b.c.d/prefix`; a bare address means `/32`. */
export function parseIpv4Network(value: string): Ipv4Network | null {
  const [rawAddress, rawPrefix, ...rest] = value.split("/");
  if (rest.length > 0) return null;

  const base = parseIpv4(rawAddress ?? "");
  if (base === null) return null;

  let prefix = 32;
  if (rawPrefix !== undefined) {
    if (!/^(?:0|[1-9]\d?)$/.test(rawPrefix)) return null;
    prefix = Number(rawPrefix);
    if (prefix > 32) return null;
  }

  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { base: (base & mask) >>> 0, mask };
}

export function parseIpv4Networks(values: readonly string[]): Ipv4Network[] {
  return values.map((value) => {
    const network = parseIpv4Network(value);
    if (!network) throw new Error(`invalid IPv4 network: ${value}`);
    return network;
  });
}

export function addressIsInNetworks(
  address: number,
  networks: readonly Ipv4Network[],
): boolean {
  return networks.some(({ base, mask }) => ((address & mask) >>> 0) === base);
}
