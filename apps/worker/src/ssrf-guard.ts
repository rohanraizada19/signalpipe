import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface DnsResolver {
  resolveAll(hostname: string): Promise<string[]>;
}

const defaultDnsResolver: DnsResolver = {
  async resolveAll(hostname: string): Promise<string[]> {
    const records = await lookup(hostname, { all: true, verbatim: true });
    return records.map((record) => record.address);
  },
};

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map((octet) => Number.parseInt(octet, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === undefined || b === undefined) {
    return true;
  }
  // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8 (loopback), 169.254.0.0/16 (cloud metadata)
  if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)) {
    return true;
  }
  // 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 (CGNAT)
  if ((a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  return false;
}

function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === '::1' || normalized === '::') {
    return true;
  }
  // IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1)
  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice('::ffff:'.length);
    return isIP(mappedV4) === 4 ? isPrivateIpv4(mappedV4) : true;
  }
  // Unique local fc00::/7 and link-local fe80::/10
  return (
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  );
}

/**
 * Returns true if the IP address belongs to a private, loopback, or cloud-metadata range
 * that must not be reachable from customer-supplied webhook URLs.
 */
export function isRestrictedIpAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    return isPrivateIpv4(address);
  }
  if (version === 6) {
    return isPrivateIpv6(address);
  }
  return true;
}

/**
 * Validates that a destination URL is safe against SSRF before sending an outbound webhook.
 * In local dev/demo, set `allowLocalWebhooks: true` to reach localhost receivers.
 */
export async function assertSafeWebhookUrl(
  rawUrl: string,
  allowLocalWebhooks: boolean,
  resolver: DnsResolver = defaultDnsResolver,
): Promise<void> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked webhook URL protocol: ${parsed.protocol}`);
  }

  if (allowLocalWebhooks) {
    return;
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new Error(`Blocked local webhook destination: ${hostname}`);
  }

  if (isIP(hostname) !== 0) {
    if (isRestrictedIpAddress(hostname)) {
      throw new Error(`Blocked restricted IP address: ${hostname}`);
    }
    return;
  }

  const addresses = await resolver.resolveAll(hostname);
  if (addresses.length === 0) {
    throw new Error(`DNS resolution returned no addresses for ${hostname}`);
  }

  for (const address of addresses) {
    if (isRestrictedIpAddress(address)) {
      throw new Error(`Blocked webhook URL resolving to restricted IP (${address})`);
    }
  }
}
