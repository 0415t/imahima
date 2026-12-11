import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { it } from 'node:test';
import { loadSource } from './helpers/load-source';
import type { ChatMessage } from '../lib/chat-state';
import { createChatRequestState } from '../lib/chat-request-state';
import { normalizeInviteCode } from '../lib/group-form-validation';
import { createOperationLock, getSharedOperationLock } from '../lib/operation-lock';

function createFocusedScreen(path: string, modules: Record<string, unknown>, globals: Record<string, unknown> = {}, routerOverrides: Record<string, unknown> = {}) {
  let cursor = 0;
  let callbackCursor = 0;
  let effectCursor = 0;
  const states: unknown[] = [];
  const callbacks: { deps: unknown[]; value: unknown }[] = [];
  const effects: { deps: unknown[]; cleanup?: () => void }[] = [];
  let focused: (() => (() => void) | undefined) | undefined;
  let cleanup: (() => void) | undefined;
  const react = {
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [states[index], (next: unknown) => { states[index] = typeof next === 'function' ? (next as (value: unknown) => unknown)(states[index]) : next; }];
    },
    useRef(initial: unknown) { const index = cursor++; return (states[index] ??= { current: initial }) as { current: unknown }; },
    useCallback<T>(value: T, deps: unknown[]) {
      const index = callbackCursor++;
      const old = callbacks[index];
      if (!old || old.deps.length !== deps.length || deps.some((dep, i) => !Object.is(dep, old.deps[i]))) callbacks[index] = { deps, value };
      return callbacks[index].value as T;
    },
    useEffect(effect: () => void | (() => void), deps: unknown[] = []) {
      const index = effectCursor++;
      const old = effects[index];
      if (!old || old.deps.length !== deps.length || deps.some((dep, i) => !Object.is(dep, old.deps[i]))) {
        old?.cleanup?.();
        const cleanup = effect();
        effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      }
    },
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
  };
  const screen = loadSource<{ default(): unknown }>(path, {
    ...modules,
    '@/lib/availability-events': { subscribeAvailabilityChanged: () => () => {}, ...(modules['@/lib/availability-events'] as object | undefined) },
    '@/lib/operation-lock': { getSharedOperationLock, ...(modules['@/lib/operation-lock'] as object | undefined) },
    '@/lib/logout': { logoutFlow: { revision: () => 0 }, ...(modules['@/lib/logout'] as object | undefined) },
    '@/lib/home-state': { isEffectivelyFree: (isFree: boolean, freeUntil: string | null, now = Date.now()) => Boolean(isFree && (freeUntil === null || Date.parse(freeUntil) > now)), ...(modules['@/lib/home-state'] as object | undefined) },
    react,
    'expo-router': { useRouter: () => ({ back() {}, push() {}, replace() {} }), useLocalSearchParams: () => ({ id: 'group-1' }), useFocusEffect(effect: () => (() => void) | undefined) {
      if (focused !== effect) { cleanup?.(); focused = effect; cleanup = effect(); }
    }, ...routerOverrides },
  }, { React: react, ...globals });
  return {
    render() { cursor = 0; callbackCursor = 0; effectCursor = 0; return screen.default(); },
    blur() { cleanup?.(); cleanup = undefined; focused = undefined; },
    refocus() { cursor = 0; callbackCursor = 0; screen.default(); },
    unmount() { cleanup?.(); cleanup = undefined; focused = undefined; effects.forEach(effect => effect.cleanup?.()); },
  };
}

function flatten(node: unknown): { type?: unknown; props?: Record<string, unknown>; children?: unknown[] }[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== 'object') return [];
  const item = node as { type?: unknown; props?: Record<string, unknown>; children?: unknown[] };
  return [item, ...(item.children ?? []).flatMap(flatten)];
}

it('does not let an older groups-list retry overwrite the latest response', async () => {
  const pending: ((value: { id: string; name: string; member_count: number; free_count: number }[]) => void)[] = [];
  let calls = 0;
  const screen = createFocusedScreen('app/(tabs)/groups/index.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/groups/group-card': { GroupCard: 'group-card' }, '@/components/screen-layout': { ScreenLayout: 'screen-layout' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', surface: '#fff', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { listGroups: () => {
      calls++;
      if (calls === 1) return Promise.reject(new Error('offline'));
      return new Promise(resolve => pending.push(resolve));
    } },
  });
  const tree = () => screen.render();
  try {
    tree(); await setImmediate();
    const retry = flatten(tree()).find(node => node.type === 'pressable' && typeof node.props?.onPress === 'function');
    assert.ok(retry);
    (retry.props?.onPress as () => void)();
    (retry.props?.onPress as () => void)();
    pending[1]([{ id: 'new', name: 'Newest', member_count: 1, free_count: 0 }]);
    await setImmediate();
    pending[0]([{ id: 'old', name: 'Stale', member_count: 1, free_count: 0 }]);
    await setImmediate();
    assert.match(JSON.stringify(tree()), /Newest/);
    assert.doesNotMatch(JSON.stringify(tree()), /Stale/);
  } finally { screen.unmount(); }
});

it('waits for a profile edit before fetching account data while group count loads independently', async () => {
  const profileLock = getSharedOperationLock('account:profile-edit');
  assert.equal(profileLock.acquire(), true);
  let profileReads = 0;
  let groupCountReads = 0;
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => { profileReads++; return { profile: { id: 'self', username: 'Fresh', is_free: false, free_until: null }, email: 'me@example.test' }; } },
    '@/lib/groups-api': { countGroups: async () => { groupCountReads++; return 4; } },
    '@/lib/operation-lock': { getSharedOperationLock },
    '@/lib/home-state': { isEffectivelyFree: () => false },
  });
  try {
    screen.render(); await setImmediate();
    assert.equal(profileReads, 0, 'account profile must wait for the in-flight edit');
    assert.equal(groupCountReads, 1, 'profile locking must not block the independent group-count request');
    profileLock.release(); await setImmediate(); await setImmediate();
    assert.equal(profileReads, 1);
    assert.match(JSON.stringify(screen.render()), /Fresh/);
  } finally { profileLock.release(); screen.unmount(); }
});

it('does not start a profile read after focus and authentication change while waiting for an edit', async () => {
  const profileLock = getSharedOperationLock('account:profile-edit');
  assert.equal(profileLock.acquire(), true);
  let revision = 1, profileReads = 0;
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => { profileReads++; return { profile: { id: 'self', username: 'Stale' }, email: '' }; } },
    '@/lib/groups-api': { countGroups: async () => 0 }, '@/lib/operation-lock': { getSharedOperationLock },
    '@/lib/logout': { logoutFlow: { revision: () => revision } },
  });
  try {
    screen.render(); screen.blur(); revision++;
    profileLock.release(); await setImmediate();
    assert.equal(profileReads, 0, 'the queued read must recheck focus and auth revision after waiting');
    assert.doesNotMatch(JSON.stringify(screen.render()), /Stale/);
  } finally { profileLock.release(); screen.unmount(); }
});

