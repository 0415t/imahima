import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { AuthApiError } from '@supabase/supabase-js';
import type { NotificationSettingsDependencies } from '../server/notification-settings';
import { createApp } from '../server/app';

test('notification settings: authenticated partial updates and safe failures', async () => {
  const calls: unknown[] = [];
  const deps: NotificationSettingsDependencies = {
    getUserId: async () => ({ userId: 'self', error: null }),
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
