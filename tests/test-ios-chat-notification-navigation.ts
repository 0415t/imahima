import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { loadSource } from './helpers/load-source';
import { createChatNotificationResponseHandler, notificationAuthenticationTime } from '../lib/chat-notification-response';
import { jwtSessionId } from '../lib/session-identity';

const user = '11111111-1111-4111-8111-111111111111';
const room = '22222222-2222-4222-8222-222222222222';
const createdAt = Date.parse('2026-12-10T12:00:00Z');
const token = `x.${Buffer.from(JSON.stringify({ session_id: 'ios-session', iat: createdAt / 1000 - 3600,
  amr: [{ method: 'password', timestamp: createdAt / 1000 - 3600 }] })).toString('base64url')}.x`;
const session = { user: { id: user }, access_token: token };
const response = { actionIdentifier: 'default', notification: { request: { identifier: 'ios-chat-launch', content: { data: {
  version: 1, type: 'chat_message', roomId: room, notificationId: '33333333-3333-4333-8333-333333333333',
  messageId: '44444444-4444-4444-8444-444444444444', recipientUserId: user, messageCreatedAt: createdAt,
} } } } };

function fixture(platform: string) {
  let navigationKey: string | undefined;
  let listener: ((value: typeof response) => void) | undefined;
  let last: typeof response | null = response;
  let effect: (() => (() => void) | undefined) | undefined;
  let cleanup: (() => void) | undefined;
  let dependencies: unknown[] | undefined;
  const ref = { current: new Set<string>() };
  const routes: unknown[] = [];
  let listenerRegistrations = 0;
  const router = { push(route: unknown) { routes.push(route); } };
  const component = loadSource<{ IosChatNotificationNavigation(props: unknown): null }>(
    'components/ios-chat-notification-navigation.tsx', {
      react: {
        useEffect(next: typeof effect, deps: unknown[]) {
          effect = !dependencies || deps.some((value, index) => value !== dependencies![index]) ? next : undefined;
          dependencies = deps;
        },
        useRef: () => ref,
      },
      'react-native': { Platform: { OS: platform } },
      'expo-router': { useRootNavigationState: () => navigationKey ? { key: navigationKey } : undefined,
        useRouter: () => router },
      'expo-notifications': {
        DEFAULT_ACTION_IDENTIFIER: 'default',
        addNotificationResponseReceivedListener(callback: typeof listener) {
          listenerRegistrations++;
          listener = callback;
          return { remove() { listener = undefined; } };
        },
        async getLastNotificationResponseAsync() { return last; },
        async clearLastNotificationResponseAsync() { last = null; },
      },
      '@/lib/chat-notification-response': { createChatNotificationResponseHandler, notificationAuthenticationTime },
      '@/lib/groups-api': { getGroup: async () => ({ id: room }) },
      '@/lib/session-identity': { jwtSessionId },
      '@/lib/logout': { logoutFlow: { revision: () => 4, isBlocked: () => false, isAuthenticating: () => false,
        canUseNotification: async () => true } },
      '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session }, error: null }) } } },
    });
  const render = () => {
    component.IosChatNotificationNavigation({ session, revision: 4, registrationRevision: 1 });
    if (effect) { cleanup?.(); cleanup = effect(); }
  };
  return {
    render, routes,
    setNavigatorReady() { navigationKey = 'ios-root-mounted'; },
    emit() { listener?.(response); },
    getLast: () => last,
    getListenerRegistrations: () => listenerRegistrations,
    dispose() { cleanup?.(); },
  };
}

it('waits for the iOS root navigator before handling a cold-launch chat notification once', async () => {
  const f = fixture('ios');
  f.render();
  await setImmediate();
  assert.equal(f.getListenerRegistrations(), 0);
  assert.deepEqual(f.routes, []);

  f.setNavigatorReady();
  f.render();
  await setImmediate();
  assert.deepEqual(JSON.parse(JSON.stringify(f.routes)), [
    { pathname: '/(tabs)/groups/[id]/chat', params: { id: room } },
  ]);
  assert.equal(f.getLast(), null);

  f.render();
  f.emit();
  await setImmediate();
  assert.equal(f.routes.length, 1);
  f.dispose();
});

it('does not register or route on Android because this component is iOS-only', async () => {
  const f = fixture('android');
  f.setNavigatorReady();
  f.render();
  await setImmediate();
  assert.equal(f.getListenerRegistrations(), 0);
  assert.deepEqual(f.routes, []);
  f.dispose();
});
