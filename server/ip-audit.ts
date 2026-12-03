import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import express, { type ErrorRequestHandler } from 'express';
import { clientAddress } from './client-ip';

export const auditHost = 'dynamic-trust-production-98aaf997.up.railway.app';
type Env = Record<string, string | undefined>;
export function ipAuditConfig(env: Env) {
  if (env.IP_AUDIT_ENABLED === undefined || env.IP_AUDIT_ENABLED === 'false') return undefined;
  const start = Date.parse(env.IP_AUDIT_NOT_BEFORE ?? '');
  const end = Date.parse(env.IP_AUDIT_EXPIRES_AT ?? '');
  const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;
  if (env.IP_AUDIT_ENABLED !== 'true' || !/^[a-f0-9]{64}$/.test(env.IP_AUDIT_TOKEN ?? '') ||
      !utc.test(env.IP_AUDIT_NOT_BEFORE ?? '') || !utc.test(env.IP_AUDIT_EXPIRES_AT ?? '') ||
      !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 30 * 60_000) {
    throw new Error('Invalid IP_AUDIT configuration');
  }
  return { start, end, token: env.IP_AUDIT_TOKEN! };
}

// Temporary, independent of Supabase and existing auth/rate-limit state.
export function ipAuditRouter(env: Env, now = Date.now, monotonic = () => performance.now()) {
  const router = express.Router();
  const config = ipAuditConfig(env);
  const key = randomBytes(32);
  const instance = randomBytes(16).toString('hex');
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const tag = (domain: string, value: string) => createHmac('sha256', key).update(domain + '\0' + value).digest('hex');
  let observations = 0;
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff');
    const token = req.headers['x-imahima-audit-token'];
    // Authentication precedes body parsing. No URL/query credentials or cookies.
    if (!config || now() < config.start || now() >= config.end || req.method !== 'POST' ||
        req.path !== '/' || req.originalUrl.includes('?') || req.headers.origin ||
        typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
        !timingSafeEqual(digest(token), digest(config.token))) {
      res.status(404).json({ error: 'Not found' }); return;
    }
    // Railway terminates TLS before Express. This is a consistency check, not
    // an authenticated edge identity: private callers can forge these headers.
    // Never enable trust proxy or use req.secure as proof of public ingress.
    if (req.headers.host !== auditHost || req.headers['x-forwarded-proto'] !== 'https') {
      res.status(404).json({ error: 'Not found' }); return;
    }
    if (++observations > 128) { res.status(429).json({ error: 'Audit budget exhausted' }); return; }
    next();
  });
  router.post('/', express.json({ limit: '1kb', inflate: false }), (req, res) => {
    if (now() >= config!.end) { res.status(404).json({ error: 'Not found' }); return; }
    if (!req.is('application/json') || !req.body || Array.isArray(req.body) ||
        Object.keys(req.body).some(name => !['expectedIp', 'sentIp'].includes(name)) ||
        !isIP(typeof req.body.expectedIp === 'string' ? req.body.expectedIp : '') ||
        (req.body.sentIp !== undefined && !isIP(typeof req.body.sentIp === 'string' ? req.body.sentIp : ''))) {
      res.status(400).json({ error: 'Invalid audit input' }); return;
    }
    const header = req.headers['x-real-ip'];
    const value = typeof header === 'string' ? header.trim() : '';
    const occurrences = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === 'x-real-ip').length;
    const candidate = clientAddress(req, { TRUST_RAILWAY_EDGE_IP: 'true' });
    const selected = clientAddress(req, env);
    const expected = clientAddress({ headers: { 'x-real-ip': req.body.expectedIp }, socket: req.socket }, { TRUST_RAILWAY_EDGE_IP: 'true' });
    const clock = monotonic();
    // No raw IP, header values, secrets, request body, or stable identifiers.
    res.json({ instance, active: env.TRUST_RAILWAY_EDGE_IP === 'true',
      headerOccurrences: occurrences, headerFamily: isIP(value),
      expectedMatch: value === req.body.expectedIp,
      sentMatch: req.body.sentIp === undefined ? null : value === req.body.sentIp,
      candidateMatch: candidate === expected, selectedMatch: selected === expected,
      sourceTag: tag('source', candidate), selectedTag: tag('source', selected),
      window: Math.floor(clock / 60_000), windowRemainingMs: 60_000 - clock % 60_000,
      expiresAt: new Date(config!.end).toISOString() });
  });
  const safeError: ErrorRequestHandler = (_error, _req, res, _next) => {
    if (!res.headersSent) res.status(400).json({ error: 'Invalid audit input' });
  };
  router.use(safeError);
  return router;
}
