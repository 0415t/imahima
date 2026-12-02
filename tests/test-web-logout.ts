import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebLogoutFlow } from '../lib/web-logout-flow';
import type { LogoutSession } from '../lib/logout-flow';
import { loadSource } from './helpers/load-source';

function session(user = 'alice', id = 'session-a', version = 0): LogoutSession {
    const payload = Buffer.from(JSON.stringify({ session_id: id })).toString('base64url');
    return { user: { id: user }, access_token: `e30.${payload}.test${version}` };
}

function fixture() {
    let current: LogoutSession | null = null;
    let readFailed = false;
    let logoutFailed: 'retain' | 'clear' | undefined;
    let signOutCalls = 0;
    const observers = new Set<(s: LogoutSession | null) => void>();
    const emit = (s: LogoutSession | null) => { current = s; observers.forEach(fn => fn(s)); };
    const deps = {
        async session() { if (readFailed) throw new Error('storage unavailable'); return current; },
        async signOut() {
            signOutCalls++;
            if (logoutFailed !== 'retain') emit(null);
            if (logoutFailed) throw new Error('logout unavailable');
        },
        onSessionChange(fn: (s: LogoutSession | null) => void) { observers.add(fn); return () => { observers.delete(fn); }; },
    };
    return { flow: createWebLogoutFlow(deps), restart: () => createWebLogoutFlow(deps), emit,
        failRead(value: boolean) { readFailed = value; },
        failLogout(value?: 'retain' | 'clear') { logoutFailed = value; },
        get signOutCalls() { return signOutCalls; }, get observerCount() { return observers.size; } };
}

test('web starts signed out, authenticates once and restores SDK-owned sessions', async () => {
    const f = fixture();
    assert.equal(await f.flow.sessionAvailability(), 'ready');
    const pending = Promise.withResolvers<void>();
    const login = f.flow.authenticate(async () => { await pending.promise; f.emit(session()); return 'authenticated'; });
    assert.equal(f.flow.isAuthenticating(), true);
    assert.equal(await f.flow.canUseSession(), false);
    await assert.rejects(f.flow.authenticate(async () => {}));
    pending.resolve();
    assert.equal(await login, 'authenticated');
    assert.equal(f.flow.isAuthenticating(), false);
    await f.restart().prepareSession(session());
    await assert.rejects(f.flow.prepareSession(session('bob', 'session-b')));
    await assert.rejects(f.flow.authenticate(async () => {}), /Sign out/);
});

test('SDK auth events invalidate old work, while a token refresh keeps the same identity', async () => {
    const f = fixture(), other = f.restart();
    let notifications = 0;
    const off = f.flow.subscribe(() => { notifications++; });
    const offOther = other.subscribe(() => {});
    f.emit(session());
    const revision = f.flow.revision(), otherRevision = other.revision();
    f.emit(session('alice', 'session-a', 1));
    assert.equal(f.flow.revision(), revision);
    f.emit(session('bob', 'session-b'));
    assert.ok(f.flow.revision() > revision);
    assert.ok(other.revision() > otherRevision);
    f.emit(null); // Definitive expiry or another tab's logout.
    assert.equal(await f.flow.sessionAvailability(), 'ready');
    assert.ok(notifications >= 3);
    off(); offOther(); assert.equal(f.observerCount, 0);
});

for (const failure of ['retain', 'clear'] as const) {
    test(`logout error with SDK session ${failure} stays an error and can be retried`, async () => {
        const f = fixture(); f.emit(session()); f.failLogout(failure);
        const revision = f.flow.revision();
        const first = f.flow.signOut();
        assert.equal(f.flow.signOut(), first);
        assert.equal(f.flow.isBlocked(), true);
        assert.ok(f.flow.revision() > revision);
        assert.equal(await f.flow.canUseSession(), false);
        assert.ok((await first).error);
        assert.ok(f.flow.getError());
        assert.equal(await f.flow.sessionAvailability(), 'logout-pending');
        await assert.rejects(f.flow.authenticate(async () => {}));
        // No persistent logout record: a reload uses only the SDK's state.
        assert.equal(await f.restart().sessionAvailability(), 'ready');
        f.failLogout(); assert.deepEqual(await f.flow.signOut(), { error: null });
        assert.equal(f.flow.isBlocked(), false); assert.equal(f.flow.getError(), null);
    });
}

test('failed logout retry never signs out a different session opened in another tab', async () => {
    const f = fixture();
    const snapshots: (Error | null)[] = [];
    const off = f.flow.subscribe(() => { snapshots.push(f.flow.getError()); });
    try {
        f.emit(session()); f.failLogout('retain');
        await f.flow.signOut();
        f.emit(session('bob', 'session-b'));
        const result = await f.flow.signOut();
        assert.ok(result.error);
        assert.equal(f.flow.getError(), result.error);
        assert.equal(snapshots.at(-1), result.error);
        assert.equal(f.signOutCalls, 1);
        assert.equal(f.flow.isBlocked(), false);
        await f.flow.prepareSession(session('bob', 'session-b'));
    } finally { off(); }
});

