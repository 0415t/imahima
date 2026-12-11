import assert from 'node:assert/strict';
import { AuthApiError } from '@supabase/supabase-js';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createApp } from '../server/app';
import type { GroupDependencies, GroupOperation } from '../server/groups';
import type { ChatOperation } from '../server/chat';

it('uses a unique version for every Supabase migration', () => {
  const versions = readdirSync('supabase/migrations').filter(name => name.endsWith('.sql'))
    .map(name => name.split('_')[0]);
  assert.equal(new Set(versions).size, versions.length, 'Supabase migration versions must not collide');
});

const roomId = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
describe('Group API authorization and contracts', () => {
  let server: Server;
  let base: string;
  let deps: GroupDependencies;
  let calls: { operation: GroupOperation; actor: string; args: Record<string, unknown> }[];
  let rateCalls: string[];
  let chatCalls: ChatOperation[];
  beforeEach(async () => {
    calls = []; rateCalls = []; chatCalls = [];
    deps = {
      getUserId: async () => ({ userId: 'actor', error: null }),
      isMember: async () => true,
      getDetails: async (actor, room) => ({ id: room, name: 'Friends', isCreator: actor === 'actor' }),
      consumeRate: async (key) => { rateCalls.push(key); return true; },
      rateSecret: 'test-only-secret',
      execute: async (operation, actor, args) => {
        calls.push({ operation, actor, args });
        return { status: operation === 'create' ? 201 : operation === 'leave' ? 204 : 200, data: { ok: true } };
      },
    };
    const freeUntil = new Date(Date.now() + 60 * 60_000).toISOString();
    server = createServer(createApp({
      getUserId: deps.getUserId,
      authenticateNotificationSession: async () => ({ userId: 'actor', status: 200 }),
      toggleIsFree: async () => ({ isFree: false, error: null }),
      setIsFree: async (_id, isFree) => ({ isFree, freeUntil, error: null }),
      extendIsFree: async () => ({ isFree: true, freeUntil, error: null }),
      extendIsFreeFromNotification: async () => ({ isFree: true, freeUntil, error: null }),
    }, deps, {
      getUserId: token => deps.getUserId(token),
      isMember: (actor, room) => deps.isMember(actor, room),
      execute: async operation => { chatCalls.push(operation); return { status: operation === 'send' ? 201 : 200, data: { ok: true } }; },
    }, undefined, undefined, undefined, { targetEnvironment: 'development' }));
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    base = `http://127.0.0.1:${address.port}/api/groups`;
  });
  afterEach(async () => { server.close(); await once(server, 'close'); });
  const request = (path: string, method = 'GET', body?: unknown) => fetch(base + path, {
    method, headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  it('requires authentication on every route', async () => {
    for (const [path, method] of [['', 'GET'], ['', 'POST'], ['/join', 'POST'], [`/${roomId}`, 'GET'], [`/${roomId}/members`, 'GET'], [`/${roomId}/invite-code`, 'GET'], [`/${roomId}/members/me`, 'DELETE'], [`/${roomId}`, 'PATCH']]) {
      assert.equal((await fetch(base + path, { method })).status, 401);
    }
    assert.equal(calls.length, 0); assert.equal(rateCalls.length, 0);
  });
  it('answers the exact development web preflight before API authentication', async () => {
    const response = await fetch(base, { method: 'OPTIONS', headers: {
      Origin: 'http://localhost:8082',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    } });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:8082');
    assert.match(response.headers.get('access-control-allow-methods') ?? '', /\bPOST\b/);
    assert.match(response.headers.get('access-control-allow-headers') ?? '', /authorization/i);
    assert.match(response.headers.get('access-control-allow-headers') ?? '', /content-type/i);
    assert.equal(await response.text(), '');
    assert.equal(calls.length, 0); assert.equal(rateCalls.length, 0);
  });
  it('does not grant CORS to another origin', async () => {
    const response = await fetch(base, { method: 'OPTIONS', headers: {
      Origin: 'http://localhost:8083', 'Access-Control-Request-Method': 'POST',
    } });
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  });
  it('keeps bearer authentication on actual requests from the allowed origin', async () => {
    const response = await fetch(base, { method: 'POST', headers: {
      Origin: 'http://localhost:8082', 'Content-Type': 'application/json',
    }, body: JSON.stringify({ name: 'test group' }) });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:8082');
    assert.equal(calls.length, 0); assert.equal(rateCalls.length, 0);
  });
  it('does not add CORS permission headers in production', async () => {
    const productionApp = createApp({} as never, undefined, undefined, undefined, undefined, undefined,
      { targetEnvironment: 'production' });
    const productionServer = createServer(productionApp);
    productionServer.listen(0, '127.0.0.1'); await once(productionServer, 'listening');
    try {
      const address = productionServer.address(); assert.ok(address && typeof address !== 'string');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/unknown`, {
        method: 'OPTIONS', headers: { Origin: 'http://localhost:8082', 'Access-Control-Request-Method': 'POST' },
      });
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    } finally {
      productionServer.close(); await once(productionServer, 'close');
    }
  });
  it('rejects invalid authentication before database access', async () => {
    deps.getUserId = async () => ({ userId: null, error: new AuthApiError('test invalid JWT', 403, 'bad_jwt') });
    assert.equal((await request('')).status, 401); assert.equal(calls.length, 0);
  });
  it('derives the creator from auth and ignores forged actor fields', async () => {
    assert.equal((await request('', 'POST', { name: ' Friends ', user_id: 'victim' })).status, 201);
    assert.equal(calls[0].actor, 'actor'); assert.equal(calls[0].args.name, 'Friends');
    assert.equal(calls[0].args.user_id, undefined);
  });
  it('rejects empty and overlong names', async () => {
    for (const name of ['', '   ', 'x'.repeat(31)]) assert.equal((await request('', 'POST', { name })).status, 400);
    assert.equal(calls.length, 0);
  });
  it('accepts 30 Unicode code points and rejects 31 for create and rename', async () => {
    for (const [path, method] of [['', 'POST'], [`/${roomId}`, 'PATCH']]) {
      assert.ok((await request(path, method, { name: '\u{1f600}'.repeat(30) })).ok);
      assert.equal((await request(path, method, { name: '\u{1f600}'.repeat(31) })).status, 400);
      assert.equal((await request(path, method, { name: '\ud800' })).status, 400);
      assert.equal((await request(path, method, { name: 'name\0' })).status, 400);
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[1].operation, 'rename');
  });
  it('permits invitation retrieval for any authenticated member', async () => {
    assert.equal((await request(`/${roomId}/invite-code`)).status, 200);
    assert.equal(calls[0].operation, 'invite');
  });
  it('returns safe JSON for malformed bodies', async () => {
    const response = await fetch(base, { method: 'POST', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' }, body: '{bad' });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Invalid JSON body' });
    assert.equal(calls.length, 0);
  });
  it('preserves legacy invitation code case and excludes forged actor', async () => {
    assert.equal((await request('/join', 'POST', { invite_code: ' Km7Px2 ', user_id: 'victim' })).status, 200);
    assert.equal(calls[0].args.invite_code, 'Km7Px2'); assert.equal(calls[0].actor, 'actor');
    assert.equal(rateCalls.length, 2); assert.ok(rateCalls.every(key => /^[0-9a-f]{64}$/.test(key)));
  });
  it('counts malformed invitations before rejecting them', async () => {
    assert.equal((await request('/join', 'POST', { invite_code: '%' })).status, 400);
    assert.equal(rateCalls.length, 2); assert.equal(calls.length, 0);
  });
  it('blocks both IP and user rate exhaustion without executing joins', async () => {
    let count = 0; deps.consumeRate = async () => ++count % 2 === 1;
    const response = await request('/join', 'POST', { invite_code: 'Km7Px2' });
    assert.equal(response.status, 429); assert.equal(response.headers.get('retry-after'), '60'); assert.equal(calls.length, 0);
  });
  it('fails closed if the shared limiter is unavailable', async () => {
    deps.consumeRate = async () => { throw new Error('secret database details'); };
    const response = await request('/join', 'POST', { invite_code: 'Km7Px2' });
    assert.equal(response.status, 503); assert.ok(!(await response.text()).includes('secret')); assert.equal(calls.length, 0);
  });
  it('checks membership before members, invitation retrieval and leave', async () => {
    deps.isMember = async () => false;
    for (const [path, method] of [[`/${roomId}`, 'GET'], [`/${roomId}/members`, 'GET'], [`/${roomId}/invite-code`, 'GET'], [`/${roomId}/members/me`, 'DELETE'], [`/${roomId}`, 'PATCH']]) {
      assert.equal((await request(path, method)).status, 404);
    }
    assert.equal(calls.length, 0);
  });
  it('returns group metadata and creator status only after current membership is confirmed', async () => {
    const response = await request(`/${roomId}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: roomId, name: 'Friends', is_creator: true });
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });
  it('normalizes uppercase group UUIDs before membership and metadata checks', async () => {
    const uppercase = roomId.toUpperCase();
    let membershipRoom = '';
    let detailsRoom = '';
    deps.isMember = async (_user, room) => { membershipRoom = room; return true; };
    deps.getDetails = async (_user, room) => { detailsRoom = room; return { id: room, name: 'Friends', isCreator: true }; };
    const response = await request(`/${uppercase}`);
    assert.equal(response.status, 200);
    assert.equal(membershipRoom, roomId);
    assert.equal(detailsRoom, roomId);
    assert.deepEqual(await response.json(), { id: roomId, name: 'Friends', is_creator: true });
  });
  it('propagates transactional rename authorization from the transactional RPC', async () => {
    deps.execute = async () => ({ status: 403, data: { error: 'Creator access required' } });
    assert.equal((await request(`/${roomId}`, 'PATCH', { name: 'New name' })).status, 403);
  });
  it('serves authorized members without an environment feature flag', async () => {
    const response = await request(`/${roomId}/members`);
    assert.equal(response.status, 200);
    assert.equal(calls[0].operation, 'members');
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });
  it('still returns 503 when the member RPC is unavailable', async () => {
    deps.execute = async () => { throw new Error('internal database failure'); };
    const response = await request(`/${roomId}/members`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Group service unavailable' });
  });
  it('gets member availability and paginates only as the authenticated actor', async () => {
    assert.equal((await request(`/${roomId}/members?limit=10&offset=20`)).status, 200);
    assert.deepEqual(calls[0], { operation: 'members', actor: 'actor', args: { room_id: roomId, limit: 10, offset: 20 } });
  });
  it('rejects invalid IDs and unbounded pagination', async () => {
    for (const path of ['/invalid/members', '?limit=101', '?offset=-1', '?limit=1&limit=2']) assert.equal((await request(path)).status, 400);
    assert.equal(calls.length, 0);
  });
  it('lists only with auth identity and returns an empty leave response', async () => {
    assert.equal((await request('')).status, 200); assert.equal(calls[0].actor, 'actor');
    const response = await request(`/${roomId}/members/me`, 'DELETE');
    assert.equal(response.status, 204); assert.equal(await response.text(), '');
  });

  it('serves group, timer, notification and all four chat routes in the same app', async () => {
    assert.equal((await request('')).status, 200);
    const root = base.replace(/\/api\/groups$/, '');
    for (const [path, method, body] of [
      ['/api/profiles/me/is-free', 'PUT', { is_free: true, duration_minutes: 30 }],
      ['/api/profiles/me/is-free/extend', 'POST', {}],
      ['/api/profiles/me/is-free/extend-from-notification', 'POST', { claim_id: '12345678-1234-4234-8234-123456789abc' }],
    ] as const) {
      const response = await fetch(root + path, {
        method, headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200, path);
      const data = await response.json();
      assert.equal(data.is_free, true);
    }
    assert.equal((await fetch(root + '/api/notifications/test', { method: 'POST',
      headers: { Authorization: 'Bearer test-token' } })).status, 404);
    assert.deepEqual(calls.map(call => call.operation), ['list']);
    const clientId = '22222222-2222-4222-8222-222222222222';
    for (const [path, method, body, status] of [
      [`/${roomId}/messages`, 'POST', { body: 'combined app', client_message_id: clientId }, 201],
      [`/${roomId}/messages`, 'GET', undefined, 200],
      [`/${roomId}/messages/${clientId}`, 'DELETE', undefined, 200],
      [`/${roomId}/message-events`, 'GET', undefined, 200],
    ] as const) assert.equal((await request(path, method, body)).status, status, path);
    assert.deepEqual(chatCalls, ['send', 'history', 'delete', 'events']);
    assert.deepEqual(calls.map(call => call.operation), ['list']);
  });
});
