import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';

import { normalizeApiBase } from '../lib/api-base';
import { scrubAuthCredentialsFromUrl } from '../lib/auth-url';
import { createApp } from '../server/app';
import { validateServerEnv } from '../server/config';
import { clientAddress } from '../server/client-ip';
import { assertWebRoot, webStatic } from '../server/web';

describe('web and API serving', () => {
  let server: Server;
  let origin: string;
  let root: string;
  const unused = async () => { throw new Error('unexpected dependency call'); };

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'imahima-web-'));
    mkdirSync(join(root, '_expo', 'static', 'js'), { recursive: true });
    mkdirSync(join(root, 'groups', '[id]'), { recursive: true });
    mkdirSync(join(root, 'account'), { recursive: true });
    writeFileSync(join(root, 'index.html'), '<h1>landing</h1>');
    writeFileSync(join(root, 'sign-in.html'), '<h1>sign-in</h1>');
    writeFileSync(join(root, 'account.html'), '<h1>account</h1>');
    writeFileSync(join(root, 'account', 'settings.html'), '<h1>settings</h1>');
    writeFileSync(join(root, 'groups', 'index.html'), '<h1>groups-index</h1>');
    writeFileSync(join(root, 'groups', '[id].html'), '<h1>group-detail</h1>');
    writeFileSync(join(root, 'groups', '[id]', 'chat.html'), '<h1>group-chat</h1>');
    writeFileSync(join(root, 'groups', '[id]', 'invite.html'), '<h1>group-invite</h1>');
    writeFileSync(join(root, 'groups', '[id]', 'leave.html'), '<h1>group-leave</h1>');
    writeFileSync(join(root, 'groups', '[id]', 'settings.html'), '<h1>group-settings</h1>');
    writeFileSync(join(root, '+not-found.html'), '<h1>missing page</h1>');
    writeFileSync(join(root, '_expo', 'static', 'js', 'app-abc.js'), 'console.log(1)');
    writeFileSync(join(root, '.secret'), 'hidden');
    const app = createApp({
      getUserId: async () => ({ userId: 'user', error: null }),
      toggleIsFree: unused, setIsFree: unused, extendIsFree: unused, extendIsFreeFromNotification: unused,
    } as never, undefined, undefined, undefined, undefined, undefined, { webRoot: root });
    server = createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  after(async () => {
    server.close();
    await once(server, 'close');
    rmSync(root, { recursive: true, force: true });
  });

  it('serves the landing page and exported routes with revalidated HTML', async () => {
    for (const [path, body] of [['/', 'landing'], ['/sign-in', 'sign-in'], ['/sign-in.html', 'sign-in']]) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 200, path);
      assert.match(await response.text(), new RegExp(body), path);
      assert.equal(response.headers.get('cache-control'), 'no-cache', path);
      assert.match(response.headers.get('content-type') ?? '', /html/);
    }
  });

  it('serves Expo directory-index and colliding file routes on direct requests and reloads', async () => {
    for (const [path, body] of [
      ['/groups', 'groups-index'], ['/groups/', 'groups-index'],
      ['/account', 'account'], ['/account/', 'account'], ['/account/settings', 'settings'],
    ]) {
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(origin + path, { method });
        assert.equal(response.status, 200, `${method} ${path}`);
        assert.match(response.headers.get('content-type') ?? '', /html/, path);
        assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', path);
        assert.equal(response.headers.get('cache-control'), 'no-cache', path);
        if (method === 'GET') assert.match(await response.text(), new RegExp(body), path);
        else await response.arrayBuffer();
      }
    }
  });

  it('serves only known Expo group dynamic-route templates for UUID paths', async () => {
    const id = '8e009043-58ec-4410-8ade-d3ab89d74eed';
    for (const [path, body] of [
      [`/groups/${id}`, 'group-detail'], [`/groups/${id}/chat`, 'group-chat'],
      [`/groups/${id}/invite`, 'group-invite'], [`/groups/${id}/leave`, 'group-leave'],
      [`/groups/${id}/settings`, 'group-settings'],
    ]) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 200, path);
      assert.match(await response.text(), new RegExp(body), path);
      assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', path);
    }
    for (const path of ['/groups/not-a-uuid', `/groups/${id}/unknown`]) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 404, path);
      assert.match(await response.text(), /missing page/, path);
    }
  });

  it('caches hashed build output as immutable', async () => {
    const response = await fetch(origin + '/_expo/static/js/app-abc.js');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  });

  it('returns the HTML 404 page without any SPA fallback', async () => {
    for (const path of ['/unknown-page', '/home/extra', '/health', '/profiles/me/is-free', '/groups/not-a-uuid', '/.secret']) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 404, path);
      assert.match(await response.text(), /missing page/, path);
      assert.equal(response.headers.get('cache-control'), 'no-store', path);
    }
    assert.equal((await fetch(origin + '/unknown-page', { method: 'POST' })).status, 404);
  });

  it('keeps API responses separate from static files', async () => {
    const health = await fetch(origin + '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    assert.equal(health.headers.get('x-robots-tag'), null);
    for (const [method, path] of [['GET', '/api/unknown'], ['POST', '/api/groups-typo'], ['GET', '/api'], ['GET', '/api/index.html']]) {
      const response = await fetch(origin + path, { method });
      assert.equal(response.status, 404, path);
      assert.match(response.headers.get('content-type') ?? '', /json/, path);
      assert.deepEqual(await response.json(), { error: 'Not found' });
      assert.equal(response.headers.get('x-robots-tag'), null);
    }
  });

  it('keeps API authentication under /api', async () => {
    const response = await fetch(origin + '/api/profiles/me/is-free', { method: 'PUT' });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('x-robots-tag'), null);
    const old = await fetch(origin + '/profiles/me/is-free', { method: 'PUT' });
    assert.equal(old.status, 404);
  });

  it('fails startup checks when the Web export is missing', () => {
    assert.doesNotThrow(() => assertWebRoot(root));
    assert.throws(() => assertWebRoot(join(root, 'missing')), /build:web/);
  });
});