for (const scenario of [
    { observed: true, switched: true },
    { observed: false, switched: true },
    { observed: true, switched: false },
]) {
    test(`initial logout read fails: observed=${scenario.observed}, switched=${scenario.switched}`, async () => {
        const f = fixture();
        const off = scenario.observed ? f.flow.subscribe(() => {}) : () => {};
        try {
            f.emit(session());
            f.failRead(true);
            assert.ok((await f.flow.signOut()).error);
            assert.equal(f.signOutCalls, 0);
            if (scenario.switched) f.emit(session('bob', 'session-b'));
            f.failRead(false);
            const result = await f.flow.signOut();
            if (scenario.switched) {
                assert.ok(result.error, 'retry must require reconfirmation before logging out the new session');
                assert.equal(f.flow.getError(), result.error);
                assert.equal(f.signOutCalls, 0);
                assert.equal(f.flow.isBlocked(), false);
                await f.flow.prepareSession(session('bob', 'session-b'));
                // Once the caller reconfirms, a fresh logout must still work.
                assert.equal((await f.flow.signOut()).error, null);
            } else {
                assert.equal(result.error, null, 'retry against the originally observed session must work');
            }
            assert.equal(f.signOutCalls, 1);
            assert.equal(f.flow.getError(), null);
        } finally { off(); }
    });
}

test('storage read failures stay failures, then recover without a logout or native API', async () => {
    const f = fixture(); f.failRead(true);
    assert.equal(await f.flow.sessionAvailability(), 'read-failed');
    await assert.rejects(f.flow.authenticate(async () => assert.fail('must not authenticate')));
    assert.equal(await f.flow.canUseSession(), false);
    f.failRead(false); assert.equal(await f.flow.sessionAvailability(), 'ready');
    await f.flow.save('alice', 'not-a-push-token');
    assert.equal(await f.flow.canUseNotification(Date.now()), false);
    assert.equal(f.signOutCalls, 0);
});

test('web adapter propagates SDK errors, uses local scope and disposes its subscription', async () => {
    let error: Error | null = new Error('SDK logout failed'), unsubscribed = 0;
    const { logoutFlow } = loadSource<{ logoutFlow: ReturnType<typeof createWebLogoutFlow> }>('lib/logout.web.ts', {
        './web-logout-flow': { createWebLogoutFlow },
        './supabase': { supabase: { auth: {
            getSession: async () => ({ data: { session: null }, error: null }),
            signOut: async (options: unknown) => { assert.deepEqual(JSON.parse(JSON.stringify(options)), { scope: 'local' }); return { error }; },
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() { unsubscribed++; } } } }),
        } } },
    }, { window: {} });
    const off = logoutFlow.subscribe(() => {});
    assert.ok((await logoutFlow.signOut()).error);
    error = null; assert.equal((await logoutFlow.signOut()).error, null);
    off(); assert.equal(unsubscribed, 1);
});

test('web SDK config keeps URL session detection disabled and enables refresh only in the browser', () => {
    for (const browser of [false, true]) {
        const storage = {};
        const module = loadSource<{ createSupabaseClient(url: string, key: string): unknown }>('lib/supabase.web.ts', {
            '@supabase/supabase-js': { createClient(_url: string, _key: string, options: { auth: unknown }) { return options.auth; } },
            './auth-storage': { __esModule: true, default: storage },
            './auth-url': { scrubAuthCredentialsFromUrl() {} },
        }, { process: { env: {} }, ...(browser ? { window: {} } : {}) });
        assert.deepEqual(JSON.parse(JSON.stringify(module.createSupabaseClient('https://example.invalid', 'public'))), {
            autoRefreshToken: browser, persistSession: true, detectSessionInUrl: false, storage: {},
        });
    }
});

test('web notification modules have no native imports or side effects', async () => {
    const push = loadSource<{ registerNotificationCategories(): Promise<void>; registerForPushNotificationsAsync(): Promise<null> }>(
        'lib/push-notifications.web.ts', {});
    const task = loadSource<{ handleFreeEndAction(response: unknown): Promise<null> }>('lib/notification-task.web.ts', {
        './free-end-action': { FREE_END_CATEGORY: 'free_end', EXTEND_30_ACTION: 'extend_30' },
    });
    await push.registerNotificationCategories();
    assert.equal(await push.registerForPushNotificationsAsync(), null);
    assert.equal(await task.handleFreeEndAction({ actionIdentifier: 'extend_30' }), null);
});
