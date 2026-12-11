import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { it } from 'node:test';
import { loadSource } from './helpers/load-source';
import { getStartupDiagnosticCode, getStartupDiagnosticReport, tagStartupDiagnostic } from '../lib/startup-diagnostics';
import { formatRemaining, isEffectivelyFree } from '../lib/home-state';

function findTimerText(rendered: string): string | undefined {
  function visit(node: unknown): string | undefined {
    if (Array.isArray(node)) return node.map(visit).find(Boolean);
    if (!node || typeof node !== 'object') return undefined;
    const element = node as { type?: unknown; children?: unknown[] };
    if (element.type === 'text') {
      const text = (element.children ?? []).map(child => typeof child === 'string' ? child : visit(child) ?? '').join('');
      if (text.includes('自動OFFまで')) return text;
    }
    return (element.children ?? []).map(visit).find(Boolean);
  }
  return visit(JSON.parse(rendered) as unknown);
}

it('reads the timer label without matching the 30-minute extension button title', () => {
  const rendered = JSON.stringify({ type: 'view', children: [
    { type: 'button', props: { title: '30分延長' }, children: [] },
    { type: 'text', children: ['◷ 自動OFFまで 1分'] },
  ] });
  assert.equal(findTimerText(rendered), '◷ 自動OFFまで 1分');
});

