import dns from 'node:dns/promises';
import net from 'node:net';

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a = 0, b = 0] = parts;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
  if (lower.startsWith('fe80:')) return true; // link-local
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice(7);
    if (net.isIP(v4) === 4) return isPrivateIpv4(v4);
  }
  return false;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Enter a valid http:// or https:// URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// links are supported');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0'
  ) {
    throw new Error('Local or private network URLs are not allowed');
  }

  const ipType = net.isIP(host);
  if (ipType === 4 && isPrivateIpv4(host)) {
    throw new Error('Private IP addresses are not allowed');
  }
  if (ipType === 6 && isPrivateIpv6(host)) {
    throw new Error('Private IPv6 addresses are not allowed');
  }

  if (ipType === 0) {
    try {
      const addresses = await dns.lookup(host, { all: true });
      for (const addr of addresses) {
        if (addr.family === 4 && isPrivateIpv4(addr.address)) {
          throw new Error('Resolved host points to a private network address');
        }
        if (addr.family === 6 && isPrivateIpv6(addr.address)) {
          throw new Error('Resolved host points to a private network address');
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('private network')) {
        throw err;
      }
      throw new Error('Could not resolve host for the provided URL');
    }
  }

  return parsed;
}
