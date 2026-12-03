import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { Buffer } from 'node:buffer';
import { createServer, request, type Server } from 'node:http';
import { test } from 'node:test';
import { ipAuditConfig, ipAuditRouter, auditHost } from '../server/ip-audit';
import { createApp } from '../server/app';
import { logoutRecoveryRouter } from '../server/device-verifier';
import { validateServerEnv } from '../server/config';
import { observe, rateCase, transport, main as auditClient } from '../scripts/verify-railway-ip.mjs';

const token = 'a'.repeat(64);
const start = Date.parse('2030-01-01T00:10:00Z');
const env = { IP_AUDIT_ENABLED: 'true', IP_AUDIT_TOKEN: token,
  IP_AUDIT_NOT_BEFORE: new Date(start).toISOString(), IP_AUDIT_EXPIRES_AT: new Date(start + 30 * 60_000).toISOString() };
const headers = { host: auditHost, 'x-forwarded-proto': 'https', 'x-imahima-audit-token': token, 'content-type': 'application/json' };
async function listen(app: ReturnType<typeof createApp>) {
  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
async function stop(server: Server) { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
function send(server: Server, path: string, body: unknown, values: Record<string, string | string[]> = headers) {
  return new Promise<{ status: number; text: string; body: Record<string, unknown>; headers: Record<string, unknown> }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: (server.address() as { port: number }).port, path,
      method: 'POST', headers: values, agent: false }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, text, body: JSON.parse(text), headers: res.headers }));
    });
    req.on('error', reject); req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}
const unused = async () => { throw Error('Dependency must not be called'); };
const deps = { getUserId: unused, toggleIsFree: unused, setIsFree: unused, extendIsFree: unused, extendIsFreeFromNotification: unused };

test('audit configuration uses fixed UTC boundaries; restart cannot extend expiry', async () => {
  assert.equal(ipAuditConfig({}), undefined);
  for (const changes of [{ IP_AUDIT_TOKEN: '' }, { IP_AUDIT_ENABLED: 'yes' }, { IP_AUDIT_NOT_BEFORE: '' },
    { IP_AUDIT_EXPIRES_AT: new Date(start + 31 * 60_000).toISOString() }]) {
    assert.throws(() => ipAuditConfig({ ...env, ...changes }), /^Error: Invalid IP_AUDIT configuration$/);
    assert.ok(validateServerEnv({ ...env, ...changes }).errors.includes('Invalid IP_AUDIT configuration'));
  }
  let now = start - 1;
  const app = () => createApp(deps, undefined, undefined, undefined, undefined, undefined,
    { ipAudit: ipAuditRouter(env, () => now) });
  let server = await listen(app());
  try {
    assert.equal((await send(server, '/api/_ip-audit', {})).status, 404);
    now = start;
    assert.equal((await send(server, '/api/_ip-audit', { expectedIp: '203.0.113.1' })).status, 200);
    now = start + 30 * 60_000;
    assert.equal((await send(server, '/api/_ip-audit', {})).status, 404);
    await stop(server); server = await listen(app());
    assert.equal((await send(server, '/api/_ip-audit', {})).status, 404);
  } finally { await stop(server); }
});

test('audit authenticates before parsing, handles Railway TLS termination, and leaks no raw values', async () => {
  let calls = 0;
  const blocked = async () => { calls++; throw Error('Must not use auth/DB'); };
  const app = createApp({ ...deps, getUserId: blocked }, undefined, undefined, undefined, undefined, undefined,
    { ipAudit: ipAuditRouter(env, () => start + 1000, () => 1200) });
  assert.equal(app.get('trust proxy'), false);
  const server = await listen(app);
  try {
    for (const bad of [{ ...headers, 'x-imahima-audit-token': '' }, { ...headers, origin: 'https://untrusted.example' },
      { ...headers, host: 'wrong.example' }, { ...headers, 'x-forwarded-proto': 'http' },
      { ...headers, 'x-forwarded-proto': 'https,http' }]) {
      const result = await send(server, '/api/_ip-audit', '{malformed', bad);
      assert.equal(result.status, 404);
      assert.equal(result.headers['cache-control'], 'no-store');
      assert.equal(result.headers['access-control-allow-origin'], undefined);
    }
    assert.equal((await send(server, '/api/_ip-audit?token=redacted', {})).status, 404);
    assert.equal((await send(server, '/api/_ip-audit', '{bad')).status, 400);
    assert.equal((await send(server, '/api/_ip-audit', 'x'.repeat(2048))).status, 400);
    for (const value of ['203.0.113.1', 'not-an-ip', ['203.0.113.1', '198.51.100.8']]) {
      const result = await send(server, '/api/_ip-audit', { expectedIp: '203.0.113.1', sentIp: '198.51.100.8' },
        { ...headers, 'X-ReAl-Ip': value });
      assert.equal(result.status, 200);
      assert.equal(result.body.expectedMatch, value === '203.0.113.1');
      assert.equal(result.body.headerOccurrences, Array.isArray(value) ? 2 : 1);
      for (const raw of ['203.0.113.1', '198.51.100.8', '127.0.0.1', token, 'not-an-ip']) assert.ok(!result.text.includes(raw));
    }
    assert.equal(calls, 0);
  } finally { await stop(server); }
});