function createScreen() {
  let now = Date.parse('2026-11-17T12:00:00Z');
  let fail = false;
  let failGroups = false;
  let failAvailabilityWrites = false;
  let cursor = 0;
  let dirty = false;
  let writes = 0;
  let revision = 0;
  let refresh!: () => void;
  let requests = 0;
  let availabilityWrites = 0;
  const requestsMade: { url: string; method: string }[] = [];
  let availabilityNotifications = 0;
  let appStateValue = 'active';
  let remoteGroupFreeCount = 1;
  let canUseSession = true;
  let appStateListener: ((state: string) => void) | undefined;
  let logoutListener: (() => void) | undefined;
  let cleanup: (() => void) | undefined;
  let focusedEffect: (() => () => void) | undefined;
  const rawAvailabilityEvents = loadSource<{
    subscribeAvailabilityChanged(listener: () => void): () => void;
    notifyAvailabilityChanged(): void;
  }>('lib/availability-events.ts', {});
  const availabilityEvents = {
    subscribeAvailabilityChanged: rawAvailabilityEvents.subscribeAvailabilityChanged,
    notifyAvailabilityChanged() { availabilityNotifications++; rawAvailabilityEvents.notifyAvailabilityChanged(); },
  };
  let callbackCursor = 0;
  const callbacks: { deps: unknown[]; value: () => () => void }[] = [];
  const refs: { current: unknown }[] = [];
  const states: unknown[] = [];
  let user: { id: string; username: string; is_free: boolean; free_until: string | null } = {
    id: 'self', username: 'test', is_free: true, free_until: new Date(now + 60_000).toISOString(),
  };
  type ProfileResult = { user: typeof user; error?: Error };
  let profileResult: Promise<ProfileResult> = Promise.resolve({ user });
  let deferredGroups: Promise<unknown> | undefined;
  let resolveGroups: ((value: unknown) => void) | undefined;
  let groupRequests = 0;
  const react = {
    useState(initial: unknown) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], (value: unknown) => {
        writes += 1;
        const next = typeof value === 'function' ? (value as (current: unknown) => unknown)(states[index]) : value;
        if (!Object.is(states[index], next)) dirty = true;
        states[index] = next;
      }];
    },
    useCallback(next: () => () => void, deps: unknown[]) {
      const index = callbackCursor++;
      const previous = callbacks[index];
      if (!previous || previous.deps.length !== deps.length || deps.some((value, key) => !Object.is(value, previous.deps[key]))) {
        callbacks[index] = { deps, value: next };
      }
      return callbacks[index].value;
    },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot(); },
    useRef(initial: unknown) { const index = cursor++; return (refs[index] ??= { current: initial }); },
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
  };
  const screen = loadSource<{ default(): unknown }>('app/(tabs)/home.tsx', {
    react,
    'expo-router': { useRouter: () => ({ push() {}, replace() {}, back() {} }), useFocusEffect(effect: () => () => void) {
      if (focusedEffect !== effect) { cleanup?.(); focusedEffect = effect; cleanup = effect(); }
    } },
    'react-native': { ActivityIndicator: 'spinner', AppState: { get currentState() { return appStateValue; }, addEventListener: (_name: string, listener: (state: string) => void) => { appStateListener = state => { appStateValue = state; listener(state); }; return { remove() {} }; } },
      Pressable: 'button', ScrollView: 'scroll', StyleSheet: { create: (styles: unknown) => styles }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/components/groups/group-card': { GroupCard: 'group-card' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', surface: '#fff', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', secondary: '#e3f5e9', danger: '#b84949', dangerBackground: '#fff0ee' } } },
    '@/lib/api-url': { apiBaseUrl: () => 'http://localhost:3000/api' },
    '@/lib/home-state': { isEffectivelyFree, formatRemaining },
    '@/lib/logout': { logoutFlow: { subscribe(listener: () => void) { logoutListener = listener; return () => { logoutListener = undefined; }; }, revision: () => revision, canUseSession: async () => canUseSession } },
    '@/lib/availability-events': availabilityEvents,
    '@/lib/operation-lock': loadSource('lib/operation-lock.ts', {}),
    '@/lib/supabase': { hasSupabaseConfig: true, supabase: {
      auth: { async getSession() {
        requests += 1;
        if (fail) throw new Error('offline');
        return { data: { session: { user: { id: 'self' }, access_token: 'test-token' } } };
      } },
      from: () => {
        const result = profileResult;
        return { select: () => ({ eq: () => ({ maybeSingle: async () => { const row = await result; return { data: row.user, error: row.error }; } }) }) };
      },
    } },
  }, {
    React: react,
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? 'GET';
      requestsMade.push({ url, method });
      if (method === 'PUT' && url === 'http://localhost:3000/api/profiles/me/is-free') {
        availabilityWrites++;
        if (failAvailabilityWrites) return { ok: false, status: 503, json: async () => ({}) };
        const body = JSON.parse(init?.body ?? '{}') as { is_free: boolean };
        user = { ...user, is_free: body.is_free, free_until: body.is_free ? user.free_until : null };
        profileResult = Promise.resolve({ user });
        return { ok: true, status: 200, json: async () => ({ is_free: user.is_free, free_until: user.free_until }) };
      }
      if (method === 'POST' && url === 'http://localhost:3000/api/profiles/me/is-free/extend') {
        availabilityWrites++;
        if (failAvailabilityWrites) return { ok: false, status: 503, json: async () => ({}) };
        user = { ...user, is_free: true, free_until: new Date(Date.parse(user.free_until ?? new Date(now).toISOString()) + 30 * 60_000).toISOString() };
        profileResult = Promise.resolve({ user });
        return { ok: true, status: 200, json: async () => ({ is_free: user.is_free, free_until: user.free_until }) };
      }
      if (method !== 'GET' || url !== 'http://localhost:3000/api/groups?limit=20') throw new Error(`Unexpected test request: ${method} ${url}`);
      groupRequests += 1;
      const result = deferredGroups ? await deferredGroups : { groups: [{ id: 'g1', name: 'test group', member_count: 2, free_count: remoteGroupFreeCount }] };
      return { ok: !failGroups, status: failGroups ? 503 : 200, json: async () => result };
    },
    Date: class extends Date { static now() { return now; } },
    setInterval(callback: () => void) { refresh = callback; return 1; }, clearInterval() {},
    __DEV__: false,
  });
  const render = () => { cursor = 0; callbackCursor = 0; dirty = false; return JSON.stringify(screen.default()); };
  return {
    render,
    refresh: () => appStateListener?.('active'),
    background: () => appStateListener?.('background'),
    tick: () => refresh(),
    changed: () => appStateListener?.('active'),
    get requests() { return requests; },
    get groupRequests() { return groupRequests; },
    get availabilityWrites() { return availabilityWrites; },
    get availabilityNotifications() { return availabilityNotifications; },
    get requestsMade() { return requestsMade; },
    advance: (milliseconds: number) => { now += milliseconds; },
    failAuth: () => { fail = true; },
    failGroupApi: () => { failGroups = true; },
    failAvailabilityWrites: () => { failAvailabilityWrites = true; },
    allowAvailabilityWrites: () => { failAvailabilityWrites = false; },
    setRemoteGroupFreeCount: (count: number) => { remoteGroupFreeCount = count; },
    deferNextGroups() {
      deferredGroups = new Promise(resolve => { resolveGroups = resolve; });
      return { resolve: (value: unknown = { groups: [] }) => { resolveGroups?.(value); deferredGroups = undefined; } };
    },
    toggleAvailability() {
      function find(node: unknown): { onPress(): void } | undefined {
        if (!node || typeof node !== 'object') return;
        const item = node as { type?: unknown; props?: { accessibilityRole?: string; disabled?: boolean; onPress?: () => void }; children?: unknown[] };
        if (item.type === 'button' && item.props?.accessibilityRole === 'button' && !item.props.disabled && item.props.onPress) return item.props as { onPress(): void };
        return item.children?.map(find).find(Boolean);
      }
      const button = find((() => { cursor = 0; callbackCursor = 0; return screen.default(); })());
      assert.ok(button, 'availability button should be enabled after profile loads');
      button.onPress();
    },
    extendAvailability() {
      function find(node: unknown): { onPress(): void } | undefined {
        if (!node || typeof node !== 'object') return;
        const item = node as { type?: unknown; props?: { variant?: string; onPress?: () => void }; children?: unknown[] };
        if (item.type === 'button' && item.props?.variant === 'outline' && item.props.onPress) return item.props as { onPress(): void };
        return item.children?.map(find).find(Boolean);
      }
      const button = find((() => { cursor = 0; callbackCursor = 0; return screen.default(); })());
      assert.ok(button, 'extension should be available for a finite active timer');
      button.onPress();
    },
    repeatExtension(count: number) {
      function find(node: unknown): { onPress(): void } | undefined {
        if (!node || typeof node !== 'object') return;
        const item = node as { type?: unknown; props?: { variant?: string; onPress?: () => void }; children?: unknown[] };
        if (item.type === 'button' && item.props?.variant === 'outline' && item.props.onPress) return item.props as { onPress(): void };
        return item.children?.map(find).find(Boolean);
      }
      const button = find((() => { cursor = 0; callbackCursor = 0; return screen.default(); })());
      assert.ok(button, 'extension should be available for a finite active timer');
      for (let index = 0; index < count; index++) button.onPress();
    },
    raceOffAndExtension() {
      const tree = (() => { cursor = 0; callbackCursor = 0; return screen.default(); })();
      function find(node: unknown, predicate: (props: Record<string, unknown>) => boolean): { onPress(): void } | undefined {
        if (!node || typeof node !== 'object') return;
        const item = node as { type?: unknown; props?: Record<string, unknown>; children?: unknown[] };
        if (item.props?.onPress && predicate(item.props)) return item.props as { onPress(): void };
        return item.children?.map(child => find(child, predicate)).find(Boolean);
      }
      const off = find(tree, props => props.accessibilityRole === 'button');
      const extend = find(tree, props => props.variant === 'outline');
      assert.ok(off && extend);
      off.onPress(); extend.onPress();
    },
    setAvailability: (values: { username?: string; is_free?: boolean; free_until?: string | null }) => {
      user = { ...user, ...values };
      profileResult = Promise.resolve({ user });
    },
    notifyAvailabilityChanged: () => availabilityEvents.notifyAvailabilityChanged(),
    unmount: () => { cleanup?.(); },
    beginLogout: () => { canUseSession = false; revision++; logoutListener?.(); },
    finishAuthentication: () => { canUseSession = true; revision++; logoutListener?.(); },
    get dirty() { return dirty; },
    get writes() { return writes; },
    deferProfiles() {
      const pending = Promise.withResolvers<ProfileResult>();
      profileResult = pending.promise;
      return {
        resolve: (options: { username?: string; is_free?: boolean; free_until?: string | null; error?: Error } = {}) => {
          user = { ...user, username: options.username ?? user.username,
            ...(options.is_free === undefined ? {} : { is_free: options.is_free }),
            ...(options.free_until === undefined ? {} : { free_until: options.free_until }) };
          pending.resolve({ user, error: options.error });
        },
        reject: () => pending.reject(new Error('offline')),
      };


    },
  };
}

it('keeps the profile and availability control when only the group list request fails', async () => {
  const screen = createScreen();
  try {
    screen.render();
    await setImmediate();
    screen.failGroupApi();
    screen.refresh();
    await setImmediate();
    const result = screen.render();
    assert.match(result, /"children":\["test"\]/);
    assert.match(result, /"disabled":false/);
    assert.match(result, /取得できませんでした/);
    assert.doesNotMatch(result, /ホーム情報.*取得できませんでした/);
  } finally { screen.unmount(); }
});