describe('Web indexing control', () => {
  for (const value of [undefined, 'true', 'false', '', 'FALSE', 'invalid']) {
    it(`sets Web headers with WEB_NOINDEX=${String(value)}`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'imahima-noindex-'));
      mkdirSync(join(root, 'groups'), { recursive: true });
      mkdirSync(join(root, 'account'), { recursive: true });
      writeFileSync(join(root, 'index.html'), '<h1>landing</h1>');
      writeFileSync(join(root, 'sign-in.html'), '<h1>sign-in</h1>');
      writeFileSync(join(root, 'account.html'), '<h1>account</h1>');
      writeFileSync(join(root, 'groups', 'index.html'), '<h1>groups</h1>');
      writeFileSync(join(root, '+not-found.html'), '<h1>missing</h1>');
      const app = express();
      app.use(webStatic(root, { WEB_NOINDEX: value }));
      const server = createServer(app);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        for (const path of ['/', '/sign-in', '/account', '/groups', '/missing']) {
          for (const method of ['GET', 'HEAD']) {
            const response = await fetch(origin + path, { method });
            assert.equal(response.status, path === '/missing' ? 404 : 200);
            assert.equal(response.headers.get('x-robots-tag'), value === 'false' ? null : 'noindex, nofollow');
            assert.equal(response.headers.get('cache-control'), path === '/missing' ? 'no-store' : 'no-cache');
            await response.arrayBuffer();
          }
        }
      } finally {
        server.close();
        await once(server, 'close');
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

describe('server environment validation', () => {
  const valid = { SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'x' };

  it('requires the Supabase server settings and never echoes values', () => {
    assert.deepEqual(validateServerEnv(valid).errors, []);
    const result = validateServerEnv({ SUPABASE_SERVICE_ROLE_KEY: 'super-secret' });
    assert.deepEqual(result.errors, ['SUPABASE_URL is required']);
    assert.ok(!JSON.stringify(result).includes('super-secret'));
  });

  it('starts with every notification variable unset', () => {
    assert.deepEqual(validateServerEnv({ ...valid, NODE_ENV: 'production', GROUP_RATE_SECRET: 'y', TRUST_RAILWAY_EDGE_IP: 'true' }),
      { errors: [], warnings: [] });
  });

  it('rejects malformed values and warns about production workers', () => {
    assert.equal(validateServerEnv({ ...valid, PORT: 'abc' }).errors.length, 1);
    assert.equal(validateServerEnv({ ...valid, DEVICE_RECOVERY_CHALLENGE_SECRET: 'short' }).errors.length, 1);
    assert.equal(validateServerEnv({ ...valid, NODE_ENV: 'production', SUPABASE_URL: 'http://insecure.test' }).errors.length, 1);
    const warned = validateServerEnv({ ...valid, NODE_ENV: 'production', CHAT_MESSAGE_NOTIFICATIONS_ENABLED: 'true' });
    assert.ok(warned.warnings.some((message) => message.includes('CHAT_MESSAGE_NOTIFICATIONS_ENABLED')));
    assert.ok(warned.warnings.some((message) => message.includes('PUSH_PRODUCTION_ENABLED') && message.includes('PUSH_EMERGENCY_STOP')));
  });

  it('allows an API-only production runtime only for the exact development Supabase and required security roles', () => {
    const apiOnly = {
      ...valid,
      NODE_ENV: 'production',
      IMAHIMA_SERVER_MODE: 'api-only',
      IMAHIMA_TARGET_ENV: 'development',
      SUPABASE_URL: 'https://wkghgmjennvlcrnuthtd.supabase.co',
      DEVICE_VERIFIER_DATABASE_URL: 'postgresql://imahima_device_api_login.wkghgmjennvlcrnuthtd:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=%2Ftmp%2Fimahima-supabase-db-ca.crt',
      DEVICE_RECOVERY_DATABASE_URL: 'postgresql://imahima_logout_recovery_api_login.wkghgmjennvlcrnuthtd:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=%2Ftmp%2Fimahima-supabase-db-ca.crt',
      SUPABASE_DB_CA_BASE64: 'QQ==',
      DEVICE_RECOVERY_CHALLENGE_SECRET: 'a'.repeat(64),
      TRUST_RAILWAY_EDGE_IP: 'true',
      PUSH_DELIVERY_MODE: 'disabled', PUSH_PRODUCTION_ENABLED: 'false', PUSH_EMERGENCY_STOP: 'true',
      FREE_END_NOTIFICATIONS_ENABLED: 'false', MEMBER_FREE_NOTIFICATIONS_ENABLED: 'false', CHAT_MESSAGE_NOTIFICATIONS_ENABLED: 'false',
    };
    assert.deepEqual(validateServerEnv(apiOnly).errors, []);
    for (const change of [
      { IMAHIMA_TARGET_ENV: undefined },
      { IMAHIMA_TARGET_ENV: 'production' },
      { SUPABASE_URL: 'https://production.example.supabase.co' },
      { SUPABASE_URL: 'https://wkghgmjennvlcrnuthtd.supabase.co/path' },
      { NODE_ENV: 'development' },
      { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
      { DEVICE_VERIFIER_DATABASE_URL: undefined },
      { DEVICE_RECOVERY_DATABASE_URL: undefined },
      { SUPABASE_DB_CA_BASE64: undefined },
      { DEVICE_RECOVERY_CHALLENGE_SECRET: undefined },
      { TRUST_RAILWAY_EDGE_IP: 'false' },
      { CHAT_MESSAGE_NOTIFICATIONS_ENABLED: 'true' },
      { FREE_END_NOTIFICATIONS_ENABLED: undefined },
      { PUSH_EMERGENCY_STOP: undefined },
      { PUSH_PRODUCTION_ENABLED: undefined },
    ]) assert.notDeepEqual(validateServerEnv({ ...apiOnly, ...change }).errors, []);
    assert.deepEqual(validateServerEnv({ ...apiOnly, DEVICE_VERIFIER_DATABASE_URL: 'postgresql://role:secret@db.other.supabase.co/postgres' }).errors.length > 0, true);
    assert.ok(validateServerEnv({ ...apiOnly, DEVICE_RECOVERY_DATABASE_URL: apiOnly.DEVICE_VERIFIER_DATABASE_URL }).errors.length > 0);
    assert.ok(!JSON.stringify(validateServerEnv({ ...apiOnly, DEVICE_RECOVERY_DATABASE_URL: 'postgresql://secret:password@wrong.invalid/db' })).includes('password'));
  });

  it('preserves legacy production combined mode defaults and rejects unknown mode values', () => {
    assert.deepEqual(validateServerEnv({ ...valid, NODE_ENV: 'production', GROUP_RATE_SECRET: 'y', TRUST_RAILWAY_EDGE_IP: 'true' }),
      { errors: [], warnings: [] });
    assert.ok(validateServerEnv({ ...valid, NODE_ENV: 'production', IMAHIMA_SERVER_MODE: 'other' }).errors.length > 0);
    assert.ok(validateServerEnv({ ...valid, NODE_ENV: 'production', IMAHIMA_TARGET_ENV: 'development' }).errors.length > 0);
  });
});

describe('API-only app surface', () => {
  it('serves health and authenticated API routes without mounting Web files', async () => {
    const unused = async () => { throw new Error('unexpected dependency call'); };
    const server = createServer(createApp({ getUserId: unused } as never));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      assert.deepEqual(await (await fetch(`${origin}/api/health`)).json(), { ok: true });
      assert.equal((await fetch(`${origin}/`)).status, 404);
      assert.equal((await fetch(`${origin}/api/profiles/me/is-free`, { method: 'PUT' })).status, 401);
    } finally {
      server.close();
      await once(server, 'close');
    }
  });
});

describe('client API base URL', () => {
  it('adds /api exactly once and joins without losing it', () => {
    assert.equal(normalizeApiBase('https://app.example.test'), 'https://app.example.test/api');
    assert.equal(normalizeApiBase('https://app.example.test/'), 'https://app.example.test/api');
    assert.equal(normalizeApiBase('https://app.example.test/api'), 'https://app.example.test/api');
    assert.equal(normalizeApiBase('https://app.example.test/api/'), 'https://app.example.test/api');
    assert.equal(normalizeApiBase('http://10.0.2.2:3000?x=1#y'), 'http://10.0.2.2:3000/api');
    assert.equal(normalizeApiBase(undefined), undefined);
    assert.equal(normalizeApiBase('  '), undefined);
  });
});

describe('email confirmation URL handling', () => {
  const run = (hash: string) => {
    const calls: string[] = [];
    const removed = scrubAuthCredentialsFromUrl({ pathname: '/sign-in', search: '?a=1', hash },
      { replaceState: (_state, _unused, url) => { calls.push(url); } });
    return { removed, calls };
  };

  it('removes session tokens and errors from the fragment but keeps the page', () => {
    assert.deepEqual(run('#access_token=a&refresh_token=b&type=signup'), { removed: true, calls: ['/sign-in?a=1'] });
    assert.deepEqual(run('#error=access_denied&error_code=otp_expired'), { removed: true, calls: ['/sign-in?a=1'] });
  });

  it('leaves unrelated fragments alone', () => {
    assert.deepEqual(run(''), { removed: false, calls: [] });
    assert.deepEqual(run('#section'), { removed: false, calls: [] });
  });
});

describe('web root under a directory named assets', () => {
  it('still revalidates HTML', async () => {
    const base = mkdtempSync(join(tmpdir(), 'imahima-assets-'));
    const dist = join(base, 'assets', 'dist');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<h1>landing</h1>');
    const unused = async () => { throw new Error('unexpected'); };
    const server = createServer(createApp({ getUserId: unused } as never, undefined, undefined, undefined, undefined, undefined, { webRoot: dist }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
      assert.equal(response.headers.get('cache-control'), 'no-cache');
    } finally {
      server.close();
      await once(server, 'close');
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('client address for IP rate limits', () => {
  const request = (realIp: unknown, socket = '10.0.0.9') =>
    ({ headers: { 'x-real-ip': realIp, 'x-forwarded-for': '6.6.6.6' }, socket: { remoteAddress: socket } }) as never;
  const trusted = { TRUST_RAILWAY_EDGE_IP: 'true' };

  it('ignores forwarding headers unless explicitly enabled', () => {
    assert.equal(clientAddress(request('203.0.113.7'), {}), '10.0.0.9');
    assert.equal(clientAddress(request('203.0.113.7'), { TRUST_RAILWAY_EDGE_IP: 'yes' }), '10.0.0.9');
  });

  it('uses only X-Real-IP when enabled and never X-Forwarded-For', () => {
    assert.equal(clientAddress(request('203.0.113.7'), trusted), '203.0.113.7');
    assert.equal(clientAddress(request(undefined), trusted), '10.0.0.9');
  });

  it('falls back to the socket for malformed or multiple values', () => {
    for (const bad of ['6.6.6.6, 7.7.7.7', 'not-an-ip', '', ['1.1.1.1', '2.2.2.2'], '1.1.1.1:80']) {
      assert.equal(clientAddress(request(bad), trusted), '10.0.0.9', String(bad));
    }
  });

  it('groups IPv6 clients by /64', () => {
    const a = clientAddress(request('2001:db8:1:2::1'), trusted);
    assert.equal(a, clientAddress(request('2001:0db8:0001:0002:ffff::9'), trusted));
    assert.notEqual(a, clientAddress(request('2001:db8:1:3::1'), trusted));
  });
});