it('waits for an in-flight notification write before loading settings and ignores blurred results', async () => {
  const lock = getSharedOperationLock('account:notification-settings');
  assert.equal(lock.acquire(), true);
  let profileReads = 0, preferenceReads = 0, revision = 1;
  let resolvePreferences!: (value: { member_free: boolean; chat_message: boolean; free_end: boolean }) => void;
  const screen = createFocusedScreen('app/(tabs)/account/settings.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Modal: 'modal', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/switch': { Switch: 'switch' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', surface: '#fff', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': {
      getAccountProfile: async () => { profileReads++; return { profile: { username: 'Me' }, email: 'me@example.test' }; },
      getNotificationSettings: () => { preferenceReads++; return new Promise(resolve => { resolvePreferences = resolve; }); },
      updateNotificationSetting: async () => ({ member_free: true, chat_message: true, free_end: true }),
    },
    '@/lib/operation-lock': { getSharedOperationLock },
    '@/lib/logout': { logoutFlow: { revision: () => revision, signOut: async () => ({}) } },
  });
  try {
    screen.render(); await setImmediate();
    assert.equal(preferenceReads, 0, 'the initial GET must wait for the pending PATCH lock');
    lock.release(); await setImmediate(); await setImmediate();
    assert.equal(preferenceReads, 1);
    screen.blur(); revision++;
    resolvePreferences({ member_free: true, chat_message: true, free_end: true });
    await setImmediate(); await setImmediate();
    assert.equal(profileReads, 1);
    assert.doesNotMatch(JSON.stringify(screen.render()), /"value":true/, 'a response from the previous focus/auth generation must not populate switches');
  } finally { lock.release(); screen.unmount(); }
});

it('does not navigate after group creation finishes on a blurred screen and releases the shared lock', async () => {
  let finish!: (value: { group: { id: string; name: string } }) => void;
  let navigations = 0;
  const lock = getSharedOperationLock('group:create');
  const screen = createFocusedScreen('app/(tabs)/groups/create.tsx', {
    'react-native': { Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { createGroup: () => new Promise(resolve => { finish = resolve; }) },
    '@/lib/group-form-validation': { normalizeGroupName: (name: string) => name },
  }, {}, { useRouter: () => ({ back() {}, push() {}, replace() { navigations++; } }) });
  try {
    const tree = flatten(screen.render());
    const field = tree.find(node => node.type === 'text-field');
    (field!.props!.onChangeText as (name: string) => void)('demo');
    const submit = flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.onPress === 'function');
    (submit!.props!.onPress as () => void)();
    assert.equal(lock.isLocked(), true);
    screen.blur(); finish({ group: { id: 'g1', name: 'demo' } }); await setImmediate(); await setImmediate();
    assert.equal(navigations, 0);
    assert.equal(lock.isLocked(), false);
  } finally { screen.unmount(); }
});

it('does not navigate after group leave completes on a blurred screen and releases the lock', async () => {
  let finish!: () => void;
  let navigations = 0;
  const lock = getSharedOperationLock('group:leave:group-1');
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/leave.tsx', {
    'react-native': { StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { leaveGroup: () => new Promise<void>(resolve => { finish = resolve; }) },
  }, {}, { useRouter: () => ({ back() {}, push() {}, replace() { navigations++; } }) });
  try {
    const button = flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.onPress === 'function');
    (button!.props!.onPress as () => void)();
    assert.equal(lock.isLocked(), true);
    screen.blur(); finish(); await setImmediate(); await setImmediate();
    assert.equal(navigations, 0);
    assert.equal(lock.isLocked(), false);
  } finally { screen.unmount(); }
});

it('shows an expired group member as not free while keeping unlimited availability on', async () => {
  let now = Date.parse('2026-12-08T00:00:00Z');
  const callbacks: (() => void)[] = [];
  const delays: number[] = [];
  const cleared: number[] = [];
  const FakeDate = class extends Date { static now() { return now; } };
  const screen = createFocusedScreen('app/(tabs)/groups/[id].tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': {
      getGroup: async () => ({ id: 'group-1', name: 'Group', is_creator: false }),
      getGroupMembers: async () => ({ members: [
        { id: 'timed', username: 'Timed', is_free: true, free_until: new Date(now + 10_000).toISOString() },
        { id: 'unlimited', username: 'Unlimited', is_free: true, free_until: null },
      ], evaluated_at: new Date(now).toISOString() }),
    },
    '@/lib/home-state': { isEffectivelyFree: (isFree: boolean | null, until: string | null, clock: number) => Boolean(isFree && (until === null || Date.parse(until) > clock)) },
  }, { Date: FakeDate, setTimeout(callback: () => void, delay: number) { callbacks.push(callback); delays.push(delay); return callbacks.length - 1; }, clearTimeout(id: number) { cleared.push(id); } });
  try {
    screen.render(); await setImmediate();
    const before = JSON.stringify(screen.render());
    assert.match(before, /いま暇/);
    assert.equal(callbacks.length, 1, 'a focused screen with a timed member should schedule a local clock');
    assert.equal(delays[0], 10_000);
    now += 10_001; callbacks[0]();
    const after = JSON.stringify(screen.render());
    assert.match(after, /いまは暇じゃない/);
    assert.match(after, /Unlimited/);
    assert.match(after, /いま暇/);
  } finally { screen.unmount(); }
  assert.deepEqual(cleared, [0], 'the screen clock must stop on blur');
});

it('does not schedule a group availability timer for members with unlimited or off status', async () => {
  const callbacks: (() => void)[] = [];
  const screen = createFocusedScreen('app/(tabs)/groups/[id].tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getGroup: async () => ({ id: 'group-1', name: 'Group', is_creator: false }), getGroupMembers: async () => ({ members: [
      { id: 'unlimited', username: 'Unlimited', is_free: true, free_until: null },
      { id: 'off', username: 'Off', is_free: false, free_until: null },
    ], evaluated_at: new Date().toISOString() }) },
    '@/lib/home-state': { isEffectivelyFree: (isFree: boolean | null, until: string | null, clock: number) => Boolean(isFree && (until === null || Date.parse(until) > clock)) },
  }, { setTimeout(callback: () => void) { callbacks.push(callback); return callbacks.length - 1; }, clearTimeout() {} });
  try { screen.render(); await setImmediate(); screen.render(); assert.equal(callbacks.length, 0); }
  finally { screen.unmount(); }
});