it('keeps profile controls usable while the independent group list is still loading', async () => {
  const screen = createScreen();
  const deferred = screen.deferNextGroups();
  try {
    screen.render();
    await setImmediate();
    const rendered = screen.render();
    assert.match(rendered, /"children":\["test"\]/);
    assert.match(rendered, /"disabled":false/);
    assert.equal(screen.groupRequests, 1);
    deferred.resolve();
  } finally { screen.unmount(); }
});

it('refreshes group counts after availability is turned off', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    const before = screen.groupRequests;
    screen.toggleAvailability();
    for (let i = 0; i < 6; i++) await setImmediate();
    assert.equal(screen.availabilityWrites, 1, 'the toggle should submit one availability update');
    assert.equal(screen.availabilityNotifications, 1, 'a successful update should publish one change event');
    assert.ok(screen.groupRequests > before, `a successful availability change should refresh group free counts (${before} -> ${screen.groupRequests})`);
    const rendered = screen.render();
    assert.match(rendered, /\u3044\u307e\u3072\u307e\u3092ON/);
  } finally { screen.unmount(); }
});

it('matches method and path for availability writes and the group read', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    screen.toggleAvailability();
    for (let i = 0; i < 5; i++) await setImmediate();
    assert.ok(screen.requestsMade.some(request => request.method === 'PUT' && request.url.endsWith('/profiles/me/is-free')));
    assert.ok(screen.requestsMade.some(request => request.method === 'GET' && request.url.endsWith('/groups?limit=20')));
  } finally { screen.unmount(); }
});

it('renders the returned 31-minute deadline after extending a timer with one minute remaining', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    screen.setAvailability({ is_free: true, free_until: new Date(Date.parse('2026-11-17T12:00:00Z') + 60_000).toISOString() });
    screen.notifyAvailabilityChanged(); await setImmediate();
    screen.extendAvailability();
    for (let i = 0; i < 6; i++) await setImmediate();
    const deadline = new Date(Date.parse('2026-11-17T12:00:00Z') + 31 * 60_000).toISOString();
    assert.equal(screen.requestsMade.filter(request => request.method === 'POST' && request.url.endsWith('/profiles/me/is-free/extend')).length, 1);
    assert.equal(findTimerText(screen.render()), `◷ 自動OFFまで ${formatRemaining(deadline, Date.parse('2026-11-17T12:00:00Z'))}`);
  } finally { screen.unmount(); }
});

it('does not restore an older profile availability after a newer successful toggle', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    const stale = screen.deferProfiles();
    screen.notifyAvailabilityChanged(); await setImmediate();
    screen.toggleAvailability();
    for (let i = 0; i < 6; i++) await setImmediate();
    stale.resolve({ is_free: true, free_until: new Date(Date.parse('2026-11-17T12:00:00Z') + 60_000).toISOString() });
    await setImmediate(); await setImmediate();
    assert.doesNotMatch(screen.render(), /\u3044\u307e\u6687\u3092OFF/);
    assert.match(screen.render(), /\u3044\u307e\u3072\u307e\u3092ON/);
  } finally { screen.unmount(); }
});

for (const failedOperation of ['toggle', 'extend'] as const) {
  it(`allows a refreshed availability deadline after a failed ${failedOperation} request`, async () => {
    const screen = createScreen();
    try {
      screen.render(); await setImmediate();
      const refreshStartedBeforeWrite = screen.deferProfiles();
      screen.notifyAvailabilityChanged(); await setImmediate();
      const notificationsBeforeWrite = screen.availabilityNotifications;
      screen.failAvailabilityWrites();
      if (failedOperation === 'toggle') screen.toggleAvailability();
      else screen.extendAvailability();
      for (let i = 0; i < 5; i++) await setImmediate();
      const extendedDeadline = new Date(Date.parse('2026-11-17T12:00:00Z') + 30 * 60_000).toISOString();
      refreshStartedBeforeWrite.resolve({ is_free: true, free_until: extendedDeadline });
      await setImmediate();
      assert.equal(findTimerText(screen.render()), `◷ 自動OFFまで ${formatRemaining(extendedDeadline, Date.parse('2026-11-17T12:00:00Z'))}`,
        'the timer text itself must show the refreshed 30-minute server deadline');
      assert.equal(screen.availabilityNotifications, notificationsBeforeWrite, 'a failed write must not publish an additional change event');
      screen.allowAvailabilityWrites();
      if (failedOperation === 'toggle') screen.toggleAvailability();
      else screen.extendAvailability();
      for (let i = 0; i < 5; i++) await setImmediate();
      assert.equal(screen.availabilityWrites, 2, 'a failed request must release the shared lock for retry');
    } finally { screen.unmount(); }
  });
}

it('refreshes the home timer after an availability event and unsubscribes when focus ends', async () => {
  const screen = createScreen();
  try {
    screen.render();
    await setImmediate();
    screen.render();
    const requestsBeforeChange = screen.requests;
    screen.setAvailability({ free_until: new Date(Date.parse('2026-11-17T12:00:00Z') + 30 * 60_000).toISOString() });
    screen.notifyAvailabilityChanged();
    await setImmediate();

    const updated = screen.render();
    assert.equal(screen.requests, requestsBeforeChange + 1, 'one event should cause only one refresh');
    assert.equal(findTimerText(updated), `◷ 自動OFFまで ${formatRemaining(new Date(Date.parse('2026-11-17T12:00:00Z') + 30 * 60_000).toISOString(), Date.parse('2026-11-17T12:00:00Z'))}`);
    assert.match(updated, /いま暇をOFF/);

    screen.unmount();
    screen.notifyAvailabilityChanged();
    await setImmediate();
    assert.equal(screen.requests, requestsBeforeChange + 1, 'a blurred screen must not keep listening');
  } finally { screen.unmount(); }
});

it('discards an obsolete availability refresh and runs one queued refresh afterward', async () => {
  const screen = createScreen();
  try {
    screen.render();
    await setImmediate();
    const older = screen.deferProfiles();
    screen.notifyAvailabilityChanged();
    await setImmediate();
    const newer = screen.deferProfiles();
    screen.notifyAvailabilityChanged();
    await setImmediate();
    older.resolve({ username: 'stale extension' });
    await setImmediate();
    newer.resolve({ username: 'latest extension' });
    await setImmediate();
    assert.match(screen.render(), /latest extension/);
    assert.doesNotMatch(screen.render(), /stale extension/);
  } finally { screen.unmount(); }
});

