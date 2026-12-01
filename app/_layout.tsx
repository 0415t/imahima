import { registerForPushNotificationsAsync, registerNotificationCategories } from '@/lib/push-notifications';
import type { Session } from '@supabase/supabase-js';
import type * as Notifications from 'expo-notifications';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Button, Platform, StyleSheet } from 'react-native';
import 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
// バックグラウンドタスクの定義・登録のためモジュールスコープで読み込む
import { handleFreeEndAction } from '@/lib/notification-task';
import { logoutFlow } from '@/lib/logout';
import { jwtSessionId } from '@/lib/session-identity';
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
  const [storageRetry, setStorageRetry] = useState(0);
  const sessionUser = session?.user.id;
  const sessionId = session ? jwtSessionId(session.access_token) : undefined;
  const identity = sessionId ? `${sessionUser}:${sessionId}` : session;
  const revision = useSyncExternalStore(logoutFlow.subscribe, logoutFlow.revision, logoutFlow.revision);
  const authenticating = logoutFlow.isAuthenticating();
  const authorized = !supabase || (!blocked && !storageReadFailed && !authReadFailed
    && checkedSession?.identity === identity && (!session || (!authenticating && checkedSession.revision === revision)));
  const userId = authorized ? sessionUser : undefined;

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
      setIsLoading(false);
    });
    const started = authRevision;
    // INITIAL_SESSION is not guaranteed when the SDK's storage read rejects.
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active || started !== authRevision) return;
      if (error) throw error;
      setSession(data.session);
      setAuthReadFailed(false);
    }).catch(() => {
      if (!active || started !== authRevision) return;
      setCheckedSession(null);
      setAuthReadFailed(true);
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
      setStorageReadFailed(availability === 'read-failed');
      setCheckedSession(availability === 'ready' ? { identity, revision } : null);
      if (availability === 'logout-pending') void logoutFlow.signOut();
    }).catch(() => {
      if (!active) return;
      setCheckedSession(null);
      setStorageReadFailed(true);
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

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      {blocked && logoutError ? (
        <ThemedView style={styles.loading}>
          <ThemedText accessibilityRole="alert">ログアウトを完了できませんでした。</ThemedText>
          <Button title="再試行" onPress={() => { void logoutFlow.signOut(); }} />
        </ThemedView>
      ) : (authReadFailed || storageReadFailed) && !blocked ? (
        <ThemedView style={styles.loading}>
          <ThemedText accessibilityRole="alert">ログイン状態を確認できませんでした。</ThemedText>
          <Button title="再確認" onPress={() => { setIsLoading(true); setStorageRetry(attempt => attempt + 1); }} />
        </ThemedView>
      ) : isLoading || !authorized || blocked ? (
        <ThemedView style={styles.loading}>
          <ActivityIndicator size="large" />
        </ThemedView>
      ) : (
        <Stack key={session ? `${sessionUser}:${sessionId ?? revision}` : 'signed-out'}>
          <Stack.Protected guard={!session}>
            <Stack.Screen name="sign-in" options={{ headerShown: false }} />
          </Stack.Protected>
          <Stack.Protected guard={Boolean(userId)}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'Modal' }} />
          </Stack.Protected>
        </Stack>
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
