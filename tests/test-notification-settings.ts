import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { AuthApiError, createClient } from '@supabase/supabase-js';
import { createApp } from '../server/app';
import { timeoutFetch } from '../server/timeouts';
import { notificationSettingsService, type NotificationSettingsDependencies } from '../server/notification-settings';

const settings = { member_free: true, chat_message: true, free_end: true };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
async function withSettings(deps: NotificationSettingsDependencies, timeout: number,
  check: (url: string) => Promise<void>) {
  const unused = async () => { throw new Error('unused'); };
  const app = createApp({ getUserId: deps.getUserId, toggleIsFree: unused, setIsFree: unused,
    extendIsFree: unused, extendIsFreeFromNotification: unused }, undefined, undefined,
    timeout, undefined, undefined, { notificationSettings: deps });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    await check(`http://127.0.0.1:${address.port}/api/profiles/me/notification-settings`);
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
}
const patchOptions = { method: 'PATCH', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
  body: JSON.stringify({ free_end: false }) };

test('settings PATCH uses independent per-user 30/60 rate limit; GET bypasses it and failures stop writes', async () => {
  let actor = 'self', writes = 0, now = 0;
  const rates = new Map<string, { start: number; count: number }>();
  const keys: string[] = [];
  const deps: NotificationSettingsDependencies = {
    rateSecret: 'test-only', getUserId: async () => ({ userId: actor, error: null }),
    execute: async (_, patch) => { if (patch) writes++; return settings; },
    consumeRate: async (key, maximum) => {
      keys.push(key); assert.equal(maximum, 30);
      const row = rates.get(key);
      const current = row && now - row.start < 60000 ? row : { start: now, count: 0 };
      rates.set(key, current); return ++current.count <= maximum;
    },
  };
  await withSettings(deps, 2000, async url => {
    for (let i = 0; i < 30; i++) assert.equal((await fetch(url, patchOptions)).status, 200);
    const blocked = await fetch(url, patchOptions);
    assert.equal(blocked.status, 429); assert.equal(blocked.headers.get('retry-after'), '60');
    assert.equal(writes, 30);
    const expected = createHmac('sha256', deps.rateSecret).update('notification-settings:patch:user:self').digest('hex');
    assert.ok(keys.every(key => key === expected));
    assert.notEqual(expected, createHmac('sha256', deps.rateSecret).update('create:user:self').digest('hex'));
    const calls = keys.length;
    assert.equal((await fetch(url, { headers: patchOptions.headers })).status, 200);
    assert.equal(keys.length, calls);
    actor = 'other'; assert.equal((await fetch(url, patchOptions)).status, 200);
    assert.notEqual(keys.at(-1), expected);
    actor = 'self'; now = 60000;
    assert.equal((await fetch(url, patchOptions)).status, 200);
    const previous = writes;
    deps.consumeRate = async () => { throw new Error('private rate failure'); };
    const failure = await fetch(url, patchOptions);
    assert.equal(failure.status, 503);
    assert.deepEqual(await failure.json(), { error: 'Notification settings unavailable' });
    assert.equal(writes, previous);
  });
});

for (const [method, phase] of [['PATCH', 'auth'], ['PATCH', 'rate'], ['PATCH', 'update'], ['GET', 'auth'], ['GET', 'update']] as const) {
  test(`settings ${method} deadline bounds stalled ${phase} and prevents later steps`, { timeout: 5000 }, async () => {
    const entered = deferred<void>(), release = deferred<void>();
    let writes = 0, rates = 0;
    const stall = async () => { entered.resolve(); await release.promise; };
    const deps: NotificationSettingsDependencies = {
      rateSecret: 'test-only',
      getUserId: async () => { if (phase === 'auth') await stall(); return { userId: 'self', error: null }; },
      consumeRate: async () => { rates++; if (phase === 'rate') await stall(); return true; },
      execute: async () => { writes++; if (phase === 'update') await stall(); return settings; },
    };
    await withSettings(deps, 150, async url => {
      try {
        const pending = fetch(url, method === 'PATCH' ? patchOptions : { headers: patchOptions.headers }); await entered.promise;
        const response = await pending;
        assert.equal(response.status, 503); assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await response.json(), { error: 'Notification settings unavailable' });
      } finally { release.resolve(); }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(writes, phase === 'update' ? 1 : 0);
      assert.equal(rates, phase === 'auth' || method === 'GET' ? 0 : 1);
    });
  });
}

