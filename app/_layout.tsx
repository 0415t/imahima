import { registerForPushNotificationsAsync, registerNotificationCategories } from '@/lib/push-notifications';
import type { Session } from '@supabase/supabase-js';
import type * as Notifications from 'expo-notifications';
import { DarkTheme, DefaultTheme, Redirect, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Button, Platform, StyleSheet } from 'react-native';
import 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { AndroidChatNotificationNavigation } from '@/components/android-chat-notification-navigation';
import { IosChatNotificationNavigation } from '@/components/ios-chat-notification-navigation';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { EntryAuthContext } from '@/lib/entry-auth';
// バックグラウンドタスクの定義・登録のためモジュールスコープで読み込む
import { handleFreeEndAction } from '@/lib/notification-task';
import { logoutFlow } from '@/lib/logout';
import { jwtSessionId } from '@/lib/session-identity';
import { getStartupDiagnosticCode, getStartupDiagnosticReport,
  type DeviceKeyDiagnosticReport, type StartupDiagnosticCode } from '@/lib/startup-diagnostics';
import { hasSupabaseConfig, supabase } from '@/lib/supabase';

export const unstable_settings = {
  anchor: 'sign-in',
};

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(Boolean(hasSupabaseConfig && supabase));
  const blocked = useSyncExternalStore(logoutFlow.subscribe, logoutFlow.isBlocked, logoutFlow.isBlocked);
  const logoutError = useSyncExternalStore(logoutFlow.subscribe, logoutFlow.getError, logoutFlow.getError);
  const [checkedSession, setCheckedSession] = useState<{ identity: string | Session | null; revision: number } | null>(null);
  const [storageReadFailed, setStorageReadFailed] = useState(false);
  const [authReadFailed, setAuthReadFailed] = useState(false);
  const [startupDiagnosticCode, setStartupDiagnosticCode] = useState<StartupDiagnosticCode | undefined>();
  const [startupDiagnosticReport, setStartupDiagnosticReport] = useState<DeviceKeyDiagnosticReport | undefined>();
  const [storageRetry, setStorageRetry] = useState(0);
  const [pushRegistrationRevision, setPushRegistrationRevision] = useState(0);
  const sessionUser = session?.user.id;
  const sessionId = session ? jwtSessionId(session.access_token) : undefined;
  const identity = sessionId ? `${sessionUser}:${sessionId}` : session;
  const revision = useSyncExternalStore(logoutFlow.subscribe, logoutFlow.revision, logoutFlow.revision);
  const authenticating = logoutFlow.isAuthenticating();
  const authorized = !supabase || (!blocked && !storageReadFailed && !authReadFailed
    && checkedSession?.identity === identity && (!session || (!authenticating && checkedSession.revision === revision)));
  const userId = authorized ? sessionUser : undefined;
  const ready = !isLoading && authorized && !blocked;
  const retryAuth = () => { setStartupDiagnosticCode(undefined); setStartupDiagnosticReport(undefined); setIsLoading(true); setStorageRetry(attempt => attempt + 1); };

  useEffect(() => {
    if (!hasSupabaseConfig || !supabase) {
      return;
    }

    let active = true;
    let authRevision = 0;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return;
      if (event !== 'INITIAL_SESSION') authRevision++;
      setSession(nextSession);
      if (event !== 'INITIAL_SESSION') setIsLoading(false);
    });
    const started = authRevision;
    // INITIAL_SESSION is not guaranteed when the SDK's storage read rejects.
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active || started !== authRevision) return;
      if (error) throw error;
      setSession(data.session);
      setAuthReadFailed(false);
      setStartupDiagnosticCode(undefined);
      setStartupDiagnosticReport(undefined);
    }).catch(() => {
      if (!active || started !== authRevision) return;
      setCheckedSession(null);
      setAuthReadFailed(true);
      setStartupDiagnosticCode('AUTH_SESSION_READ_FAILED');
      setStartupDiagnosticReport(undefined);
    }).finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; subscription.unsubscribe(); };
  }, [storageRetry]);

  useEffect(() => {
    if (isLoading || authReadFailed || blocked || authenticating || !supabase) return;
    let active = true;
    void logoutFlow.sessionAvailability().then(async availability => {
      if (!active) return;
      if (availability === 'ready' && session) await logoutFlow.prepareSession(session);
      if (!active) return;
      const diagnostic = logoutFlow.getSessionAvailabilityDiagnostic();
      setStartupDiagnosticReport(logoutFlow.getSessionAvailabilityReport());
      setStartupDiagnosticCode(availability === 'read-failed'
        ? diagnostic ?? 'STARTUP_FAILURE_UNCLASSIFIED' : diagnostic);
      setStorageReadFailed(availability === 'read-failed');
      setCheckedSession(availability === 'ready' ? { identity, revision } : null);
      if (availability === 'logout-pending') void logoutFlow.signOut();
    }).catch((error: unknown) => {
      if (!active) return;
      setCheckedSession(null);
      setStorageReadFailed(true);
      setStartupDiagnosticCode(getStartupDiagnosticCode(error) ?? 'STARTUP_FAILURE_UNCLASSIFIED');
      setStartupDiagnosticReport(getStartupDiagnosticReport(error));
    });
    return () => { active = false; };
  }, [authenticating, authReadFailed, blocked, isLoading, revision, identity, session, storageRetry]);

  useEffect(() => {
    void registerNotificationCategories().catch((error: unknown) => {
      console.error('[push] 通知カテゴリ登録失敗:', error);
    });
  }, []);

  useEffect(() => {
    if (!userId || Platform.OS === 'web') return;
    // Keep native listener installation synchronous; never load this API on web.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Notifications: typeof import('expo-notifications') = require('expo-notifications');
    let isActive = true;
    const handledResponses = new Set<string>();
    const processResponse = async (response: Notifications.NotificationResponse) => {
      const key = `${response.notification.request.identifier}:${response.actionIdentifier}`;
      if (!isActive || handledResponses.has(key)) return;
      const result = await handleFreeEndAction(response);
      if (isActive && logoutFlow.revision() === revision && result && !handledResponses.has(key) &&
          (result.ok || result.reason === 'conflict' || result.reason === 'timer-limit' || result.reason === 'not-authenticated')) {
        // Reuse the completed request, including when launch and listener share its promise.
        handledResponses.add(key);
        if (!result.ok && result.reason === 'timer-limit') {
          try { Alert.alert('imahima', '残り時間が24時間を超えるため延長できません。'); }
          catch (error: unknown) { console.error('[push] 延長結果の表示失敗:', error); }
        }
        const last = await Notifications.getLastNotificationResponseAsync();
        if (isActive && logoutFlow.revision() === revision &&
            last?.notification.request.identifier === response.notification.request.identifier &&
            last.actionIdentifier === response.actionIdentifier) {
          await Notifications.clearLastNotificationResponseAsync();
        }
      }
    };
    const processSafely = (response: Notifications.NotificationResponse) => {
      void processResponse(response).catch((error: unknown) => console.error('[push] 通知アクション処理失敗:', error));
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(processSafely);
    // 通知からの起動時はリスナー登録前に応答が届いている場合がある。
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (response) processSafely(response);
    }).catch((error: unknown) => console.error('[push] 起動時の通知取得失敗:', error));

    return () => {
      isActive = false;
      subscription.remove();
    };
  }, [userId, identity, revision]);

  useEffect(() => {
    if (!userId || Platform.OS === 'web') {
      return;
    }

    let isActive = true;
    let retryTimeout: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 1000;

    const register = async () => {
      try {
        const token = await registerForPushNotificationsAsync();
        if (!isActive || !token) {
          return;
        }

        await logoutFlow.save(userId, token);
        if (isActive && Platform.OS !== 'web') setPushRegistrationRevision(value => value + 1);
      } catch (error: unknown) {
        console.log('[push] 取得・保存に失敗しました:', error);

        if (isActive) {
          retryTimeout = setTimeout(() => {
            void register();
          }, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 60_000);
        }
      }
    };

    void register();

    return () => {
      isActive = false;
      if (retryTimeout) {
        clearTimeout(retryTimeout);
      }
    };
  }, [userId, identity, revision]);

  const authGate = blocked && logoutError ? (
    <ThemedView style={styles.loading}>
      <ThemedText accessibilityRole="alert">ログアウトを完了できませんでした。</ThemedText>
      {startupDiagnosticCode ? <ThemedText>診断コード: {startupDiagnosticCode}</ThemedText> : null}
      {startupDiagnosticReport ? <ThemedView>
        <ThemedText>device diagnostics ({startupDiagnosticReport.phase})</ThemedText>
        <ThemedText>native identity: {startupDiagnosticReport.nativeStatus} ({startupDiagnosticReport.nativeCode})</ThemedText>
        {startupDiagnosticReport.checks.map(check => <ThemedText key={check.name}>
          {check.name}: {check.status} ({check.code})
        </ThemedText>)}
      </ThemedView> : null}
      <Button title="再試行" onPress={() => { void logoutFlow.signOut(); }} />
    </ThemedView>
  ) : (authReadFailed || storageReadFailed) && !blocked ? (
    <ThemedView style={styles.loading}>
      <ThemedText accessibilityRole="alert">ログイン状態を確認できませんでした。</ThemedText>
      <ThemedText>診断コード: {startupDiagnosticCode ?? 'STARTUP_FAILURE_UNCLASSIFIED'}</ThemedText>
      {startupDiagnosticReport ? <ThemedView>
        <ThemedText>device diagnostics ({startupDiagnosticReport.phase})</ThemedText>
        <ThemedText>native identity: {startupDiagnosticReport.nativeStatus} ({startupDiagnosticReport.nativeCode})</ThemedText>
        {startupDiagnosticReport.checks.map(check => <ThemedText key={check.name}>
          {check.name}: {check.status} ({check.code})
        </ThemedText>)}
      </ThemedView> : null}
      <Button title="再確認" onPress={retryAuth} />
    </ThemedView>
  ) : !ready ? (
    <ThemedView style={styles.loading}>
      <ActivityIndicator size="large" />
    </ThemedView>
  ) : null;
  // Keep the web navigator mounted while auth settles. Gating its contents
  // preserves deep links and avoids resetting pathname during initialization.
  const isWeb = Platform.OS === 'web';

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      {Platform.OS !== 'web' && authGate ? authGate : (
        <EntryAuthContext.Provider value={{
          destination: ready && supabase ? (session ? '/(tabs)/home' : '/sign-in') : null,
          message: blocked
            ? logoutError ? 'ログアウトを完了できませんでした。' : 'ログアウト処理中です。'
            : !supabase ? 'Supabaseの接続設定がありません。EXPO_PUBLIC_SUPABASE_URLとEXPO_PUBLIC_SUPABASE_ANON_KEYを設定してください。'
            : !isLoading && (authReadFailed || storageReadFailed) ? 'ログイン状態を確認できませんでした。'
            : !ready ? 'ログイン状態を確認中です。' : undefined,
          retry: blocked && logoutError ? () => { void logoutFlow.signOut(); }
            : !isLoading && !blocked && (authReadFailed || storageReadFailed) ? retryAuth : undefined,
          retryHint: blocked && logoutError ? 'ログアウトを再試行します'
            : !isLoading && !blocked && (authReadFailed || storageReadFailed) ? 'ログイン状態の確認を再試行します' : undefined,
          protectedGate: authGate,
          signedIn: Boolean(session),
        }}>
          <Stack
            key={isWeb ? 'web' : session ? `${sessionUser}:${sessionId ?? revision}` : 'signed-out'}
            initialRouteName={session ? '(tabs)' : 'sign-in'}
            screenLayout={isWeb
              ? ({ children, route }) => {
                if (route.name === 'index' || route.name === '(tabs)') return <>{children}</>;
                if (authGate) return authGate;
                if (!session && route.name !== 'sign-in' && route.name !== 'email-confirmation') return <Redirect href="/sign-in" />;
                if (session && (route.name === 'sign-in' || route.name === 'email-confirmation')) return <Redirect href="/(tabs)/home" />;
                return <>{children}</>;
              }
              : undefined}>
            <Stack.Protected guard={isWeb || !session}>
              <Stack.Screen name="sign-in" options={{ headerShown: false }} />
              <Stack.Screen name="email-confirmation" options={{ headerShown: false }} />
            </Stack.Protected>
            <Stack.Protected guard={isWeb || Boolean(userId)}>
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'Modal' }} />
            </Stack.Protected>
            <Stack.Protected guard={Platform.OS === 'web'}>
              <Stack.Screen name="index" options={{ headerShown: false }} />
            </Stack.Protected>
          </Stack>
          {Platform.OS === 'android' && ready && session && (
            <AndroidChatNotificationNavigation session={session} revision={revision} registrationRevision={pushRegistrationRevision} />
          )}
          {Platform.OS === 'ios' && ready && session && (
            <IosChatNotificationNavigation session={session} revision={revision} registrationRevision={pushRegistrationRevision} />
          )}
        </EntryAuthContext.Provider>
      )}
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
});