it('recomputes retained group member expiry when returning after the old timer was cleared', async () => {
  let now = Date.parse('2026-12-08T00:00:00Z');
  let groupLoads = 0;
  const callbacks: (() => void)[] = [];
  const FakeDate = class extends Date { static now() { return now; } };
  const screen = createFocusedScreen('app/(tabs)/groups/[id].tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': {
      getGroup: async () => { if (++groupLoads > 1) throw new Error('offline'); return { id: 'group-1', name: 'Group', is_creator: false }; },
      getGroupMembers: async () => ({ members: [{ id: 'timed', username: 'Timed', is_free: true, free_until: new Date(now + 10_000).toISOString() }] }),
    },
    '@/lib/home-state': { isEffectivelyFree: (isFree: boolean | null, until: string | null, clock: number) => Boolean(isFree && (until === null || Date.parse(until) > clock)) },
  }, { Date: FakeDate, setTimeout(callback: () => void) { callbacks.push(callback); return callbacks.length - 1; }, clearTimeout() {} });
  try {
    screen.render(); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /いま暇/);
    screen.blur();
    now += 10_001;
    screen.refocus(); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /いまは暇じゃない/);
  } finally { screen.unmount(); }
  assert.equal(callbacks.length, 1);
});

it('keeps account availability on until its finite deadline, then updates locally and clears the timer on blur', async () => {
  let now = Date.parse('2026-12-08T00:00:00Z');
  const callbacks: (() => void)[] = [];
  const delays: number[] = [];
  const cleared: number[] = [];
  const FakeDate = class extends Date { static now() { return now; } };
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'screen-layout' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ profile: { id: 'self', username: 'Me', is_free: true, free_until: new Date(now + 10_000).toISOString() }, email: 'me@example.test' }) },
    '@/lib/groups-api': { countGroups: async () => 0 },
    '@/lib/home-state': { isEffectivelyFree: (isFree: boolean | null, until: string | null, clock: number) => Boolean(isFree && (until === null || Date.parse(until) > clock)) },
  }, { Date: FakeDate, setTimeout(callback: () => void, delay: number) { callbacks.push(callback); delays.push(delay); return callbacks.length - 1; }, clearTimeout(id: number) { cleared.push(id); } });
  try {
    screen.render(); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /暇ON/);
    assert.equal(callbacks.length, 1);
    assert.equal(delays[0], 10_000);
    now += 10_001; callbacks[0]();
    assert.match(JSON.stringify(screen.render()), /暇OFF/);
  } finally { screen.unmount(); }
  assert.deepEqual(cleared, [], 'a fired one-shot timer is already released');
});

it('does not schedule an account availability timer for unlimited time', async () => {
  const callbacks: (() => void)[] = [];
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'screen-layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ profile: { id: 'self', username: 'Me', is_free: true, free_until: null }, email: 'me@example.test' }) },
    '@/lib/groups-api': { countGroups: async () => 0 },
    '@/lib/home-state': { isEffectivelyFree: (isFree: boolean | null, until: string | null, clock: number) => Boolean(isFree && (until === null || Date.parse(until) > clock)) },
  }, { setTimeout(callback: () => void) { callbacks.push(callback); return callbacks.length - 1; }, clearTimeout() {} });
  try { screen.render(); await setImmediate(); screen.render(); assert.equal(callbacks.length, 0); }
  finally { screen.unmount(); }
});

it('does not expose a previous group invite code immediately after the route id changes', async () => {
  let routeId = 'group-1';
  let finishSecond!: (value: { invite_code: string }) => void;
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/invite.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Platform: { OS: 'web' }, Share: { share: async () => ({}) }, StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getInviteCode: (id: string) => id === 'group-1' ? Promise.resolve({ invite_code: 'OLD123' }) : new Promise(resolve => { finishSecond = resolve; }) },
    '@/lib/invite-sharing': { shareInviteMessage: async () => 'shared' },
  }, {}, { useLocalSearchParams: () => ({ id: routeId }) });
  try {
    screen.render(); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /OLD123/);
    routeId = 'group-2';
    const switched = JSON.stringify(screen.render());
    assert.doesNotMatch(switched, /OLD123/);
    assert.match(switched, /spinner/);
    finishSecond({ invite_code: 'NEW456' }); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /NEW456/);
  } finally { screen.unmount(); }
});

it('ignores a previous group invite request that completes after the new group request', async () => {
  let routeId = 'group-1';
  let resolveFirst!: (value: { invite_code: string }) => void;
  let resolveSecond!: (value: { invite_code: string }) => void;
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/invite.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Platform: { OS: 'web' }, Share: { share: async () => ({}) }, StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getInviteCode: (id: string) => id === 'group-1' ? new Promise(resolve => { resolveFirst = resolve; }) : new Promise(resolve => { resolveSecond = resolve; }) },
    '@/lib/invite-sharing': { shareInviteMessage: async () => 'shared' },
  }, {}, { useLocalSearchParams: () => ({ id: routeId }) });
  try {
    screen.render();
    routeId = 'group-2'; screen.render();
    resolveSecond({ invite_code: 'NEW456' }); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /NEW456/);
    resolveFirst({ invite_code: 'OLD123' }); await setImmediate();
    const tree = JSON.stringify(screen.render());
    assert.match(tree, /NEW456/);
    assert.doesNotMatch(tree, /OLD123/);
  } finally { screen.unmount(); }
});

it('keeps a share result scoped to its original group when navigation changes during sharing', async () => {
  let routeId = 'group-1';
  let finishShare!: (result: 'copied') => void;
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/invite.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Platform: { OS: 'web' }, Share: { share: async () => ({}) }, StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getInviteCode: async (id: string) => ({ invite_code: id === 'group-1' ? 'OLD123' : 'NEW456' }) },
    '@/lib/invite-sharing': { shareInviteMessage: () => new Promise(resolve => { finishShare = resolve; }) },
  }, {}, { useLocalSearchParams: () => ({ id: routeId }) });
  try {
    screen.render(); await setImmediate();
    const share = flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.onPress === 'function' && node.props?.disabled !== true);
    assert.ok(share);
    (share.props?.onPress as () => void)();
    routeId = 'group-2'; screen.render(); await setImmediate();
    finishShare('copied'); await setImmediate();
    const tree = JSON.stringify(screen.render());
    assert.match(tree, /NEW456/);
    assert.doesNotMatch(tree, /OLD123/);
    assert.equal(flatten(screen.render()).filter(node => node.props?.accessibilityRole === 'alert').length, 0);
  } finally { screen.unmount(); }
});