for (const disconnect of [false, true]) {
  test(`settings ${disconnect ? 'disconnect' : 'timeout'} aborts upstream but GET can observe an already committed update`, { timeout: 5000 }, async () => {
    const started = deferred<void>(), aborted = deferred<void>();
    let committed = { ...settings }, upstreamSignal: AbortSignal | undefined;
    const upstream = timeoutFetch(async (_input, init) => {
      upstreamSignal = init?.signal ?? undefined;
      committed = { ...settings, free_end: false }; // Commit precedes the lost response.
      upstreamSignal?.addEventListener('abort', () => aborted.resolve(), { once: true });
      started.resolve();
      return new Promise<Response>(() => {}); // Even an uncooperative fetch must be bounded.
    }, { auth: 1000, postgrest: 1000 });
    const deps: NotificationSettingsDependencies = {
      rateSecret: 'test-only', getUserId: async () => ({ userId: 'self', error: null }), consumeRate: async () => true,
      execute: async (_, patch) => { if (patch) await upstream('http://synthetic/rest/v1/rpc/settings'); return committed; },
    };
    await withSettings(deps, disconnect ? 2000 : 150, async url => {
      if (disconnect) {
        const req = request(url, patchOptions); req.on('error', () => {}); req.end(patchOptions.body);
        await started.promise; req.destroy();
      } else {
        const response = await fetch(url, patchOptions);
        assert.equal(response.status, 503);
      }
      await aborted.promise; assert.equal(upstreamSignal?.aborted, true);
      const response = await fetch(url, { headers: patchOptions.headers });
      assert.equal(response.status, 200); assert.equal((await response.json()).free_end, false);
    });
  });
}

test('settings service reuses the supplied rate dependencies and trusted actor RPC', async () => {
  const calls: unknown[] = [];
  const client = createClient('http://synthetic', 'synthetic-key', { global: { fetch: async (input, init) => {
    calls.push([String(input), JSON.parse(String(init?.body))]);
    return new Response(JSON.stringify(settings), { headers: { 'Content-Type': 'application/json' } });
  } } });
  const rate = { rateSecret: 'test-only', consumeRate: async () => true };
  // Local server/ and root SDK installs can have different versions. Exercise
  // their shared runtime RPC contract without requiring identical SDK internals.
  const service = notificationSettingsService(client as unknown as Parameters<typeof notificationSettingsService>[0],
    async () => ({ userId: 'self', error: null }), rate);
  assert.equal(service.consumeRate, rate.consumeRate); assert.equal(service.rateSecret, rate.rateSecret);
  assert.deepEqual(await service.execute('self', { free_end: false }), settings);
  assert.deepEqual(calls, [['http://synthetic/rest/v1/rpc/notification_settings_for_user', { p_actor: 'self', p_patch: { free_end: false } }]]);
});

test('notification settings: authenticated partial updates and safe failures', async () => {
  const calls: unknown[] = [];
  const deps: NotificationSettingsDependencies = {
    getUserId: async () => ({ userId: 'self', error: null }),
    consumeRate: async () => true, rateSecret: 'test-only',
    execute: async (actor, patch) => { calls.push([actor, patch]); return { member_free: true, chat_message: false, free_end: true }; },
  };
  const unavailable = async () => { throw new Error('Unused availability dependency'); };
  const app = createApp({ getUserId: deps.getUserId, toggleIsFree: unavailable, setIsFree: unavailable,
    extendIsFree: unavailable, extendIsFreeFromNotification: unavailable }, undefined, undefined,
    undefined, undefined, undefined, { notificationSettings: deps });
  const server = createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/profiles/me/notification-settings`;
    const send = (method: string, body?: unknown, token = 'Bearer test') => fetch(url, {
      method, headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const method of ['GET', 'PATCH']) assert.equal((await send(method, undefined, '')).status, 401);
    assert.equal(calls.length, 0);
    const get = await send('GET'); assert.equal(get.status, 200);
    assert.equal(get.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await get.json(), { member_free: true, chat_message: false, free_end: true });
    assert.equal((await send('PATCH', { chat_message: false })).status, 200);
    assert.deepEqual(calls, [['self', null], ['self', { chat_message: false }]]);
    for (const body of [null, [], {}, { chat_message: null }, { chat_message: 'false' }, { user_id: 'other', free_end: false }, { typo: true }]) {
      assert.equal((await send('PATCH', body)).status, 400);
    }
    assert.equal(calls.length, 2);
    deps.getUserId = async () => ({ userId: null, error: new AuthApiError('bad', 401, 'bad_jwt') });
    assert.equal((await send('GET')).status, 401);
    deps.getUserId = async () => { throw new Error('secret auth detail'); };
    const authFailure = await send('GET'); assert.equal(authFailure.status, 503);
    assert.ok(!(await authFailure.text()).includes('secret'));
    deps.getUserId = async () => ({ userId: 'self', error: null });
    deps.execute = async () => { throw new Error('secret DB detail'); };
    const failure = await send('PATCH', { free_end: false }); assert.equal(failure.status, 503);
    assert.deepEqual(await failure.json(), { error: 'Notification settings unavailable' });
  } finally { server.close(); await once(server, 'close'); }
});
