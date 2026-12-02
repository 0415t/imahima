import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { normalizeApiBase } from '../lib/api-base';
import { scrubAuthCredentialsFromUrl } from '../lib/auth-url';
import { createApp } from '../server/app';
import { validateServerEnv } from '../server/config';
import { assertWebRoot } from '../server/web';

describe('web and API serving', () => {
  let server: Server;
  let origin: string;
  let root: string;
  const unused = async () => { throw new Error('unexpected dependency call'); };

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'imahima-web-'));
    mkdirSync(join(root, '_expo', 'static', 'js'), { recursive: true });
    writeFileSync(join(root, 'index.html'), '<h1>landing</h1>');
    writeFileSync(join(root, 'sign-in.html'), '<h1>sign-in</h1>');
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

  it('caches hashed build output as immutable', async () => {
    const response = await fetch(origin + '/_expo/static/js/app-abc.js');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  });

  it('returns the HTML 404 page without any SPA fallback', async () => {
    for (const path of ['/unknown-page', '/home/extra', '/health', '/profiles/me/is-free', '/groups', '/.secret']) {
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
    for (const [method, path] of [['GET', '/api/unknown'], ['POST', '/api/groups-typo'], ['GET', '/api'], ['GET', '/api/index.html']]) {
      const response = await fetch(origin + path, { method });
      assert.equal(response.status, 404, path);
      assert.match(response.headers.get('content-type') ?? '', /json/, path);
      assert.deepEqual(await response.json(), { error: 'Not found' });
    }
  });

  it('keeps API authentication under /api', async () => {
    const response = await fetch(origin + '/api/profiles/me/is-free', { method: 'PUT' });
    assert.equal(response.status, 401);
    const old = await fetch(origin + '/profiles/me/is-free', { method: 'PUT' });
    assert.equal(old.status, 404);
  });

  it('fails startup checks when the Web export is missing', () => {
    assert.doesNotThrow(() => assertWebRoot(root));
    assert.throws(() => assertWebRoot(join(root, 'missing')), /build:web/);
  });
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
    assert.deepEqual(validateServerEnv({ ...valid, NODE_ENV: 'production', GROUP_RATE_SECRET: 'y' }),
      { errors: [], warnings: [] });
  });

  it('rejects malformed values and warns about production workers', () => {
    assert.equal(validateServerEnv({ ...valid, PORT: 'abc' }).errors.length, 1);
    assert.equal(validateServerEnv({ ...valid, DEVICE_RECOVERY_CHALLENGE_SECRET: 'short' }).errors.length, 1);
    assert.equal(validateServerEnv({ ...valid, NODE_ENV: 'production', SUPABASE_URL: 'http://insecure.test' }).errors.length, 1);
    const warned = validateServerEnv({ ...valid, NODE_ENV: 'production', CHAT_MESSAGE_NOTIFICATIONS_ENABLED: 'true' });
    assert.ok(warned.warnings.some((message) => message.includes('CHAT_MESSAGE_NOTIFICATIONS_ENABLED')));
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
