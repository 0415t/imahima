import assert from 'node:assert/strict';
import { it } from 'node:test';
import { loadSource } from './helpers/load-source';

function accountApi(options: { nextRevisionAfterFetch?: boolean } = {}) {
  let revision = 4;
  let update: unknown;
  let predicate: unknown;
  let request: { url: string; init?: RequestInit } | undefined;
  const settings = { member_free: true, chat_message: true, free_end: true };
  const api = loadSource<{
    updateDisplayName(name: string): Promise<string>;
    updateNotificationSetting(key: 'member_free' | 'chat_message' | 'free_end', value: boolean): Promise<typeof settings>;
  }>('lib/account-api.ts', {
    '@/lib/api-url': { apiBaseUrl: () => 'http://localhost:3000/api' },
    '@/lib/logout': { logoutFlow: { revision: () => revision, canUseSession: async () => true } },
    '@/lib/supabase': {
      supabase: {
        auth: { getSession: async () => ({ data: { session: { user: { id: 'self', email: 'self@example.test' }, access_token: 'token' } }, error: null }) },
        from: () => ({
          update: (value: unknown) => {
            update = value;
            return { eq: (column: string, id: string) => {
              predicate = [column, id];
              return { select: () => ({ maybeSingle: async () => ({ data: { username: (update as { username: string }).username }, error: null }) }) };
            } };
          },
        }),
      },
    },
  }, {
    fetch: async (url: string, init?: RequestInit) => {
      request = { url, init };
      if (options.nextRevisionAfterFetch) revision += 1;
      return { ok: true, status: 200, json: async () => settings };
    },
  });
  return { api, get update() { return update; }, get predicate() { return predicate; }, get request() { return request; } };
}

it('updates the signed-in profile username through the owner-scoped client query', async () => {
  const testApi = accountApi();
  assert.equal(await testApi.api.updateDisplayName('Name'), 'Name');
  assert.equal(JSON.stringify(testApi.update), JSON.stringify({ username: 'Name' }));
  assert.equal(JSON.stringify(testApi.predicate), JSON.stringify(['id', 'self']));
});

it('patches only the selected notification setting through the local API', async () => {
  const testApi = accountApi();
  await testApi.api.updateNotificationSetting('chat_message', false);
  assert.equal(testApi.request?.url, 'http://localhost:3000/api/profiles/me/notification-settings');
  assert.equal(testApi.request?.init?.method, 'PATCH');
  assert.deepEqual(JSON.parse(String(testApi.request?.init?.body)), { chat_message: false });
  assert.equal((testApi.request?.init?.headers as Record<string, string>).Authorization, 'Bearer token');
});

it('rejects notification settings returned across a logout/session revision', async () => {
  const testApi = accountApi({ nextRevisionAfterFetch: true });
  await assert.rejects(() => testApi.api.updateNotificationSetting('free_end', false), /ログイン状態/);
});

it('returns from account settings to the account page using the shared outline button', () => {
  let destinations: unknown[] = [];
  const react = {
    Fragment: 'fragment',
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useCallback: (callback: (...args: never[]) => unknown) => callback,
    useEffect() {},
    useRef: (initial: unknown) => ({ current: initial }),
    useState(initial: unknown) { return [initial, () => {}]; },
  };
  const screen = loadSource<{ default(): unknown }>('app/(tabs)/account/settings.tsx', {
    react,
    'expo-router': {
      useRouter: () => ({ back() {}, replace: (destination: unknown) => { destinations.push(destination); } }),
      useFocusEffect: (callback: () => unknown) => callback(),
    },
    'react-native': { ActivityIndicator: 'spinner', Modal: 'modal', StyleSheet: { create: (styles: unknown) => styles }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'screen-layout' },
    '@/components/ui/button': { Button: 'common-button' },
    '@/components/ui/switch': { Switch: 'switch' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', muted: '#6b7c76', text: '#203d36', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ email: 'test@example.test' }), getNotificationSettings: async () => ({}), updateNotificationSetting: async () => ({}) },
    '@/lib/logout': { logoutFlow: { revision: () => 0, signOut: async () => ({ error: null }) } },
    '@/lib/operation-lock': loadSource('lib/operation-lock.ts', {}),
  }, { React: react });

  function find(node: unknown): { title: string; variant?: string; onPress(): void } | undefined {
    if (!node || typeof node !== 'object') return;
    const value = node as { type?: unknown; props?: { title?: string; variant?: string; onPress?: () => void }; children?: unknown[] };
    if (value.type === 'common-button' && value.props?.title === '‹ マイページに戻る' && value.props.onPress) {
      return value.props as { title: string; variant?: string; onPress(): void };
    }
    return value.children?.map(find).find(Boolean);
  }

  const back = find(screen.default());
  assert.ok(back, 'the screen should render a shared Button for the back route');
  assert.equal(back.variant, 'outline');
  back.onPress();
  assert.deepEqual(destinations, ['/account']);
});
