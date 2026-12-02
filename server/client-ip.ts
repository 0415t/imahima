import { isIP } from 'node:net';
import type { Request } from 'express';

// Railway's public edge overwrites X-Real-IP (client copies are discarded), so it is the
// documented source of the client IP. It is honoured only when TRUST_RAILWAY_EDGE_IP=true,
// because anything able to reach the listener directly (e.g. private-network callers) could forge it.
// Otherwise, or when the header is not exactly one valid IP, the socket address is used, which
// can only make buckets coarser, never let a caller choose its own bucket.
export function clientAddress(request: Pick<Request, 'headers' | 'socket'>, env: Record<string, string | undefined> = process.env) {
  const socket = request.socket?.remoteAddress ?? 'unknown';
  if (env.TRUST_RAILWAY_EDGE_IP !== 'true') return socket;
  const header = request.headers['x-real-ip'];
  const value = typeof header === 'string' ? header.trim() : '';
  return isIP(value) ? bucket(value) : socket;
}

// IPv6 clients commonly control a whole /64, so rotating addresses inside it must not evade the limit.
function bucket(address: string) {
  if (isIP(address) !== 6) return address;
  const [head, tail = ''] = address.toLowerCase().split('::');
  if (address.includes('.')) return address;
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = address.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.slice(0, 4).map(group => group.padStart(4, '0')).join(':') + '::/64';
}