it('queues a refresh for the new authentication revision while the old request is pending', async () => {
  const screen = createScreen();
  const old = screen.deferProfiles();
  try {
    screen.render();
    await setImmediate();
    screen.beginLogout();
    screen.finishAuthentication();
    screen.render();
    await setImmediate();
    const current = screen.deferProfiles();
    screen.render();
    await setImmediate();
    old.resolve({ username: 'old account' });
    await setImmediate();
    current.resolve({ username: 'new account' });
    await setImmediate();
    assert.match(screen.render(), /new account/);
    assert.doesNotMatch(screen.render(), /old account/);
  } finally { screen.unmount(); }
});

it('discards a profile response arriving after logout begins, even before unmount', async () => {
  const screen = createScreen();
  const pending = screen.deferProfiles();
  screen.render();
  try {
    await setImmediate();
    screen.beginLogout();
    pending.resolve({ username: 'old account' });
    await setImmediate();
    const result = screen.render();
    assert.doesNotMatch(result, /old account/);
    assert.doesNotMatch(result, /いま暇をOFF/);
  } finally { screen.unmount(); }
});

it('clears cached profile data after refresh failures', async () => {
  const screen = createScreen();
  try {
    screen.render();
    await setImmediate();
    assert.match(screen.render(), /いま暇をOFF/);
    screen.failAuth();
    screen.advance(30_000);
    screen.refresh();
    await setImmediate();
    screen.render(); // Error and loading values now match all subsequent failed fetches.
    screen.advance(30_001);
    screen.tick();
    screen.refresh();
    assert.equal(screen.dirty, true, 'the clock must update before the pending fetch settles');
    await setImmediate();
    assert.equal(screen.dirty, true, 'a failed refresh must still schedule a render');
    const expired = screen.render();
    assert.doesNotMatch(expired, /spinner/, 'a settled failed refresh must not leave the loading indicator visible');
    assert.match(expired, /再読み込み/, 'the failed refresh must expose a retry action');
    assert.doesNotMatch(expired, /いま暇をOFF|\"children\":\[\"test\"\]/);
    assert.match(expired, /ホーム情報を取得できませんでした/);
  } finally { screen.unmount(); }
});

for (const outcome of ['success', 'failure'] as const) {
  it(`updates the expiry clock when a delayed profile request completes with ${outcome}`, async () => {
    const screen = createScreen();
    try {
      screen.render();
      await setImmediate();
      assert.match(screen.render(), /いま暇をOFF/);
      const pending = screen.deferProfiles();
      screen.advance(10_000);
      screen.refresh();
      await setImmediate();
      screen.advance(60_000); // The cached and fetched profile both expire while awaiting the response.
      pending.resolve(outcome === 'failure' ? { error: new Error('offline') } : {});
      await setImmediate();
      const completed = screen.render();
      if (outcome === 'failure') {
        assert.doesNotMatch(completed, /いま暇をOFF|\"children\":\[\"test\"\]/);
        assert.match(completed, /ホーム情報を取得できませんでした/);
      } else {
        assert.match(completed, /いまひまをON/);
        assert.doesNotMatch(completed, /ホーム情報を取得できませんでした/);
      }
    } finally { screen.unmount(); }
  });
}

it('advances displayed expiry while a refresh remains pending without starting more requests', async () => {
  const screen = createScreen();
  try {
    screen.render();
    await setImmediate();
    assert.match(screen.render(), /いま暇をOFF/);
    const pending = screen.deferProfiles();
    screen.advance(30_000);
    screen.refresh();
    await setImmediate();
    const requests = screen.requests;
    screen.advance(30_001);
    screen.tick();
    assert.match(screen.render(), /いまひまをON/);
    screen.advance(30_000);
    screen.tick();
    await setImmediate();
    assert.equal(screen.requests, requests);
    assert.match(screen.render(), /いまひまをON/);
    pending.resolve();
    await setImmediate();
    assert.match(screen.render(), /いまひまをON/);
  } finally { screen.unmount(); }
});

for (const outcome of ['success', 'failure'] as const) {
  it(`ignores an older request completing with ${outcome} after a newer request`, async () => {
    const screen = createScreen();
    try {
      screen.render();
      await setImmediate();
      const older = screen.deferProfiles();
      screen.advance(1_000);
      screen.refresh();
      await setImmediate();
      const newer = screen.deferProfiles();
      screen.advance(1_000);
      screen.changed();
      await setImmediate();
      const writesBeforeOlderSettles = screen.writes;
      if (outcome === 'success') older.resolve({ username: 'obsolete-profile' });
      else older.reject();
      await setImmediate();
      const afterOlder = screen.render();
      assert.doesNotMatch(afterOlder, /obsolete-profile/);
      assert.match(afterOlder, /"children":\["test"\]/, 'the cached profile must remain visible until the current request settles');
      assert.doesNotMatch(afterOlder, /"accessibilityRole":"alert"/, 'an obsolete failure must not render the request error');
      assert.equal(screen.writes, writesBeforeOlderSettles + 1, 'only the queued current refresh may update state after the obsolete request settles');
      if (outcome === 'success') assert.doesNotMatch(afterOlder, /latest-profile/);
      assert.doesNotMatch(afterOlder, /繝帙・繝諠・ｱ繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆/, 'the older failure must not surface while the newer request is pending');
      newer.resolve({ username: 'latest-profile' });
      await setImmediate();
      assert.match(screen.render(), /latest-profile/);
      const writes = screen.writes;
      screen.advance(70_000);
      assert.equal(screen.writes, writes, 'obsolete completion must not update any state, including the clock');
      const result = screen.render();
      assert.match(result, /latest-profile/);
      assert.doesNotMatch(result, /obsolete-profile|ホーム情報を取得できませんでした/);
    } finally { screen.unmount(); }
  });
}

it('keeps timer display current and runs one queued poll after a pending refresh', async () => {
  const screen = createScreen();
  try {
    const pending = screen.deferProfiles();
    screen.render();
    await setImmediate();
    screen.advance(30_000);
    screen.tick();
    await setImmediate();
    assert.equal(screen.requests, 1, 'the poll must not overlap the still-pending request');
    pending.resolve({ username: 'slow-profile' });
    await setImmediate();
    await setImmediate();
    assert.match(screen.render(), /slow-profile/);
    assert.equal(screen.requests, 2, 'the active focused home screen runs one queued refresh after the pending request');
  } finally { screen.unmount(); }
});

it('does not poll while backgrounded and refreshes again when the app becomes active', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    const before = screen.requests;
    screen.background();
    screen.advance(30_000); screen.tick(); await setImmediate();
    assert.equal(screen.requests, before);
    screen.refresh(); await setImmediate();
    assert.ok(screen.requests > before);
  } finally { screen.unmount(); }
});