test('active audit shares clientAddress /64 semantics and bounded budget', async () => {
  const server = await listen(createApp(deps, undefined, undefined, undefined, undefined, undefined,
    { ipAudit: ipAuditRouter({ ...env, TRUST_RAILWAY_EDGE_IP: 'true' }, () => start) }));
  try {
    let first: unknown;
    for (const ip of ['2001:db8:1:2::1', '2001:db8:1:2::2']) {
      const r = await send(server, '/api/_ip-audit', { expectedIp: ip }, { ...headers, 'x-real-ip': ip });
      assert.equal(r.body.selectedMatch, true); assert.equal(r.body.selectedTag, r.body.sourceTag);
      if (first) assert.equal(first, r.body.sourceTag); else first = r.body.sourceTag;
    }
    for (let i = 2; i < 128; i++) assert.equal((await send(server, '/api/_ip-audit', { expectedIp: '203.0.113.1' })).status, 200);
    assert.equal((await send(server, '/api/_ip-audit', {})).status, 429);
  } finally { await stop(server); }
});

test('slow audit body cannot obtain observations after the fixed deadline', async () => {
  let now = start;
  const server = await listen(createApp(deps, undefined, undefined, undefined, undefined, undefined,
    { ipAudit: ipAuditRouter(env, () => now) }));
  try {
    const incoming = once(server, 'request');
    let finish!: (status: number) => void;
    let fail!: (error: Error) => void;
    const done = new Promise<number>((resolve, reject) => { finish = resolve; fail = reject; });
    const req = request({ host: '127.0.0.1', port: (server.address() as { port: number }).port,
      method: 'POST', path: '/api/_ip-audit', headers }, res => { res.resume(); res.on('end', () => finish(res.statusCode!)); });
    req.on('error', fail);
    req.write('{"expectedIp":');
    await incoming;
    now = start + 30 * 60_000;
    req.end('"203.0.113.1"}');
    assert.equal(await done, 404);
  } finally { await stop(server); }
});

test('REAL recovery router: invalid keyVersion exercises pair/source boundaries without ANY DB/auth access', async t => {
  // Stable window, no sleeps or wall-clock boundary flakiness.
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  let dbCalls = 0;
  let authCalls = 0;
  const pool = { connect: async () => { dbCalls++; throw Error('DB must not be reached'); },
    query: async () => { dbCalls++; throw Error('DB must not be reached'); } };
  const old = process.env.TRUST_RAILWAY_EDGE_IP;
  process.env.TRUST_RAILWAY_EDGE_IP = 'true';
  const server = await listen(createApp({ ...deps, getUserId: async () => { authCalls++; throw Error('No Auth'); } }, undefined, undefined, undefined, undefined,
    logoutRecoveryRouter(pool as never, 'https://test.invalid/auth/v1', Buffer.alloc(32))));
  const attempt = (ip: string, id: number) => send(server, '/api/device-recovery/recovery/challenge',
    { installationId: `11111111-1111-4111-8111-${String(id).padStart(12, '0')}`, keyVersion: 'invalid' },
    { 'content-type': 'application/json', 'x-real-ip': ip });
  try {
    for (let i = 0; i < 30; i++) assert.equal((await attempt('203.0.113.1', 1)).status, 400);
    const limited = await attempt('203.0.113.1', 1);
    assert.equal(limited.status, 429); assert.equal(limited.headers['retry-after'], '60');
    assert.equal((await attempt('198.51.100.1', 1)).status, 400);
    clock += 65_000; // isolate the source test from every pair-test counter
    for (let i = 0; i < 60; i++) assert.equal((await attempt('203.0.113.1', i + 1)).status, 400);
    assert.equal((await attempt('203.0.113.1', 61)).status, 429);
    assert.equal((await attempt('198.51.100.1', 1)).status, 400);
    clock += 65_000;
    assert.equal((await attempt('203.0.113.1', 1)).status, 400);
    assert.equal(dbCalls, 0);
    assert.equal(authCalls, 0);
  } finally {
    if (old === undefined) delete process.env.TRUST_RAILWAY_EDGE_IP; else process.env.TRUST_RAILWAY_EDGE_IP = old;
    await stop(server);
  }
});