it('preserves chat retry identity and a new draft across send completion races', async () => {
  const attempts: { body: string; id: string; resolve(): void; reject(reason: Error): void }[] = [];
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/chat.tsx', {
    'react-native': { ActivityIndicator: 'spinner', KeyboardAvoidingView: 'keyboard', Modal: 'modal', Platform: { OS: 'web' }, Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: (value: unknown) => value }, Text: 'text', TextInput: 'input', useWindowDimensions: () => ({ width: 400 }), View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', surface: '#fff', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/chat-api': {
      createClientMessageId: (() => { let value = 0; return () => `test-${++value}`; })(),
      getChatHistory: async () => ({ sync_event_seq: '0', messages: [] }),
      getChatUpdates: async () => ({ next_after_event_seq: '0', has_more: false, messages: [] }),
      sendChatMessage: (_roomId: string, body: string, id: string) => new Promise<void>((resolve, reject) => { attempts.push({ body, id, resolve, reject }); }),
      deleteChatMessage: async () => ({ message: null }),
    },
    '@/lib/chat-state': { formatMessageTime: () => '12:00', mergeMessageStates: (current: ChatMessage[], updates: ChatMessage[]) => [...current, ...updates] },
    '@/lib/chat-request-state': { createChatRequestState },
    '@/lib/groups-api': { getGroup: async () => ({ id: 'group-1', name: 'Group', is_creator: false }), getGroupMembers: async () => ({ members: [] }) },
    '@/lib/logout': { logoutFlow: { canUseSession: async () => true } },
    '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'self' } } }, error: null }) } } },
  }, { setInterval() { return 1; }, clearInterval() {}, setTimeout() { return 1; }, clearTimeout() {} });
  const settle = async () => { for (let i = 0; i < 5; i++) await setImmediate(); };
  const changeDraft = (value: string) => {
    const input = flatten(screen.render()).find(node => node.type === 'input');
    assert.ok(input?.props?.onChangeText);
    (input.props.onChangeText as (next: string) => void)(value);
  };
  const submit = () => {
    const button = flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.onPress === 'function');
    assert.ok(button?.props?.onPress);
    (button.props.onPress as () => void)();
  };
  try {
    screen.render(); await settle();

    changeDraft('same body'); submit(); await settle();
    assert.equal(attempts.length, 1);
    attempts[0].reject(new Error('offline')); await settle();
    screen.blur(); screen.refocus(); await settle();
    const returnedDraft = flatten(screen.render()).find(node => node.type === 'input');
    assert.equal(returnedDraft?.props?.value, 'same body', 'blur/refocus of the same room must preserve the retryable draft');
    submit(); await settle();
    assert.equal(attempts[1].id, attempts[0].id, 'retrying the unchanged draft must retain its id');
    attempts[1].reject(new Error('offline')); await settle();

    changeDraft('edited body'); submit(); await settle();
    assert.notEqual(attempts[2].id, attempts[1].id, 'an edited body must receive a new id');
    attempts[2].reject(new Error('offline')); await settle();

    changeDraft(''); changeDraft('edited body'); submit(); await settle();
    assert.notEqual(attempts[3].id, attempts[2].id, 'clearing and composing the same text again must receive a new id');
    attempts[3].resolve(); await settle();

    changeDraft('pending body'); submit(); await settle();
    changeDraft('new draft while sending');
    attempts[4].resolve(); await settle();
    const inputAfterOldSend = flatten(screen.render()).find(node => node.type === 'input');
    assert.equal(inputAfterOldSend?.props?.value, 'new draft while sending', 'an older completion must not clear a newer draft');
    submit(); await settle();
    assert.notEqual(attempts[5].id, attempts[4].id);
    attempts[5].resolve(); await settle();

    changeDraft('same in-flight body'); submit(); await settle();
    changeDraft(''); changeDraft('same in-flight body');
    assert.notEqual(attempts[6].id, attempts[4].id);
    attempts[6].resolve(); await settle();
    const retypedDraft = flatten(screen.render()).find(node => node.type === 'input');
    assert.equal(retypedDraft?.props?.value, 'same in-flight body', 'an older success must not clear a newly composed identical body');
    submit(); await settle();
    assert.notEqual(attempts[7].id, attempts[6].id, 'the newly composed identical body must receive a fresh id');
    attempts[7].reject(new Error('offline')); await settle();
    submit(); await settle();
    assert.equal(attempts[8].id, attempts[7].id, 'retrying that same new composition must retain its id');
    attempts[8].resolve(); await settle();
  } finally { screen.unmount(); }
});

it('waits for the shared group rename lock before loading group details', async () => {
  const lock = getSharedOperationLock('group-rename:group-1');
  assert.equal(lock.acquire(), true);
  let detailsReads = 0;
  const screen = createFocusedScreen('app/(tabs)/groups/[id].tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getGroup: async () => { detailsReads++; return { id: 'group-1', name: 'Renamed', is_creator: true }; }, getGroupMembers: async () => ({ members: [] }) },
    '@/lib/operation-lock': { getSharedOperationLock }, '@/lib/home-state': { isEffectivelyFree: () => false },
  }, { setTimeout() { return 1; }, clearTimeout() {} });
  try {
    screen.render(); await setImmediate();
    assert.equal(detailsReads, 0);
    lock.release(); await setImmediate(); await setImmediate();
    assert.equal(detailsReads, 1);
    assert.match(JSON.stringify(screen.render()), /Renamed/);
  } finally { lock.release(); screen.unmount(); }
});

it('keeps account actions available when the separate group count request fails', async () => {
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ profile: { id: 'self', username: 'Me', is_free: false, free_until: null }, email: 'me@example.test' }) },
    '@/lib/groups-api': { countGroups: async () => { throw new Error('groups unavailable'); } },
    '@/lib/home-state': { isEffectivelyFree: () => false },
  });
  try {
    screen.render(); await setImmediate();
    const nodes = flatten(screen.render());
    assert.ok(nodes.some(node => node.type === 'button' && String(node.props?.title).includes('プロフィール')));
    assert.ok(nodes.some(node => node.type === 'pressable' && JSON.stringify(node.children).includes('設定')));
    assert.ok(nodes.some(node => node.type === 'text' && JSON.stringify(node.children).includes('取得できませんでした')));
  } finally { screen.unmount(); }
});

it('does not publish a group count after the authentication revision changes before UI commit', async () => {
  let revision = 1;
  let finishCount!: (value: number) => void;
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    'expo-router': { useRouter: () => ({ push() {} }) },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ profile: { id: 'self', username: 'Me', is_free: false, free_until: null }, email: 'me@example.test' }) },
    '@/lib/groups-api': { countGroups: () => new Promise(resolve => { finishCount = resolve; }) },
    '@/lib/home-state': { isEffectivelyFree: () => false },
    '@/lib/logout': { logoutFlow: { revision: () => revision } },
  });
  try {
    screen.render(); await setImmediate();
    finishCount(999);
    revision++;
    await setImmediate();
    const tree = JSON.stringify(screen.render());
    assert.doesNotMatch(tree, /999/, 'a count from the prior auth revision must never appear');
  } finally { screen.unmount(); }
});

it('refreshes account availability on the shared event and unsubscribes on blur', async () => {
  let listener: (() => void) | undefined;
  let reads = 0;
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ profile: { id: 'self', username: 'Me', is_free: ++reads > 1, free_until: null }, email: 'me@example.test' }) },
    '@/lib/groups-api': { countGroups: async () => 0 }, '@/lib/home-state': { isEffectivelyFree: (isFree: boolean) => isFree },
    '@/lib/availability-events': { subscribeAvailabilityChanged: (next: () => void) => { listener = next; return () => { listener = undefined; }; } },
  });
  try {
    screen.render(); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /暇OFF/);
    listener?.(); await setImmediate();
    assert.match(JSON.stringify(screen.render()), /暇ON/);
    screen.blur();
    assert.equal(listener, undefined);
  } finally { screen.unmount(); }
});