it('shows an expired profile as OFF while the groups request remains pending', async () => {
  const screen = createScreen();
  const groups = screen.deferNextGroups();
  const profile = screen.deferProfiles();
  try {
    screen.render();
    screen.advance(11_000);
    profile.resolve({ is_free: true, free_until: new Date(Date.parse('2026-11-17T12:00:00Z') + 10_000).toISOString() });
    await setImmediate(); await setImmediate();
    assert.match(screen.render(), /\u3044\u307e\u3072\u307e\u3092ON/);
    assert.equal(screen.groupRequests, 1, 'groups are still pending while the profile state is rendered');
  } finally { groups.resolve(); screen.unmount(); }
});

it('keeps only one availability mutation when extension and OFF are invoked before rerender', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    screen.raceOffAndExtension();
    for (let index = 0; index < 5; index++) await setImmediate();
    assert.equal(screen.availabilityWrites, 1);
  } finally { screen.unmount(); }
});

it('refreshes remote availability and group counts on the active home poll', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    const requestsBefore = screen.requests;
    const groupsBefore = screen.groupRequests;
    screen.setAvailability({ is_free: false, free_until: null });
    screen.setRemoteGroupFreeCount(2);
    screen.advance(30_000); screen.tick();
    await setImmediate(); await setImmediate();
    assert.equal(screen.requests, requestsBefore + 1);
    assert.equal(screen.groupRequests, groupsBefore + 1);
    assert.match(screen.render(), /2人が暇/);
    assert.match(screen.render(), /いまひまをON/);
  } finally { screen.unmount(); }
});

it('releases the shared availability lock after failure so the user can retry', async () => {
  const screen = createScreen();
  try {
    screen.render(); await setImmediate();
    screen.failAvailabilityWrites();
    screen.extendAvailability(); await setImmediate(); await setImmediate();
    assert.equal(screen.availabilityWrites, 1);
    screen.allowAvailabilityWrites();
    screen.extendAvailability(); await setImmediate(); await setImmediate();
    assert.equal(screen.availabilityWrites, 2);
  } finally { screen.unmount(); }
});

it('an obsolete completion does not allow polling to supersede the latest pending request', async () => {
  const screen = createScreen();
  try {
    const older = screen.deferProfiles();
    screen.render();
    await setImmediate();
    const latest = screen.deferProfiles();
    screen.changed();
    await setImmediate();
    older.resolve({ username: 'obsolete' });
    await setImmediate();
    screen.advance(30_000);
    screen.tick();
    await setImmediate();
    assert.equal(screen.requests, 2, 'the active screen has one serialized refresh in flight');
    latest.resolve({ username: 'latest' });
    await setImmediate();
    await setImmediate();
    assert.equal(screen.requests, 3, 'the timer tick is coalesced into one queued request after the older request settles');
    assert.match(screen.render(), /latest/);
    assert.doesNotMatch(screen.render(), /obsolete/);
  } finally { screen.unmount(); }
});

for (const outcome of ['success', 'failure'] as const) {
  it(`does not update state after unmount when a pending request completes with ${outcome}`, async () => {
    const screen = createScreen();
    const pending = screen.deferProfiles();
    screen.render();
    await setImmediate();
    screen.unmount();
    const writes = screen.writes;
    screen.advance(70_000);
    if (outcome === 'success') pending.resolve();
    else pending.reject();
    await setImmediate();
    assert.equal(screen.writes, writes, 'unmounted completion must not update any state, including the clock');
  });
}