test('probe transports pin TLS/host, preserve H1 duplicates and H2 values, never send the token to recovery', async () => {
  for (const protocol of ['h1', 'h2']) {
    const captures: { path: string; headers: Record<string, unknown> | string[] }[] = [];
    const response = () => Object.assign(new EventEmitter(), { setEncoding() {}, destroy() {} });
    const drivers = {
      request: (url: URL, options: { rejectUnauthorized: boolean; headers: string[]; agent: { keepAlive: boolean } }, callback: (res: unknown) => void) => {
        assert.equal(url.origin, `https://${auditHost}`); assert.equal(options.rejectUnauthorized, true);
        assert.equal(options.agent.keepAlive, false);
        captures.push({ path: url.pathname, headers: options.headers });
        return Object.assign(new EventEmitter(), { end() {
          const res = Object.assign(response(), { statusCode: 200, headers: {} });
          callback(res); queueMicrotask(() => { res.emit('data', '{}'); res.emit('end'); });
        } });
      },
      connect: (url: string, options: { rejectUnauthorized: boolean }) => {
        assert.equal(url, `https://${auditHost}`); assert.equal(options.rejectUnauthorized, true);
        return Object.assign(new EventEmitter(), { destroy() {}, request(fields: Record<string, unknown>) {
          captures.push({ path: fields[':path'] as string, headers: fields });
          const stream = response();
          return Object.assign(stream, { end() { queueMicrotask(() => {
            stream.emit('response', { ':status': 200 }); stream.emit('data', '{}'); stream.emit('end'); stream.emit('close');
          }); } });
        } });
      },
    };
    const io = transport(token, 4, protocol, drivers as never);
    try {
      await io.send('/api/_ip-audit', {}, ['X-Real-IP', '203.0.113.7', 'x-real-ip', '198.51.100.8']);
      await io.send('/api/device-recovery/recovery/challenge', { keyVersion: 'invalid' });
      assert.ok(JSON.stringify(captures[0].headers).includes(token));
      assert.ok(!JSON.stringify(captures[1].headers).includes(token));
      assert.ok(JSON.stringify(captures[0].headers).includes(auditHost));
      await assert.rejects(io.send('https://untrusted.example', {}));
    } finally { io.close(); }
  }
});

test('audit client refuses unsafe configuration before networking; observation rejects spoofing', async () => {
  await assert.rejects(auditClient(['observe', '4', 'off'], { NODE_TLS_REJECT_UNAUTHORIZED: '0' }));
  await assert.rejects(auditClient(['pair', '4', 'off'], {}));
  let calls = 0;
  await assert.rejects(observe(async () => { calls++; return { status: 200, body: {
    active: false, headerOccurrences: 1, headerFamily: 4, expectedMatch: false, candidateMatch: false,
  } }; }, '203.0.113.1', false));
  assert.equal(calls, 1);
  const waits: number[] = [];
  const response = { active: true, expectedMatch: true, selectedMatch: true, instance: 'one', sourceTag: 'a',
    window: 1, windowRemainingMs: 50_000, expiresAt: new Date(Date.now() + 300_000).toISOString() };
  let attempts = 0;
  const run = await rateCase(async (path: string) => {
    if (path.includes('_ip-audit')) return { status: 200, body: response };
    attempts++;
    return { status: attempts <= 30 ? 400 : 429, retryAfter: '60' };
  }, '203.0.113.1', 'pair', async (ms: number) => { waits.push(ms); });
  assert.deepEqual(waits, [65_000]); assert.equal(attempts, 32); assert.equal(run.baseline.instance, 'one');
  let snapshots = 0;
  let count = 0;
  await assert.rejects(rateCase(async (path: string) => {
    if (path.includes('_ip-audit')) return { status: 200, body: { ...response, window: ++snapshots } };
    return { status: ++count <= 60 ? 400 : 429, retryAfter: '60' };
  }, '203.0.113.1', 'source', async () => {}), /RATE_WINDOW_OR_INSTANCE_CHANGED_INCONCLUSIVE/);
});