it('clears an account availability timer on blur before the expiry callback fires', async () => {
  const cleared: unknown[] = [];
  const screen = createFocusedScreen('app/(tabs)/account.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ profile: { id: 'self', username: 'Me', is_free: true, free_until: new Date(Date.now() + 60_000).toISOString() }, email: 'me@example.test' }) },
    '@/lib/groups-api': { countGroups: async () => 0 }, '@/lib/home-state': { isEffectivelyFree: () => true },
  }, { setTimeout() { return 42; }, clearTimeout(id: unknown) { cleared.push(id); } });
  screen.render(); await setImmediate(); screen.blur();
  assert.deepEqual(cleared, [42]);
  screen.unmount();
});

it('disables profile name editing while the profile save is in flight', async () => {
  let complete!: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const screen = createFocusedScreen('app/(tabs)/account/profile.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/account-api': { getAccountProfile: async () => ({ profile: { username: 'Me' } }), updateDisplayName: async () => pending },
    '@/lib/display-name': { normalizeDisplayName: (value: string) => value }, '@/lib/operation-lock': { getSharedOperationLock },
    '@/lib/logout': { logoutFlow: { revision: () => 1 } },
  }, {}, { useRouter: () => ({ back() {}, replace() {} }) });
  try {
    screen.render(); await setImmediate(); await setImmediate();
    let field = flatten(screen.render()).find(node => node.type === 'text-field');
    assert.ok(field?.props?.onChangeText);
    (field.props.onChangeText as (value: string) => void)('Updated');
    field = flatten(screen.render()).find(node => node.type === 'text-field');
    (field?.props?.onSubmitEditing as () => void)();
    field = flatten(screen.render()).find(node => node.type === 'text-field');
    assert.equal(field?.props?.editable, false);
  } finally { complete!(); screen.unmount(); }
});

it('does not uppercase case-sensitive invite codes in the join field', () => {
  const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), useState: (initial: unknown) => [initial, () => {}], useRef: (initial: unknown) => ({ current: initial }), useCallback: <T>(callback: T) => callback };
  const page = loadSource<{ default(): unknown }>('app/(tabs)/groups/join.tsx', {
    react,
    'expo-router': { useRouter: () => ({ back() {}, replace() {} }), useFocusEffect: (effect: () => () => void) => { effect(); } },
    'react-native': { Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'screen-layout' }, '@/components/ui/button': { Button: 'button' },
    '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { joinGroup: async () => ({ group: { id: 'id', name: 'name' } }) },
    '@/lib/group-form-validation': { normalizeInviteCode: (value: string) => value },
    '@/lib/operation-lock': { createOperationLock },
  }, { React: react });
  const nodes = flatten(page.default());
  const field = nodes.find(node => node.type === 'text-field');
  assert.equal(field?.props?.autoCapitalize, 'none');
});

it('synchronously blocks duplicate group joins from button and keyboard and releases after completion', async () => {
  let joins = 0;
  let finishJoin!: (value: { group: { id: string; name: string } }) => void;
  const pending = new Promise<{ group: { id: string; name: string } }>(resolve => { finishJoin = resolve; });
  const screen = createFocusedScreen('app/(tabs)/groups/join.tsx', {
    'react-native': { Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { joinGroup: () => { joins++; return pending; } },
    '@/lib/group-form-validation': { normalizeInviteCode },
    '@/lib/operation-lock': { createOperationLock },
  });
  try {
    const initial = flatten(screen.render());
    const field = initial.find(node => node.type === 'text-field');
    assert.ok(field?.props?.onChangeText);
    (field.props.onChangeText as (value: string) => void)('Ab12CD');
    const entered = flatten(screen.render());
    const submit = entered.find(node => node.type === 'button' && typeof node.props?.onPress === 'function');
    const enteredField = entered.find(node => node.type === 'text-field');
    assert.ok(submit?.props?.onPress); assert.ok(enteredField?.props?.onSubmitEditing);
    (submit.props.onPress as () => void)();
    (enteredField.props.onSubmitEditing as () => void)();
    assert.equal(joins, 1, 'all entry points must share the synchronous lock');
    const during = flatten(screen.render()).find(node => node.type === 'text-field');
    assert.equal(during?.props?.editable, false);
    finishJoin({ group: { id: 'id', name: 'Group' } }); await setImmediate();
    const afterCompletion = flatten(screen.render()).find(node => node.type === 'text-field');
    (afterCompletion?.props?.onSubmitEditing as () => void)();
    assert.equal(joins, 2, 'the lock is released after the request settles');
  } finally { screen.unmount(); }
});

it('blocks duplicate group renames synchronously and allows another save after success', async () => {
  const saves: (() => void)[] = [];
  let requests = 0;
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/settings.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getGroup: async () => ({ id: 'group-1', name: 'Group', is_creator: true }), renameGroup: () => { requests++; return new Promise<void>(resolve => saves.push(resolve)); } },
    '@/lib/group-form-validation': { normalizeGroupName: (value: string) => value },
    '@/lib/operation-lock': { createOperationLock, getSharedOperationLock },
  });
  const submit = () => flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean' && typeof node.props?.onPress === 'function');
  try {
    screen.render(); await setImmediate();
    const save = submit()?.props?.onPress as () => void;
    save(); save();
    assert.equal(requests, 1, 'a second synchronous submit must not start a second RPC');
    assert.equal(submit()?.props?.disabled, true);
    saves[0](); await setImmediate();
    assert.equal(submit()?.props?.disabled, false);
    (submit()?.props?.onPress as () => void)();
    assert.equal(requests, 2, 'the lock must be released after a successful save');
    saves[1](); await setImmediate();
    assert.equal(submit()?.props?.disabled, false);
  } finally { screen.unmount(); }
});