function startupLayout(failure: 'throw' | 'error', initialEvent = false, platform = 'android', signedIn = true,
  options: { noConfig?: boolean; logoutError?: boolean; deferRead?: boolean; authReadFailure?: boolean; availability?: 'ready' | 'logout-pending' | 'read-failed'; availabilityDiagnostic?: string; availabilityReport?: unknown; prepareFailure?: Error; pushToken?: boolean } = {}) {
  type TestSession = { user: { id: string }; access_token: string };
  let authListener: ((event: string, session: TestSession | null) => void) | undefined;
  let cursor = 0, reads = 0, failed = options.authReadFailure ?? true, prepared = 0, logoutRetries = 0;
  let resolveRead: (() => void) | undefined;
  const pendingRead = options.deferRead ? new Promise<void>(resolve => { resolveRead = resolve; }) : undefined;
  const states: unknown[] = [], effects: { deps: unknown[]; cleanup?: () => void }[] = [];
  const pending: (() => void)[] = [];
  const react = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(initial: unknown) {
      const i = cursor++;
      if (!(i in states)) states[i] = initial;
      return [states[i], (next: unknown) => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
      const i = cursor++;
      const previous = effects[i];
      if (!previous || previous.deps.length !== deps.length || deps.some((v, k) => !Object.is(v, previous.deps[k]))) {
        previous?.cleanup?.();
        effects[i] = { deps };
        pending.push(() => { effects[i].cleanup = effect(); });
      }
    },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot(); },
  };
  const Stack = Object.assign('stack', { Protected: 'protected', Screen: 'screen' });
  const module = loadSource<{ default(): unknown }>('app/_layout.tsx', {
    '@/components/android-chat-notification-navigation': { AndroidChatNotificationNavigation: 'android-chat-navigation' },
    '@/components/ios-chat-notification-navigation': { IosChatNotificationNavigation: 'ios-chat-navigation' },
    react, 'react-native': { ActivityIndicator: 'spinner', Button: 'button', Platform: { OS: platform },
      StyleSheet: { create: (s: unknown) => s } },
    ...(platform === 'web' ? {} : { 'expo-notifications': { addNotificationResponseReceivedListener: () => ({ remove() {} }),
      getLastNotificationResponseAsync: async () => null } }),
    'expo-router': { Stack, Redirect: 'redirect' }, 'expo-status-bar': { StatusBar: 'status' }, 'react-native-reanimated': {},
    '@/lib/entry-auth': { EntryAuthContext: { Provider: 'entry-auth' } },
    '@react-navigation/native': { DarkTheme: {}, DefaultTheme: {}, ThemeProvider: 'theme' },
    '@/components/themed-text': { ThemedText: 'text' }, '@/components/themed-view': { ThemedView: 'view' },
    '@/hooks/use-color-scheme': { useColorScheme: () => 'light' },
    '@/lib/notification-task': { handleFreeEndAction: async () => null },
    '@/lib/session-identity': { jwtSessionId: () => 'session' },
    '@/lib/push-notifications': { registerNotificationCategories: async () => {}, registerForPushNotificationsAsync: async () => options.pushToken ? 'offline-push-fixture' : null },
    '@/lib/startup-diagnostics': { getStartupDiagnosticCode,
      getStartupDiagnosticReport: (error: unknown) => getStartupDiagnosticReport(error) },
    '@/lib/logout': { logoutFlow: { subscribe() {}, isBlocked: () => Boolean(options.logoutError),
      getError: () => options.logoutError ? Error('Logout failed') : null,
      revision: () => 0, isAuthenticating: () => false, sessionAvailability: async () => options.availability ?? 'ready',
      getSessionAvailabilityDiagnostic: () => options.availabilityDiagnostic,
      getSessionAvailabilityReport: () => options.availabilityReport,
      prepareSession: async () => { prepared++; if (options.prepareFailure) throw options.prepareFailure; },
      save: async () => {}, signOut: () => { logoutRetries++; } } },
    '@/lib/supabase': { hasSupabaseConfig: !options.noConfig, supabase: options.noConfig ? null : { auth: {
      onAuthStateChange: (callback: typeof authListener) => {
        authListener = callback;
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async getSession() {
        reads++;
        if (failed && initialEvent) authListener?.('INITIAL_SESSION', null);
        if (pendingRead) await pendingRead;
        if (failed && failure === 'throw') throw Error('Auth storage unavailable');
        return { data: { session: failed || !signedIn ? null : { user: { id: 'self' }, access_token: 'test' } },
          error: failed ? Error('Auth storage unavailable') : null };
      },
    } } },
  }, { React: react, __DEV__: false });
  let tree: unknown;
  async function render() {
    for (let i = 0; i < 6; i++) {
      cursor = 0; tree = module.default();
      pending.splice(0).forEach(effect => effect());
      await setImmediate();
    }
    return JSON.stringify(tree);
  }
  function buttons(node: unknown): { title: string; onPress(): void }[] {
    if (!node || typeof node !== 'object') return [];
    const entry = node as { type?: string; props?: { title: string; onPress(): void }; children?: unknown[] };
    return [...(entry.type === 'button' && entry.props ? [entry.props] : []), ...(entry.children ?? []).flatMap(buttons)];
  }
  function entry(node: unknown): { destination: string | null; retry?: () => void; message?: string } | undefined {
    if (!node || typeof node !== 'object') return;
    const value = node as { type?: string; props?: { value: ReturnType<typeof entry> }; children?: unknown[] };
    return value.type === 'entry-auth' ? value.props?.value : value.children?.map(entry).find(Boolean);
  }
  function layout(node: unknown): ((args: { children: string; route: { name: string } }) => unknown) | undefined {
    if (!node || typeof node !== 'object') return;
    const value = node as { props?: { screenLayout?: ReturnType<typeof layout> }; children?: unknown[] };
    return value.props?.screenLayout ?? value.children?.map(layout).find(Boolean);
  }
  return { render,
    initial() { cursor = 0; tree = module.default(); return JSON.stringify(tree); },
    content(name: string) { return JSON.stringify(layout(tree)?.({ children: 'protected-content', route: { name } })); },
    retry() {
      failed = false;
      const retry = buttons(tree).find(b => b.title === '\u518d\u78ba\u8a8d')?.onPress ?? entry(tree)?.retry;
      assert.ok(retry); retry();
    },
    get entry() { return entry(tree); },
    get reads() { return reads; }, get prepared() { return prepared; }, get logoutRetries() { return logoutRetries; },
    resolveRead() { resolveRead?.(); },
    signIn() { authListener?.('SIGNED_IN', { user: { id: 'self' }, access_token: 'test' }); },
    close() { effects.forEach(effect => effect?.cleanup?.()); } };
}

it('mounts chat notification navigation only after Android session preparation', async () => {
  const screen = startupLayout('error');
  try {
    assert.doesNotMatch(await screen.render(), /android-chat-navigation/);
    screen.retry();
    assert.match(await screen.render(), /android-chat-navigation/);
  } finally { screen.close(); }
});
it('mounts iOS chat notification navigation only after session preparation', async () => {
  const screen = startupLayout('error', false, 'ios');
  try {
    assert.doesNotMatch(await screen.render(), /ios-chat-navigation/);
    screen.retry();
    assert.match(await screen.render(), /ios-chat-navigation/);
  } finally { screen.close(); }
});
it('signals completed Android token registration to the saved-response consumer', async () => {
  const screen = startupLayout('error', false, 'android', true, { pushToken: true });
  try {
    await screen.render(); screen.retry();
    assert.match(await screen.render(), /"registrationRevision":1/);
  } finally { screen.close(); }
});
for (const platform of ['ios', 'web']) it(`does not mount Android chat notification navigation on ${platform}`, async () => {
  const screen = startupLayout('error', false, platform);
  try { await screen.render(); screen.retry(); assert.doesNotMatch(await screen.render(), /android-chat-navigation/); }
  finally { screen.close(); }
});
for (const platform of ['android', 'web']) it(`does not mount iOS chat notification navigation on ${platform}`, async () => {
  const screen = startupLayout('error', false, platform);
  try { await screen.render(); screen.retry(); assert.doesNotMatch(await screen.render(), /ios-chat-navigation/); }
  finally { screen.close(); }
});

for (const failure of ['throw', 'error'] as const) {
  it(`startup Auth ${failure} reaches a retryable screen without INITIAL_SESSION`, async () => {
    const screen = startupLayout(failure);
    try {
      const failed = await screen.render();
      assert.match(failed, /\u30ed\u30b0\u30a4\u30f3/);
      assert.doesNotMatch(failed, /spinner|protected/);
      assert.equal(screen.reads, 1);
      assert.equal(screen.prepared, 0);
      screen.retry();
      assert.match(await screen.render(), /protected/);
      assert.equal(screen.reads, 2);
      assert.equal(screen.prepared, 1);
    } finally { screen.close(); }
  });
}

it('web public entry reports missing configuration instead of silently disabling navigation', async () => {
  const screen = startupLayout('error', false, 'web', false, { noConfig: true });
  try {
    await screen.render();
    assert.equal(screen.entry?.destination, null);
    assert.match(screen.entry?.message ?? '', /Supabase/);
  } finally { screen.close(); }
});

it('web public entry exposes logout failure and its retry without entering protected screens', async () => {
  const screen = startupLayout('error', false, 'web', true, { logoutError: true });
  try {
    await screen.render();
    assert.match(screen.entry?.message ?? '', /ログアウト/);
    assert.equal(screen.entry?.destination, null);
    assert.ok(screen.entry?.retry);
    screen.entry.retry();
    assert.equal(screen.logoutRetries, 1);
    assert.doesNotMatch(screen.content('modal'), /protected-content/);
  } finally { screen.close(); }
});


