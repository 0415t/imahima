import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createChatNotificationResponseHandler, notificationAuthenticationTime, type ChatNotificationSession } from '../lib/chat-notification-response';

const user = '11111111-1111-4111-8111-111111111111';
const room = '22222222-2222-4222-8222-222222222222';
const notificationId = '33333333-3333-4333-8333-333333333333';
const messageId = '44444444-4444-4444-8444-444444444444';
const createdAt = Date.parse('2026-12-10T12:00:00Z');
for (const amr of [undefined, [], [{ method: 'token_refresh', timestamp: 1730000000 }],
  [{ method: 'password', timestamp: 0 }], [{ method: 'password', timestamp: -1 }],
  [{ method: 'password', timestamp: '1730000000' }], [{ method: 'password', timestamp: 0.5 }],
  [{ method: 'password', timestamp: Number.MAX_SAFE_INTEGER }]]) {
  it(`fails closed for absent or invalid password authentication metadata ${JSON.stringify(amr)}`, () => {
    const jwt = `x.${Buffer.from(JSON.stringify({ iat: 1730000000, amr })).toString('base64url')}.x`;
    assert.ok(Number.isNaN(notificationAuthenticationTime(jwt)));
  });
}
it('uses the password event rather than newer refresh or MFA events, without a JWT iat fallback', () => {
  const jwt = `x.${Buffer.from(JSON.stringify({ iat: 1730001000, name: '試験', amr: [
    { method: 'totp', timestamp: 1730000500 }, { method: 'password', timestamp: 1730000000 },
  ] })).toString('base64url')}.x`;
  assert.equal(notificationAuthenticationTime(jwt), 1730000000000);
  assert.ok(Number.isNaN(notificationAuthenticationTime('invalid')));
});
const response = (extra: Record<string, unknown> = {}, actionIdentifier = 'expo.modules.notifications.actions.DEFAULT') => ({
  actionIdentifier, notification: { request: { identifier: 'android-response', content: { data: {
    version: 1, type: 'chat_message', roomId: room, notificationId, messageId,
    recipientUserId: user, messageCreatedAt: createdAt, ...extra,
  } } } },
});
function fixture() {
  let current: ChatNotificationSession | null = { userId: user, sessionId: 'session-1', revision: 1, signedInAt: createdAt - 60_000 };
  let ready = true;
  let allowed = true;
  let lookup = async (_roomId: string) => ({ id: room });
  const routes: string[] = [];
  const checks: string[] = [];
  const handler = createChatNotificationResponseHandler({
    defaultAction: 'expo.modules.notifications.actions.DEFAULT',
    currentSession: async () => current && { ...current },
    isReady: () => ready,
    canUseNotification: async time => { assert.equal(time, createdAt); return allowed; },
    getGroup: async id => { checks.push(id); return lookup(id); },
    navigate: id => { routes.push(id); },
  });
  return { handler, routes, checks, setSession(value: typeof current) { current = value; },
    setReady(value: boolean) { ready = value; }, setAllowed(value: boolean) { allowed = value; },
    setLookup(value: typeof lookup) { lookup = value; } };
}

it('opens the authorized group once for simultaneous launch and listener responses', async () => {
  const f = fixture();
  await Promise.all([f.handler(response()), f.handler(response())]);
  await f.handler(response());
  assert.deepEqual(f.routes, [room]);
  assert.deepEqual(f.checks, [room]);
});
it('defers cold launch until both the authenticated navigator and managed registration are ready', async () => {
  const f = fixture(); f.setReady(false);
  assert.equal(await f.handler(response()), 'deferred');
  assert.deepEqual(f.checks, []);
  f.setReady(true); f.setAllowed(false);
  assert.equal(await f.handler(response()), 'deferred');
  assert.deepEqual(f.routes, []);
  f.setAllowed(true);
  assert.equal(await f.handler(response()), 'handled');
  assert.deepEqual(f.routes, [room]);
});
it('does not navigate without a current authenticated session', async () => {
  const f = fixture(); f.setSession(null);
  await f.handler(response()); assert.deepEqual(f.routes, []); assert.deepEqual(f.checks, []);
});
it('rejects a delayed old-account notification even when both accounts share the room', async () => {
  const f = fixture();
  f.setSession({ userId: '55555555-5555-4555-8555-555555555555', sessionId: 'session-2', revision: 2, signedInAt: createdAt - 10 });
  assert.equal(await f.handler(response()), 'ignored'); assert.deepEqual(f.checks, []);
});
it('rejects an old notification after logout and sign-in to the same account', async () => {
  const f = fixture();
  f.setSession({ userId: user, sessionId: 'session-2', revision: 3, signedInAt: createdAt + 60_000 });
  assert.equal(await f.handler(response()), 'ignored'); assert.deepEqual(f.routes, []);
});
for (const extra of [
  { roomId: '../account' }, { roomId: [room] }, { roomId: '' }, { roomId: null },
  { notificationId: 'bad' }, { messageId: 'bad' }, { version: 2 }, { type: 'free_end' },
  { recipientUserId: undefined }, { messageCreatedAt: undefined }, { messageCreatedAt: 'today' },
  { messageCreatedAt: Infinity }, { messageCreatedAt: 0 },
]) it(`rejects malformed or legacy routing data ${JSON.stringify(extra)}`, async () => {
  const f = fixture(); assert.equal(await f.handler(response(extra)), 'ignored');
  assert.deepEqual(f.routes, []); assert.deepEqual(f.checks, []);
});
it('leaves extension actions and unrelated notifications to the existing handler', async () => {
  const f = fixture(); assert.equal(await f.handler(response({}, 'extend_30')), 'ignored');
  assert.equal(await f.handler(null), 'ignored'); assert.deepEqual(f.checks, []);
});
for (const failure of ['not-member', 'unavailable', 'wrong-group']) it(`does not navigate on ${failure}`, async () => {
  const f = fixture();
  f.setLookup(async () => { if (failure === 'wrong-group') return { id: messageId }; throw new Error(failure); });
  assert.equal(await f.handler(response()), 'deferred'); assert.deepEqual(f.routes, []);
});
for (const change of ['account', 'session', 'revision', 'unmount']) it(`discards a membership result after ${change} changes`, async () => {
  const f = fixture();
  f.setLookup(async () => {
    if (change === 'unmount') f.setReady(false);
    else f.setSession({ userId: change === 'account' ? messageId : user,
      sessionId: change === 'session' ? 'session-2' : 'session-1', revision: change === 'revision' ? 2 : 1, signedInAt: createdAt - 60_000 });
    return { id: room };
  });
  await f.handler(response()); assert.deepEqual(f.routes, []);
});
it('permits a later retry when the membership request fails', async () => {
  const f = fixture(); f.setLookup(async () => { throw new Error('offline'); });
  await f.handler(response()); f.setLookup(async () => ({ id: room }));
  await f.handler(response()); assert.deepEqual(f.routes, [room]);
});