it('shares a pending group rename lock across blur and screen remount, then releases it to the focused screen', async () => {
  const saves: (() => void)[] = [];
  let requests = 0;
  let groupRequests = 0;
  let groupName = 'Group';
  const groupLoads: ((group: { id: string; name: string; is_creator: boolean }) => void)[] = [];
  const modules = {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': {
      getGroup: () => { groupRequests++; return new Promise(resolve => groupLoads.push(resolve)); },
      renameGroup: (_id: string, name: string) => { requests++; return new Promise<void>(resolve => saves.push(() => { groupName = name; resolve(); })); },
    },
    '@/lib/group-form-validation': { normalizeGroupName: (value: string) => value },
    '@/lib/operation-lock': { createOperationLock, getSharedOperationLock },
  };
  let routeChanges = 0;
  const createScreen = () => createFocusedScreen('app/(tabs)/groups/[id]/settings.tsx', modules, {}, { useRouter: () => ({ back() {}, push() {}, replace() { routeChanges++; } }) });
  const first = createScreen();
  const submit = (screen: ReturnType<typeof createScreen>) => flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean' && typeof node.props?.onPress === 'function');
  let second: ReturnType<typeof createScreen> | undefined;
  try {
    first.render();
    groupLoads[0]({ id: 'group-1', name: groupName, is_creator: true });
    await setImmediate();
    const firstField = flatten(first.render()).find(node => node.type === 'text-field');
    (firstField?.props?.onChangeText as (value: string) => void)('Name A');
    (submit(first)?.props?.onPress as () => void)();
    assert.equal(requests, 1);
    first.unmount();

    second = createScreen();
    second.render();
    assert.equal(groupRequests, 1, 'the remounted screen must wait for the in-flight save before reading group data');
    assert.equal(submit(second), undefined, 'the remounted screen must not expose saving until refreshed creator data arrives');
    assert.equal(requests, 1, 'a remount must not reset the group-scoped lock');

    saves[0](); await setImmediate();
    assert.equal(groupRequests, 2, 'the screen must read group data again after save completion');
    assert.equal(submit(second), undefined, 'saving must stay unavailable until the refreshed group data arrives');
    groupLoads[1]({ id: 'group-1', name: groupName, is_creator: true });
    await setImmediate();
    assert.equal(flatten(second.render()).find(node => node.type === 'text-field')?.props?.value, 'Name A');
    assert.equal(submit(second)?.props?.disabled, false, 'the refreshed screen becomes usable after data loads');
    assert.equal(routeChanges, 0, 'the old generation must not navigate after its screen was removed');
    (flatten(second.render()).find(node => node.type === 'text-field')?.props?.onChangeText as (value: string) => void)('Name B');
    (submit(second)?.props?.onPress as () => void)();
    assert.equal(requests, 2, 'a new save is allowed after the old request finishes');
    saves[1](); await setImmediate();
    assert.equal(routeChanges, 1, 'the current generation may navigate after its own save');
  } finally { first.unmount(); second?.unmount(); getSharedOperationLock('group-rename:group-1').release(); }
});

it('reloads the latest group after a pending rename fails before allowing another save', async () => {
  let rejectSave!: (reason: Error) => void;
  let getGroupCalls = 0;
  const groupLoads: { resolve(group: { id: string; name: string; is_creator: boolean }): void; reject(reason: Error): void }[] = [];
  const screenModules = {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': {
      getGroup: () => { getGroupCalls++; return new Promise((resolve, reject) => groupLoads.push({ resolve, reject })); },
      renameGroup: () => new Promise<void>((_resolve, reject) => { rejectSave = reject; }),
    },
    '@/lib/group-form-validation': { normalizeGroupName: (value: string) => value },
    '@/lib/operation-lock': { createOperationLock, getSharedOperationLock },
  };
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/settings.tsx', screenModules);
  const submit = () => flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean' && typeof node.props?.onPress === 'function');
  let remounted: ReturnType<typeof createFocusedScreen> | undefined;
  try {
    screen.render();
    groupLoads[0].resolve({ id: 'group-1', name: 'Existing name', is_creator: true });
    await setImmediate();
    (flatten(screen.render()).find(node => node.type === 'text-field')?.props?.onChangeText as (value: string) => void)('Uncommitted name');
    (submit()?.props?.onPress as () => void)();
    screen.unmount();

    remounted = createFocusedScreen('app/(tabs)/groups/[id]/settings.tsx', screenModules);
    remounted.render();
    assert.equal(getGroupCalls, 1, 'a new focus must not read stale server data while save is pending');
    rejectSave(new Error('offline'));
    await setImmediate();
    assert.equal(getGroupCalls, 2, 'the failed save must also be followed by a fresh group read');
    assert.equal(flatten(remounted.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean'), undefined,
      'saving must not be available before refreshed creator data is read');
    groupLoads[1].reject(new Error('reload offline'));
    await setImmediate();
    assert.equal(flatten(remounted.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean'), undefined,
      'a failed refresh must keep saving unavailable until a successful retry');
    const retry = flatten(remounted.render()).find(node => node.type === 'button' && node.props?.variant === 'outline');
    assert.ok(retry, 'a failed refresh must expose a retry action');
    (retry?.props?.onPress as () => void)();
    remounted.render();
    assert.equal(getGroupCalls, 3);
    groupLoads[2].resolve({ id: 'group-1', name: 'Existing name', is_creator: true });
    await setImmediate();
    assert.equal(flatten(remounted.render()).find(node => node.type === 'text-field')?.props?.value, 'Existing name');
    assert.equal(flatten(remounted.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean')?.props?.disabled, false,
      'fresh data after a failed save should make retry possible');
  } finally { screen.unmount(); remounted?.unmount(); getSharedOperationLock('group-rename:group-1').release(); }
});

it('keeps a retained settings form disabled until its post-save focus reload succeeds', async () => {
  const saves: (() => void)[] = [];
  let groupName = 'Initial name';
  let getGroupCalls = 0;
  let resolveReload!: (group: { id: string; name: string; is_creator: boolean }) => void;
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/settings.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': {
      getGroup: () => {
        getGroupCalls++;
        if (getGroupCalls === 1) return Promise.resolve({ id: 'group-1', name: groupName, is_creator: true });
        return new Promise(resolve => { resolveReload = resolve; });
      },
      renameGroup: (_id: string, name: string) => new Promise<void>(resolve => saves.push(() => { groupName = name; resolve(); })),
    },
    '@/lib/group-form-validation': { normalizeGroupName: (value: string) => value },
    '@/lib/operation-lock': { createOperationLock, getSharedOperationLock },
  });
  const saveButton = () => flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean');
  try {
    screen.render(); await setImmediate();
    (flatten(screen.render()).find(node => node.type === 'text-field')?.props?.onChangeText as (value: string) => void)('Saved name');
    (saveButton()?.props?.onPress as () => void)();
    screen.blur(); screen.refocus();
    assert.equal(getGroupCalls, 1, 'refocus must wait for the ongoing save before starting a read');
    assert.equal(saveButton()?.props?.disabled, true, 'the retained edit form must be disabled while awaiting save and reload');
    saves[0](); await setImmediate();
    assert.equal(getGroupCalls, 2);
    assert.equal(saveButton()?.props?.disabled, true, 'the form stays disabled while the latest name is still loading');
    resolveReload({ id: 'group-1', name: groupName, is_creator: true });
    await setImmediate();
    assert.equal(flatten(screen.render()).find(node => node.type === 'text-field')?.props?.value, 'Saved name');
    assert.equal(saveButton()?.props?.disabled, false, 'saving becomes available after the fresh group data succeeds');
  } finally { screen.unmount(); getSharedOperationLock('group-rename:group-1').release(); }
});

