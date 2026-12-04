import os from 'node:os';
import type { IncomingMessage } from 'node:http';
import { extractIpv4Subnet } from '../src/lib/audioSync.ts';

/**
 * Lists non-internal IPv4 addresses on the host machine (Wi-Fi / Ethernet LAN interfaces).
 */
export function getLocalLanAddresses(): string[] {
  const interfaces = os.networkInterfaces();
  const addresses: string[] = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        addresses.push(entry.address);
      }
    }
  }

  return addresses;
}

/**
 * Extracts the best client IP from an incoming HTTP or WebSocket upgrade request.
 */
export function getClientIpFromRequest(req: IncomingMessage): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first.replace(/^::ffff:/i, '');
  } else if (Array.isArray(forwarded) && forwarded.length > 0) {
    const first = forwarded[0]?.split(',')[0]?.trim();
    if (first) return first.replace(/^::ffff:/i, '');
  }

  const remote = req.socket?.remoteAddress ?? null;
  if (!remote) return null;
  return remote.replace(/^::ffff:/i, '');
}

export function getClientSubnetFromRequest(req: IncomingMessage): string | null {
  return extractIpv4Subnet(getClientIpFromRequest(req));
}