it('an INITIAL_SESSION null fallback cannot hide an explicit Auth read error', async () => {
  const screen = startupLayout('error', true);
  try {
    assert.match(await screen.render(), /\u30ed\u30b0\u30a4\u30f3/);
    assert.equal(screen.prepared, 0);
    screen.retry();
    assert.match(await screen.render(), /protected/);
    assert.equal(screen.prepared, 1);
  } finally { screen.close(); }
});

for (const platform of ['web', 'android', 'ios']) {
  it(`${platform} waits for the initial auth read after INITIAL_SESSION`, async () => {
    const screen = startupLayout('error', true, platform, true, { deferRead: true });
    try {
      const tree = await screen.render();
      if (platform === 'web') {
        assert.equal(screen.entry?.destination, null);
        assert.match(screen.content('modal'), /spinner/);
        assert.match(screen.content('sign-in'), /spinner/);
      } else {
        assert.match(tree, /spinner/);
        assert.doesNotMatch(tree, /protected/);
      }
      screen.resolveRead();
      const failed = await screen.render();
      if (platform === 'web') assert.match(screen.entry?.message ?? '', /ログイン状態を確認できませんでした/);
      else assert.match(failed, /ログイン状態を確認できませんでした/);
    } finally { screen.close(); }
  });
}

it('a newer sign-in is not overwritten by an older failed initial read', async () => {
  const screen = startupLayout('error', true, 'web', true, { deferRead: true });
  try {
    await screen.render();
    screen.signIn();
    await screen.render();
    assert.equal(screen.entry?.destination, '/(tabs)/home');
    screen.resolveRead();
    await screen.render();
    assert.equal(screen.entry?.destination, '/(tabs)/home');
  } finally { screen.close(); }
});

it('web root reaches an authenticated screen without loading native notification APIs', async () => {
  const screen = startupLayout('error', false, 'web');
  try {
    await screen.render();
    screen.retry();
    assert.match(await screen.render(), /protected/);
    assert.equal(screen.prepared, 1);
  } finally { screen.close(); }
});

for (const failure of ['throw', 'error'] as const) {
  it(`web public entry stays mounted on Auth ${failure}, then recovers its destination`, async () => {
    const screen = startupLayout(failure, true, 'web');
    try {
      const tree = await screen.render();
      assert.match(tree, /entry-auth/);
      assert.doesNotMatch(tree, /spinner/);
      assert.equal(screen.entry?.destination, null);
      assert.equal(typeof screen.entry?.retry, 'function');
      assert.match(screen.content('index'), /protected-content/);
      assert.match(screen.content('(tabs)'), /protected-content/);
      assert.match(screen.content('modal'), /ログイン状態を確認できませんでした/);
      screen.retry();
      await screen.render();
      assert.equal(screen.entry?.destination, '/(tabs)/home');
      assert.match(await screen.render(), /"initialRouteName":"\(tabs\)"/);
      assert.match(screen.content('sign-in'), /"href":"\/\(tabs\)\/home"/);
      assert.equal(screen.entry?.retry, undefined);
    } finally { screen.close(); }
  });
}

for (const platform of ['android', 'ios']) {
  it(`${platform} root retains the existing blocking auth guard`, async () => {
    const screen = startupLayout('error', false, platform);
    try {
      assert.doesNotMatch(await screen.render(), /entry-auth|protected/);
      screen.retry();
      const tree = await screen.render();
      assert.match(tree, /protected/);
      assert.match(tree, /"guard":false.*"name":"index"/);
    } finally { screen.close(); }
  });
}

it('web auth initialization keeps the navigator and public entry available while hiding protected contents', () => {
  const screen = startupLayout('error', false, 'web');
  try {
    assert.match(screen.initial(), /entry-auth|protected/);
    assert.equal(screen.entry?.destination, null);
    assert.equal(screen.entry?.retry, undefined);
    assert.match(screen.content('index'), /protected-content/);
    assert.match(screen.content('(tabs)'), /protected-content/);
    assert.match(screen.content('modal'), /spinner/);
    assert.match(screen.content('sign-in'), /spinner/);
  } finally { screen.close(); }
});

it('confirmed signed-out Web entry targets sign-in and uses it as the guarded-route fallback', async () => {
  const screen = startupLayout('error', false, 'web', false);
  try {
    await screen.render(); screen.retry();
    assert.match(await screen.render(), /"initialRouteName":"sign-in"/);
    assert.equal(screen.entry?.destination, '/sign-in');
    assert.match(screen.content('(tabs)'), /protected-content/);
    assert.match(screen.content('modal'), /"href":"\/sign-in"/);
    assert.doesNotMatch(screen.content('modal'), /protected-content/);
    assert.equal(screen.prepared, 0);
  } finally { screen.close(); }
});

for (const state of [
  { protectedGate: 'checking', signedIn: false, expected: /checking/ },
  { protectedGate: 'read-error', signedIn: false, expected: /read-error/ },
  { protectedGate: null, signedIn: false, expected: /"href":"\/sign-in"/ },
  { protectedGate: null, signedIn: true, expected: /protected-content/ },
]) {
  it(`web nested routes remain gated with ${state.expected}`, () => {
    const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }) };
    const tabsComponent = Object.assign(() => null, { Screen: 'tab-screen' });
    const tabs = loadSource<{ default(): { props: { screenLayout: (args: { children: string; route: { name: string } }) => unknown } } }>(
      'app/(tabs)/_layout.tsx', {
        'expo-router': { Stack: 'stack', Tabs: tabsComponent, Redirect: 'redirect' },
        'react-native': { Platform: { OS: 'web' } },
        '@/lib/entry-auth': { useEntryAuth: () => state },
        '@/components/navigation/bottom-navigation': { BottomNavigation: 'bottom-navigation' },
      }, { React: react, __DEV__: false });
    const content = JSON.stringify(tabs.default().props.screenLayout({ children: 'protected-content', route: { name: 'home' } }));
    assert.match(content, state.expected);
    if (!state.signedIn) assert.doesNotMatch(content, /protected-content/);
  });
}

for (const isDevelopment of [true, false]) {
  it(`preview content ${isDevelopment ? 'renders in' : 'is blocked outside'} development`, () => {
    const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }) };
    const preview = loadSource<{ default(): { type: string; props?: { href?: string } } }>(
      'app/(tabs)/preview.tsx', {
        react: { useState: () => [false, () => {}] },
        'expo-router': { Redirect: 'redirect' },
        '@/components/groups/group-card': { GroupCard: 'group-card' },
        '@/components/screen-layout': { ScreenLayout: 'screen-layout' },
        '@/components/ui/button': { Button: 'button' },
        '@/components/ui/switch': { Switch: 'switch' },
        '@/components/ui/text-field': { TextField: 'text-field' },
      }, { React: react, __DEV__: isDevelopment });
    const result = preview.default();
    if (isDevelopment) assert.equal(result.type, 'screen-layout');
    else {
      assert.equal(result.type, 'redirect');
      assert.equal(result.props?.href, '/(tabs)/home');
    }
  });
}

