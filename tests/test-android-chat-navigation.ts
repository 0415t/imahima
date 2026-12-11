import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { loadSource } from './helpers/load-source';
import { createChatNotificationResponseHandler, notificationAuthenticationTime } from '../lib/chat-notification-response';
import { jwtSessionId } from '../lib/session-identity';

const user = '11111111-1111-4111-8111-111111111111';
const room = '22222222-2222-4222-8222-222222222222';
const createdAt = Date.parse('2026-12-10T12:00:00Z');
const token = (timestamp = createdAt / 1000 - 3600, iat = createdAt / 1000 - 3600) =>
  `x.${Buffer.from(JSON.stringify({ session_id: 'session-1', iat, amr: [{ method: 'password', timestamp }] })).toString('base64url')}.x`;
const session = { user: { id: user, last_sign_in_at: '2026-12-10T11:00:00Z' }, access_token: token() };
const response = { actionIdentifier: 'default', notification: { request: { identifier: 'cold-launch', content: { data: {
  version: 1, type: 'chat_message', roomId: room, notificationId: '33333333-3333-4333-8333-333333333333',
  messageId: '44444444-4444-4444-8444-444444444444', recipientUserId: user, messageCreatedAt: createdAt,
} } } } };

function fixture() {
  let currentSession = structuredClone(session);
  let navigationKey: string | undefined;
  let revision = 1;
  let registered = false;
  let last: typeof response | null = response;
  let listener: ((value: typeof response) => void) | undefined;
  let cleanup: (() => void) | undefined;
  let effect: (() => (() => void) | undefined) | undefined;
  let reads = 0;
  let registrationRevision = 0;
  let previousDeps: unknown[] | undefined;
  const router = { push: (route: unknown) => routes.push(route) };
  const routes: unknown[] = [];
  const completed = { current: new Set<string>() };
  const component = loadSource<{ AndroidChatNotificationNavigation(props: unknown): void }>('components/android-chat-notification-navigation.tsx', {
    react: { useEffect(value: typeof effect, deps: unknown[]) {
      effect = !previousDeps || deps.some((dep, i) => dep !== previousDeps![i]) ? value : undefined;
      previousDeps = deps;
    }, useRef: () => completed },
    'expo-router': { useRootNavigationState: () => navigationKey ? { key: navigationKey } : undefined,
      useRouter: () => router },
    'expo-notifications': {
      DEFAULT_ACTION_IDENTIFIER: 'default',
      addNotificationResponseReceivedListener(callback: typeof listener) { listener = callback; return { remove() { listener = undefined; } }; },
      async getLastNotificationResponseAsync() { reads++; return last; },
      async clearLastNotificationResponseAsync() { last = null; },
    },
    '@/lib/chat-notification-response': { createChatNotificationResponseHandler, notificationAuthenticationTime },
    '@/lib/groups-api': { getGroup: async () => ({ id: room }) },
    '@/lib/session-identity': { jwtSessionId },
    '@/lib/logout': { logoutFlow: { revision: () => revision, isBlocked: () => false, isAuthenticating: () => false,
      canUseNotification: async () => registered } },
    '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: currentSession }, error: null }) } } },
  });
  const render = () => {
    component.AndroidChatNotificationNavigation({ session: currentSession, revision, registrationRevision });
    if (effect) { cleanup?.(); cleanup = effect(); }
  };
  return { render, routes, getLast: () => last, getReads: () => reads,
    setNavigationReady() { navigationKey = 'mounted-root'; }, setRegistered() { registered = true; registrationRevision++; },
    updateUserFromOtherLogin() { currentSession = { ...currentSession, user: { ...currentSession.user, last_sign_in_at: '2026-12-10T13:00:00Z' }, access_token: token(undefined, createdAt / 1000 + 60) }; },
    signInAgain() { currentSession = { ...currentSession, access_token: token(createdAt / 1000 + 60) }; },
    emit() { listener?.(response); }, dispose() { cleanup?.(); }, changeRevision() { revision++; } };
}

it('waits for navigator mount and registration, then consumes a saved cold-launch response once', async () => {
  const f = fixture();
  f.render(); await setImmediate(); assert.equal(f.getReads(), 0); assert.deepEqual(f.routes, []);
  f.setNavigationReady(); f.render(); await setImmediate();
  assert.deepEqual(f.routes, []); assert.ok(f.getLast());
  f.setRegistered(); f.render(); f.emit(); await setImmediate();
  assert.deepEqual(JSON.parse(JSON.stringify(f.routes)), [{ pathname: '/(tabs)/groups/[id]/chat', params: { id: room } }]);
  assert.equal(f.getLast(), null);
  f.render(); f.emit(); await setImmediate(); assert.equal(f.routes.length, 1);
  f.dispose();
});
it('does not navigate after the captured logout revision changes', async () => {
  const f = fixture(); f.setNavigationReady(); f.setRegistered(); f.render(); f.changeRevision();
  await setImmediate(); assert.deepEqual(f.routes, []); f.dispose();
});
it('keeps the session boundary when another device signs in and this token refreshes', async () => {
  const f = fixture(); f.updateUserFromOtherLogin(); f.setNavigationReady(); f.setRegistered(); f.render();
  await setImmediate(); assert.equal(f.routes.length, 1); f.dispose();
});
it('rejects the prior notification after a new password authentication in the same account', async () => {
  const f = fixture(); f.signInAgain(); f.setNavigationReady(); f.setRegistered(); f.render();
  await setImmediate(); assert.deepEqual(f.routes, []); f.dispose();
});