it('releases a save completed while blurred and allows saving after refocus', async () => {
  const saves: (() => void)[] = [];
  let requests = 0;
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/settings.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getGroup: async () => ({ id: 'group-1', name: 'Group', is_creator: true }), renameGroup: () => { requests++; return new Promise<void>(resolve => saves.push(resolve)); } },
    '@/lib/group-form-validation': { normalizeGroupName: (value: string) => value },
    '@/lib/operation-lock': { createOperationLock, getSharedOperationLock },
  });
  const submit = () => flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean' && typeof node.props?.onPress === 'function');
  try {
    screen.render(); await setImmediate();
    (submit()?.props?.onPress as () => void)();
    screen.blur();
    saves[0](); await setImmediate();
    screen.refocus(); await setImmediate();
    assert.equal(submit()?.props?.disabled, false, 'the focused screen must reflect that the off-screen request settled');
    (submit()?.props?.onPress as () => void)();
    assert.equal(requests, 2, 'a completed off-screen operation must not leave a stale lock');
    saves[1](); await setImmediate();
  } finally { screen.unmount(); getSharedOperationLock('group-rename:group-1').release(); }
});

it('clears the group rename lock after failure and permits retry', async () => {
  let requests = 0;
  let rejectFirst!: (reason: Error) => void;
  let resolveRetry!: () => void;
  const screen = createFocusedScreen('app/(tabs)/groups/[id]/settings.tsx', {
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: (value: unknown) => value }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/groups-api': { getGroup: async () => ({ id: 'group-1', name: 'Group', is_creator: true }), renameGroup: () => {
      requests++;
      return requests === 1 ? new Promise<void>((_resolve, reject) => { rejectFirst = reject; }) : new Promise<void>(resolve => { resolveRetry = resolve; });
    } },
    '@/lib/group-form-validation': { normalizeGroupName: (value: string) => value },
    '@/lib/operation-lock': { createOperationLock, getSharedOperationLock },
  });
  const submit = () => flatten(screen.render()).find(node => node.type === 'button' && typeof node.props?.loading === 'boolean' && typeof node.props?.onPress === 'function');
  try {
    screen.render(); await setImmediate();
    (submit()?.props?.onPress as () => void)();
    rejectFirst(new Error('offline')); await setImmediate();
    assert.equal(submit()?.props?.disabled, false, 'failure must release the visual saving state');
    (submit()?.props?.onPress as () => void)();
    assert.equal(requests, 2, 'failure must release the operation lock for retry');
    resolveRetry(); await setImmediate();
    assert.equal(submit()?.props?.disabled, false);
  } finally { screen.unmount(); getSharedOperationLock('group-rename:group-1').release(); }
});

it('keeps a newer chat history loading when an older request settles, then clears loading when delete invalidates history', async () => {
  let cursor = 0;
  let callbackCursor = 0;
  const states: unknown[] = [];
  const refs: { current: unknown }[] = [];
  const callbacks: { deps: unknown[]; value: unknown }[] = [];
  let focused: (() => (() => void) | undefined) | undefined;
  let cleanup: (() => void) | undefined;
  let interval: (() => void) | undefined;
  let historyRequests = 0;
  let resolveSecond!: (value: { sync_event_seq: string; messages: ChatMessage[] }) => void;
  let resolveThird!: (value: { sync_event_seq: string; messages: ChatMessage[] }) => void;
  let syncCalls = 0;
  const original: ChatMessage = { id: 'mine', room_id: 'group-1', room_seq: '1', last_event_seq: '1', sender: { id: 'self', username: 'Me' }, body: 'hello', created_at: '2026-12-08T00:00:00Z', deleted_at: null };
  const deleted: ChatMessage = { ...original, body: null, deleted_at: '2026-12-08T00:01:00Z' };
  const react = {
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], (next: unknown) => { states[index] = typeof next === 'function' ? (next as (value: unknown) => unknown)(states[index]) : next; }];
    },
    useRef(initial: unknown) { const index = cursor++; return (refs[index] ??= { current: initial }) as { current: unknown }; },
    useCallback<T>(value: T, deps: unknown[]) {
      const index = callbackCursor++;
      const old = callbacks[index];
      if (!old || old.deps.length !== deps.length || deps.some((dep, i) => !Object.is(dep, old.deps[i]))) callbacks[index] = { deps, value };
      return callbacks[index].value as T;
    },
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
  };
  const module = loadSource<{ default(): unknown }>('app/(tabs)/groups/[id]/chat.tsx', {
    react,
    'expo-router': { useRouter: () => ({ back() {} }), useLocalSearchParams: () => ({ id: 'group-1' }), useWindowDimensions: () => ({ width: 400 }), useFocusEffect(effect: () => (() => void) | undefined) {
      if (focused !== effect) { cleanup?.(); focused = effect; cleanup = effect(); }
    } },
    'react-native': { ActivityIndicator: 'spinner', KeyboardAvoidingView: 'keyboard', Modal: 'modal', Platform: { OS: 'web' }, Pressable: 'button', ScrollView: 'scroll', StyleSheet: { create: (value: unknown) => value }, Text: 'text', TextInput: 'input', useWindowDimensions: () => ({ width: 400 }), View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', surface: '#fff', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/chat-api': {
      createClientMessageId: () => 'client-id', deleteChatMessage: async () => ({ message: deleted }),
      getChatHistory: async () => {
        historyRequests++;
        if (historyRequests === 1) return { sync_event_seq: '10', messages: [original] };
        if (historyRequests === 2) return await new Promise(resolve => { resolveSecond = resolve; });
        return await new Promise(resolve => { resolveThird = resolve; });
      },
      getChatUpdates: async () => {
        syncCalls++;
        if (syncCalls === 1) throw new Error('temporary sync failure');
        return { next_after_event_seq: '11', has_more: false, messages: [] };
      }, sendChatMessage: async () => {},
    },
    '@/lib/chat-state': { formatMessageTime: () => '12:00', mergeMessageStates: (current: ChatMessage[], updates: ChatMessage[]) => {
      const byId = new Map(current.map(item => [item.id, item])); updates.forEach(item => byId.set(item.id, item)); return [...byId.values()];
    } },
    '@/lib/chat-request-state': { createChatRequestState },
    '@/lib/groups-api': { getGroup: async () => ({ id: 'group-1', name: 'Group', is_creator: false }), getGroupMembers: async () => ({ members: [] }) },
    '@/lib/logout': { logoutFlow: { canUseSession: async () => true } },
    '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'self' } } }, error: null }) } } },
  }, { React: react, setInterval(callback: () => void) { interval = callback; return 1; }, clearInterval() {}, setTimeout() { return 1; }, clearTimeout() {} });

  const renderTree = () => { cursor = 0; callbackCursor = 0; return module.default(); };
  const render = () => JSON.stringify(renderTree());
  const find = (tree: unknown, predicate: (node: { type?: unknown; props?: Record<string, unknown>; children?: unknown[] }) => boolean): { type?: unknown; props?: Record<string, unknown>; children?: unknown[] } | undefined => {
    if (Array.isArray(tree)) return tree.map(child => find(child, predicate)).find(Boolean);
    if (!tree || typeof tree !== 'object') return;
    const node = tree as { type?: unknown; props?: Record<string, unknown>; children?: unknown[] };
    if (predicate(node)) return node;
    return node.children?.map(child => find(child, predicate)).find(Boolean);
  };
  try {
    render(); await setImmediate(); await setImmediate();
    interval?.(); await setImmediate();
    let tree = renderTree();
    const retry = find(tree, node => node.type === 'button' && Boolean(node.props?.onPress) && JSON.stringify(node.children).includes('再読み込み'));
    assert.ok(retry);
    (retry.props?.onPress as () => void)();
    (retry.props?.onPress as () => void)();
    for (let i = 0; i < 6; i++) await setImmediate();
    assert.equal(historyRequests, 3);
    resolveSecond({ sync_event_seq: '10', messages: [original] });
    await setImmediate();
    assert.match(render(), /spinner/, 'an older request must not clear the newer request loading state');

    tree = renderTree();
    const openDelete = find(tree, node => node.type === 'button' && node.props?.accessibilityLabel === 'メッセージを削除');
    assert.ok(openDelete, JSON.stringify(tree).slice(0, 1800));
    (openDelete.props?.onPress as () => void)();
    tree = renderTree();
    const confirm = find(tree, node => node.type === 'button' && node.props?.title === '削除する');
    assert.ok(confirm);
    (confirm.props?.onPress as () => void)();
    await setImmediate(); await setImmediate();
    assert.doesNotMatch(render(), /spinner/, 'delete invalidation must leave no orphaned history spinner');
    resolveThird({ sync_event_seq: '10', messages: [original] });
    await setImmediate();
    assert.match(render(), /このメッセージは削除されました/);
    assert.doesNotMatch(render(), /hello/);
  } finally { cleanup?.(); }
});