for (const state of [
  { destination: null },
  { destination: '/sign-in' },
  { destination: '/(tabs)/home' },
  { destination: null, retry: true, message: 'ログアウトを完了できませんでした。' },
] as const) {
  it(`landing button handles ${JSON.stringify(state)} without guessing auth state`, () => {
    const navigations: string[] = [];
    let retries = 0;
    const react = { createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }) };
    const page = loadSource<{ default(): { children: { props: { disabled: boolean; onPress(): void } }[] } }>('app/index.tsx', {
      'expo-router': { useRouter: () => ({ push: (href: string) => navigations.push(href) }) },
      'react-native': { Pressable: 'button', StyleSheet: { create: (s: unknown) => s } },
      '@/components/themed-text': { ThemedText: 'text' },
      '@/components/themed-view': { ThemedView: 'view' },
      '@/lib/entry-auth': { useEntryAuth: () => ({ destination: state.destination,
        message: 'message' in state ? state.message : undefined,
        retry: 'retry' in state ? () => { retries++; } : undefined }) },
    }, { React: react });
    const tree = page.default();
    if ('message' in state) assert.match(JSON.stringify(tree), /ログアウトを完了できませんでした/);
    const button = tree.children[2].props;
    assert.equal(button.disabled, state.destination === null && !('retry' in state));
    button.onPress();
    assert.deepEqual(navigations, state.destination ? [state.destination] : []);
    assert.equal(retries, 'retry' in state ? 1 : 0);
  });
}

it('shows AUTH_SESSION_READ_FAILED for Auth storage failures without exposing the error', async () => {
  const screen = startupLayout('throw', false, 'ios', true, { authReadFailure: true });
  try {
    const rendered = await screen.render();
    assert.match(rendered, /AUTH_SESSION_READ_FAILED/);
    assert.doesNotMatch(rendered, /Auth storage unavailable|access_token|user@example/);
  } finally { screen.close(); }
});

it('shows every fixed read-only device check on the startup error screen without private values', async () => {
  const screen = startupLayout('error', false, 'ios', true, {
    authReadFailure: false, availability: 'read-failed', availabilityDiagnostic: 'DEVICE_KEY_UNAVAILABLE',
    availabilityReport: {
      phase: 'startup', nativeStatus: 'key-loss', nativeCode: 'KEYCHAIN_KEY_NOT_FOUND',
      checks: [
        { name: 'secure-enclave', status: 'OK', code: 'SECURE_ENCLAVE_AVAILABLE' },
        { name: 'application-support', status: 'OK', code: 'APP_SUPPORT_AVAILABLE' },
        { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_PRESENT' },
        { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_PRESENT' },
        { name: 'record-validation', status: 'OK', code: 'IDENTITY_RECORD_VALID' },
        { name: 'keychain-lookup', status: 'OK', code: 'KEYCHAIN_KEY_NOT_FOUND' },
        { name: 'key-inspection', status: 'NOT_CHECKED', code: 'DIAGNOSTIC_NOT_CHECKED' },
      ],
    },
  });
  try {
    const rendered = await screen.render();
    assert.match(rendered, /device diagnostics/);
    assert.match(rendered, /startup/);
    assert.match(rendered, /application-support/);
    assert.match(rendered, /APP_SUPPORT_AVAILABLE/);
    assert.match(rendered, /KEYCHAIN_KEY_NOT_FOUND/);
    assert.match(rendered, /NOT_CHECKED/);
    assert.match(rendered, /DIAGNOSTIC_NOT_CHECKED/);
    assert.doesNotMatch(rendered, /installationId|private|token|user@example|error/);
  } finally { screen.close(); }
});

for (const platform of ['ios', 'android']) {
  it(`${platform} sends a new signed-out installation with no device id to sign-in`, async () => {
    const screen = startupLayout('error', false, platform, false, { authReadFailure: false, availability: 'ready' });
    try {
      const rendered = await screen.render();
      assert.match(rendered, /"initialRouteName":"sign-in"/);
      assert.doesNotMatch(rendered, /AUTH_SESSION_READ_FAILED|STARTUP_FAILURE_UNCLASSIFIED/);
      assert.equal(screen.prepared, 0);
    } finally { screen.close(); }
  });
}

for (const code of ['MANAGED_RECORD_READ_FAILED', 'MANAGED_STATE_INVALID', 'NATIVE_DEVICE_ID_READ_FAILED',
  'NATIVE_DEVICE_ID_INVALID', 'DEVICE_KEY_UNAVAILABLE', 'RECOVERY_API_CONFIGURATION_INVALID',
  'RECOVERY_API_REQUEST_FAILED', 'STARTUP_FAILURE_UNCLASSIFIED']) {
  it(`shows only ${code} when the managed startup stage fails`, async () => {
    const screen = startupLayout('error', false, 'ios', true, {
      authReadFailure: false, availability: 'read-failed', availabilityDiagnostic: code,
    });
    try {
      const rendered = await screen.render();
      assert.match(rendered, new RegExp(code));
      assert.doesNotMatch(rendered, /access_token|user@example|private request fixture|private native fixture/);
      assert.doesNotMatch(rendered, /spinner|protected/);
    } finally { screen.close(); }
  });
}

it('shows the classified prepareSession error or a fixed unclassified fallback', async () => {
  const secret = tagStartupDiagnostic(new Error('access_token=private-fixture user@example.test'), 'DEVICE_KEY_UNAVAILABLE');
  const screen = startupLayout('error', false, 'android', true, { authReadFailure: false, prepareFailure: secret });
  try {
    const rendered = await screen.render();
    assert.match(rendered, /DEVICE_KEY_UNAVAILABLE/);
    assert.doesNotMatch(rendered, /access_token|user@example|private-fixture/);
  } finally { screen.close(); }

  const unknown = startupLayout('error', false, 'android', true, {
    authReadFailure: false, prepareFailure: new Error('access_token=unknown user@example.test'),
  });
  try {
    const rendered = await unknown.render();
    assert.match(rendered, /STARTUP_FAILURE_UNCLASSIFIED/);
    assert.doesNotMatch(rendered, /access_token|user@example/);
  } finally { unknown.close(); }
});
