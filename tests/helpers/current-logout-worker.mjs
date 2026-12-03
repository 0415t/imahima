import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, unlink, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import 'tsx';
const { createApp } = await import('../../server/app.ts');
const { createManagedLogout } = await import('../../lib/managed-logout.ts');
const { createDeviceVerifierPool, deviceSigningBytes, deviceVerifierRouter,
  logoutRecoveryRouter, logoutRecoverySigningBytes } = await import('../../server/device-verifier.ts');

// Real routers, dedicated DB roles and the production logout state machine.
// Only native signing/storage and the final Expo transport are test adapters.
export async function currentLogoutWorkerFixture(stack, config, request, allowOrigin) {
  const password = randomBytes(24).toString('hex');
  const recoveryPassword = randomBytes(24).toString('hex');
  stack.query(`CREATE ROLE imahima_device_api_login LOGIN NOINHERIT PASSWORD '${password}';
    GRANT imahima_device_verifier TO imahima_device_api_login WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
    CREATE ROLE imahima_logout_recovery_api_login LOGIN NOINHERIT PASSWORD '${recoveryPassword}';
    GRANT imahima_logout_recovery_verifier TO imahima_logout_recovery_api_login WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;`);
  const relay = await stack.openPostgresRelay();
  const pool = createDeviceVerifierPool(`postgresql://imahima_device_api_login:${password}@127.0.0.1:${relay.port}/postgres?sslmode=disable`);
  const ackPool = createDeviceVerifierPool(`postgresql://imahima_logout_recovery_api_login:${recoveryPassword}@127.0.0.1:${relay.port}/postgres?sslmode=disable`);
  const issuer = 'http://127.0.0.1/auth/v1';
  const auth = createClient(config.url, config.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      assert.equal(url.origin, config.url);
      const headers = new Headers(init?.headers);
      const response = await request(config.url, url.pathname + url.search, {
        method: init?.method ?? 'GET', jwt: headers.get('authorization')?.replace(/^Bearer /, ''),
        ...(init?.body ? { rawBody: init.body } : {}),
      });
      return Response.json(response.data, { status: response.status });
    } },
  });
  const server = createApp({}, undefined, undefined, undefined,
    deviceVerifierRouter(pool, issuer, token => auth.auth.getClaims(token), true),
    logoutRecoveryRouter(ackPool, issuer, randomBytes(32))).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  allowOrigin(origin);
  const directories = [];
  const post = async (action, body, jwt) => (await request(origin, '/api/device-recovery/' + action,
    { method: 'POST', jwt, body, status: 200 })).data;

  async function device(account, token) {
    const installationId = randomUUID();
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('base64url');
    const base = { installationId, keyVersion: '1' };
    const directory = await mkdtemp(join(tmpdir(), 'imahima-issue60-'));
    directories.push(directory);
    const events = [];
    let session, generation, recoveryId;
    const claims = accessToken => JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString());
    const signature = bytes => sign('sha256', bytes, { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const signed = (action, body, target) => {
      const jwt = claims(target.access_token);
      const purpose = action === 'begin-logout' ? 'begin_logout' : action;
      return { ...body, signature: signature(deviceSigningBytes([issuer, jwt.sub, jwt.session_id,
        installationId, purpose, body.purpose ?? purpose, body.keyVersion ?? '1', body.generation ?? null,
        body.operationId ?? null, body.nonce, body.token ?? null, body.platform ?? null,
        body.deviceName ?? null, body.publicKey ?? null])) };
    };
    const challenge = async (purpose, target) => (await post('challenge', signed('challenge', {
      ...base, purpose, nonce: randomBytes(32).toString('base64url'),
    }, target), target.access_token)).nonce;
    const storage = {
      async getItem(key) {
        try { return await readFile(join(directory, encodeURIComponent(key)), 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      },
      async setItem(key, value) {
        await writeFile(join(directory, encodeURIComponent(key)), value);
        if (key === 'worker:logout-v2-request') events.push('request-saved');
      },
      async removeItem(key) {
        try { await unlink(join(directory, encodeURIComponent(key))); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      },
    };
    const api = {
      validateConfiguration() {}, identity: async () => installationId, operationId: randomUUID,
      async ensureInstallation(target) {
        const body = { installationId, publicKey };
        const issued = await post('enrollment-challenge', body, target.access_token);
        await post('enroll-installation', signed('enroll-installation', { ...body, nonce: issued.nonce }, target), target.access_token);
      },
      async open(target) {
        generation = (await post('enroll', signed('enroll', {
          ...base, nonce: await challenge('enroll', target),
        }, target), target.access_token)).result;
        return generation;
      },
      async register(target, _installation, selected, operationId, pushToken) {
        const result = (await post('register', signed('register', {
          ...base, generation: selected, operationId, token: pushToken, platform: 'android',
          nonce: await challenge('register', target),
        }, target), target.access_token)).result;
        assert.equal(result.registered, true);
        assert.equal(result.generation, selected);
      },
      async lookupRegistration() { assert.fail('Unexpected registration ambiguity'); },
      async lookupGeneration() { assert.fail('Unexpected generation ambiguity'); },
      async begin(target, intent) {
        const saved = JSON.parse(await storage.getItem('worker:logout-v2-request'));
        assert.equal(saved.operationId, intent.operationId);
        assert.equal(saved.sessionId, claims(target.access_token).session_id);
        assert.ok(await storage.getItem('worker:logout-v2-intent'));
        const body = { ...base, generation: intent.generation, operationId: intent.operationId,
          nonce: await challenge('begin_logout', target) };
        recoveryId = (await post('begin-logout', signed('begin-logout', body, target), target.access_token)).result.recoveryId;
        events.push('signed-begin');
        return recoveryId;
      },
      async recovery(_installation, action, id) {
        assert.equal(action, 'ack', 'Historical confirm/discover must never run');
        assert.equal(session, null);
        assert.equal(JSON.parse(await storage.getItem('worker:logout-v2')).stage, 'ack');
        const proof = (operation, fields) => ({ ...fields, signature: signature(logoutRecoverySigningBytes([
          issuer, installationId, '1', operation, fields.purpose ?? operation,
          fields.recoveryId ?? null, fields.nonce, fields.issuedAt ?? null,
        ])) });
        const issued = await post('recovery/challenge', proof('challenge', { ...base, recoveryId: id,
          purpose: 'ack', nonce: randomBytes(32).toString('base64url'),
          issuedAt: String(Math.floor(Date.now() / 1000)),
        }));
        const result = (await post('recovery/ack', proof('ack', { ...base, recoveryId: id, nonce: issued.nonce }))).result;
        events.push('signed-ack');
        return result;
      },
    };
    const client = () => createManagedLogout({ storage, prefix: 'worker', api,
      session: async () => session,
      async revoke(target) {
        assert.equal(events.at(-1), 'signed-begin');
        await request(config.url, '/auth/v1/logout?scope=local', { method: 'POST', jwt: target.access_token, status: 204 });
        assert.equal(stack.query(`SELECT count(*) FROM auth.sessions WHERE id='${claims(target.access_token).session_id}';`), '0');
        events.push('auth-revoked');
      },
      async clean(scope) {
        assert.equal(events.at(-1), 'auth-revoked');
        assert.equal(scope.sessionId, claims(session.access_token).session_id);
        assert.equal(JSON.parse(await storage.getItem('worker:logout-v2')).stage, 'clear');
        session = null;
        events.push('local-clean');
      },
    });
    const login = async (owner, pushToken) => {
      session = { user: { id: owner.id }, access_token: await owner.newSession() };
      await client().initialize(session, async () => true);
      await client().save(session, pushToken, async () => true);
      assert.equal(await client().notificationReady(), true);
    };
    await storage.setItem('worker:device-v2-clean', installationId);
    await login(account, token);
    // Initial eligibility fixture: free-end excludes generations newer than its window.
    stack.query(`UPDATE push_private.installation_bindings SET created_at=created_at-interval '20 minutes'
      WHERE installation_id='${installationId}';`);
    return { installation: installationId, token,
      async switchTo(other, replacementToken) {
        const oldGeneration = generation;
        await client().requestLogout();
        // Reconstruct the state machine from the on-disk request before continuing.
        await client().finish(async () => { events.push('notification-cutoff'); });
        assert.deepEqual(events, ['request-saved', 'signed-begin', 'auth-revoked', 'local-clean', 'notification-cutoff', 'signed-ack']);
        assert.equal(await client().availability(), 'ready');
        for (const key of ['logout-v2-request', 'logout-v2', 'logout-v2-intent', 'device-v2']) {
          assert.equal(await storage.getItem('worker:' + key), null);
        }
        assert.equal(stack.query(`SELECT count(*) FROM push_private.logout_recoveries r
          JOIN push_private.installation_bindings b USING(installation_id,generation)
          WHERE r.recovery_id='${recoveryId}' AND r.cleared_at IS NOT NULL
          AND r.client_cleanup_acknowledged_at IS NOT NULL AND b.fenced_at IS NOT NULL
          AND r.scopeless_auth_confirmed_at IS NULL AND b.auth_revocation_confirmed_at IS NULL;`), '1');
        await login(other, replacementToken);
        assert.notEqual(generation, oldGeneration);
        const snapshot = stack.query(`SELECT row_to_json(t) FROM public.user_device_tokens t
          WHERE installation_id='${installationId}';`);
        assert.equal(JSON.parse(snapshot).user_id, other.id);
        console.log(JSON.stringify({ currentLogout: events, historicalConfirmCalls: 0 }));
        return { snapshot, assertUnchanged() {
          assert.equal(stack.query(`SELECT row_to_json(t) FROM public.user_device_tokens t
            WHERE installation_id='${installationId}';`), snapshot);
        } };
      },
    };
  }
  return { device, async stop() {
    const errors = [];
    for (const cleanup of [async () => {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }, () => pool.end(), () => ackPool.end(), ...directories.map(directory => async () => {
      await rm(directory, { recursive: true });
      await assert.rejects(access(directory), { code: 'ENOENT' });
    })]) {
      try { await cleanup(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Current logout fixture cleanup failed');
    console.log('Issue #60: verifier pools, HTTP server and local storage removed');
  } };
}