for (const platform of ['android', 'ios', 'web']) {
  it('opens chat deletion only for an own live message on ' + platform, async () => {
    const own: ChatMessage = { id: 'mine', room_id: 'group-1', room_seq: '1', last_event_seq: '1', sender: { id: 'self', username: 'Me' }, body: 'my message', created_at: '2026-12-08T00:00:00Z', deleted_at: null };
    const other: ChatMessage = { ...own, id: 'other', room_seq: '2', sender: { id: 'other-user', username: 'Other' }, body: 'their message' };
    const tombstone: ChatMessage = { ...own, id: 'deleted', room_seq: '3', body: null, deleted_at: own.created_at };
    const deleteCalls: string[][] = [];
    const screen = createFocusedScreen('app/(tabs)/groups/[id]/chat.tsx', {
      'react-native': { ActivityIndicator: 'spinner', KeyboardAvoidingView: 'keyboard', Modal: 'modal', Platform: { OS: platform }, Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: (value: unknown) => value }, Text: 'text', TextInput: 'input', useWindowDimensions: () => ({ width: 400 }), View: 'view' },
      'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
      '@/components/ui/button': { Button: 'button' },
      '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', surface: '#fff', text: '#203d36', muted: '#6b7c76', border: '#dfe7df' } } },
      '@/lib/chat-api': {
        createClientMessageId: () => 'client-id',
        getChatHistory: async () => ({ sync_event_seq: '3', messages: [own, other, tombstone] }),
        getChatUpdates: async () => ({ next_after_event_seq: '4', has_more: false, messages: [] }),
        sendChatMessage: async () => {},
        deleteChatMessage: async (roomId: string, messageId: string) => {
          deleteCalls.push([roomId, messageId]);
          return { message: { ...own, body: null, deleted_at: own.created_at, last_event_seq: '4' } };
        },
      },
      '@/lib/chat-state': { formatMessageTime: () => '12:00', mergeMessageStates: (current: ChatMessage[], updates: ChatMessage[]) => {
        const byId = new Map(current.map(item => [item.id, item]));
        updates.forEach(item => byId.set(item.id, item));
        return [...byId.values()];
      } },
      '@/lib/chat-request-state': { createChatRequestState },
      '@/lib/groups-api': { getGroup: async () => ({ name: 'Group' }), getGroupMembers: async () => ({ members: [] }) },
      '@/lib/logout': { logoutFlow: { canUseSession: async () => true } },
      '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'self' } } }, error: null }) } } },
    }, { setInterval: () => 1, clearInterval() {}, setTimeout: () => 1 });
    const nodes = () => flatten(screen.render());
    const dialog = () => nodes().find(node => node.type === 'modal')!;
    const action = (title: string) => nodes().find(node => node.type === 'button' && node.props?.title === title)!;
    const bubble = (body: string) => nodes().find(node => node.children?.some(child => {
      const text = child as { type?: string; children?: unknown[] } | null;
      return text?.type === 'text' && text.children?.includes(body);
    }))!;
    const open = () => {
      if (platform === 'web') {
        const button = nodes().find(node => node.props?.accessibilityLabel === 'メッセージを削除');
        assert.ok(button, 'web retains the visible delete action');
        assert.equal(bubble('my message').props?.onLongPress, undefined);
        (button.props?.onPress as () => void)();
      } else {
        assert.equal(nodes().some(node => node.props?.accessibilityLabel === 'メッセージを削除'), false, 'native hides the permanent delete action');
        const message = bubble('my message');
        assert.equal(message.type, 'pressable');
        assert.equal(typeof message.props?.onLongPress, 'function', 'own message supports long press');
        assert.equal(message.props?.onPress, undefined, 'ordinary taps do not delete');
        assert.equal(JSON.stringify(message.props?.accessibilityActions), JSON.stringify([{ name: 'delete', label: '削除' }]));
        (message.props?.onAccessibilityAction as (event: unknown) => void)({ nativeEvent: { actionName: 'unrecognized' } });
        assert.equal(dialog().props?.visible, false);
        (message.props?.onAccessibilityAction as (event: unknown) => void)({ nativeEvent: { actionName: 'delete' } });
      }
    };
    try {
      screen.render(); await setImmediate(); await setImmediate();
      assert.equal(dialog().props?.visible, false);
      assert.equal(bubble('their message').props?.onLongPress, undefined);
      assert.equal(bubble('このメッセージは削除されました').props?.onLongPress, undefined);
      open();
      assert.equal(dialog().props?.visible, true);
      assert.equal(deleteCalls.length, 0, 'opening the menu must wait for confirmation');
      (action('キャンセル').props?.onPress as () => void)();
      assert.equal(dialog().props?.visible, false);
      assert.equal(deleteCalls.length, 0, 'cancel never calls the API');
      open();
      (dialog().props?.onRequestClose as () => void)();
      assert.equal(dialog().props?.visible, false, 'system dismissal cancels');
      open();
      (action('削除する').props?.onPress as () => void)();
      await setImmediate(); await setImmediate();
      assert.deepEqual(deleteCalls, [['group-1', 'mine']]);
      assert.equal(dialog().props?.visible, false);
      assert.equal(nodes().some(node => node.type === 'text' && node.children?.includes('my message')), false, 'existing deletion updates the message');
    } finally { screen.unmount(); }
  });
}
