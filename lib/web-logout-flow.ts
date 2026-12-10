import type { createLogoutFlow, LogoutSession } from './logout-flow';
import { jwtSessionId } from './session-identity';
import type { StartupDiagnosticCode } from './startup-diagnostics';

type Dependencies = {
    session(): Promise<LogoutSession | null>;
    signOut(): Promise<void>;
    onSessionChange(listener: (session: LogoutSession | null) => void): () => void;
};

// Only UI coordination lives here. Supabase owns persistence, refresh and cross-tab sync.
export function createWebLogoutFlow(deps: Dependencies): ReturnType<typeof createLogoutFlow> {
    const listeners = new Set<() => void>();
    let identity: string | null | undefined;
    let revision = 0;
    let blocked = false;
    let authenticating = false;
    let error: Error | null = null;
    let leaving: Promise<{ error: Error | null }> | undefined;
    let logoutTarget: string | null | undefined;
    let unsubscribe: (() => void) | undefined;
    let sessionAvailabilityDiagnostic: StartupDiagnosticCode | undefined;

    function sessionIdentity(session: LogoutSession | null) {
        return session ? `${session.user.id}:${jwtSessionId(session.access_token) ?? session.access_token}` : null;
    }

    function changed() {
        revision++;
        for (const listener of listeners) {
            try { listener(); } catch { /* Observers cannot interrupt auth transitions. */ }
        }
    }

    function observe(session: LogoutSession | null) {
        const next = sessionIdentity(session);
        if (identity === next) return;
        identity = next;
        changed();
    }

    async function read() {
        const current = await deps.session();
        observe(current);
        return current;
    }

    async function sessionAvailability(): Promise<'ready' | 'logout-pending' | 'read-failed'> {
        sessionAvailabilityDiagnostic = undefined;
        if (blocked) return 'logout-pending';
        try {
            await read();
            return blocked ? 'logout-pending' : 'ready';
        } catch {
            sessionAvailabilityDiagnostic = 'AUTH_SESSION_READ_FAILED';
            return 'read-failed';
        }
    }

    async function canUseSession() {
        return !authenticating && await sessionAvailability() === 'ready' && !blocked && !authenticating;
    }

    async function authenticate<T>(operation: () => PromiseLike<T>): Promise<T> {
        if (authenticating || blocked || leaving) throw new Error('認証またはログアウト処理を完了してください。');
        authenticating = true;
        changed();
        try {
            if (await read()) throw new Error('Sign out before starting another session');
            const result = await operation();
            await read();
            return result;
        } finally {
            authenticating = false;
            changed();
        }
    }

    async function prepareSession(expected: LogoutSession) {
        if (blocked || authenticating) throw new Error('Session is unavailable');
        const current = await read();
        if (blocked || authenticating || sessionIdentity(current) !== sessionIdentity(expected)) {
            throw new Error('Session changed');
        }
    }

    function signOut() {
        if (leaving) return leaving;
        if (authenticating) return Promise.resolve({ error: new Error('認証処理を実行中です。') });
        const retrying = blocked;
        // Preserve the last observed target before the session read can fail.
        if (!retrying) logoutTarget = identity;
        blocked = true;
        error = null;
        changed();
        leaving = Promise.resolve().then(async () => {
            const current = await read();
            // A retry must never log out an account opened in another tab meanwhile.
            if (current && (logoutTarget === undefined ? retrying : sessionIdentity(current) !== logoutTarget)) {
                error = new Error(logoutTarget === undefined
                    ? 'ログアウト対象を確認できません。現在のセッションを確認してから、もう一度ログアウトしてください。'
                    : 'ログアウト対象のセッションが変更されました。再確認してください。');
                logoutTarget = undefined;
                blocked = false;
                changed();
                return { error };
            }
            logoutTarget = sessionIdentity(current);
            await deps.signOut();
            if (await read()) throw new Error('ローカルセッションの削除を確認できませんでした。');
            logoutTarget = undefined;
            blocked = false;
            changed();
            return { error: null };
        }).catch((failure: unknown) => {
            // Even if the SDK cleared storage, an error is not a confirmed remote logout.
            error = failure instanceof Error ? failure : new Error('ログアウトを完了できませんでした。');
            changed();
            return { error };
        }).finally(() => { leaving = undefined; });
        return leaving;
    }

    return {
        authenticate, prepareSession, signOut, sessionAvailability, canUseSession,
        save: async () => {},
        canUseNotification: async () => false,
        revision: () => revision,
        isBlocked: () => blocked,
        isAuthenticating: () => authenticating,
        getError: () => error,
        getSessionAvailabilityDiagnostic: () => sessionAvailabilityDiagnostic,
        getSessionAvailabilityReport: () => undefined,
        subscribe(listener) {
            listeners.add(listener);
            unsubscribe ??= deps.onSessionChange(observe);
            return () => {
                listeners.delete(listener);
                if (!listeners.size) { unsubscribe?.(); unsubscribe = undefined; }
            };
        },
    };
}
