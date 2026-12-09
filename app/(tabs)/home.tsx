import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { GroupCard } from '@/components/groups/group-card';
import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { apiBaseUrl } from '@/lib/api-url';
import { notifyAvailabilityChanged, subscribeAvailabilityChanged } from '@/lib/availability-events';
import { logoutFlow } from '@/lib/logout';
import { getSharedOperationLock } from '@/lib/operation-lock';
import { supabase } from '@/lib/supabase';
import { formatRemaining, isEffectivelyFree } from '@/lib/home-state';

type Profile = { id: string; username: string | null; is_free: boolean | null; free_until: string | null };
type GroupSummary = { id: string; name: string; member_count: number; free_count: number };
const availabilityOperationLock = getSharedOperationLock('availability:update');

export default function HomeScreen() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [now, setNow] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [groupLoading, setGroupLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groupError, setGroupError] = useState<string | null>(null);
  const requestGeneration = useRef(0);
  const refreshRef = useRef<((active: () => boolean, invalidate?: boolean) => Promise<void>) | null>(null);
  const refreshInFlight = useRef(false);
  const queuedRefresh = useRef<(() => boolean) | null>(null);
  const availabilityRevision = useRef(0);
  const focused = useRef(false);

  const refresh = useCallback(async (active: () => boolean, invalidate = true) => {
    const requestId = invalidate ? ++requestGeneration.current : requestGeneration.current;
    if (refreshInFlight.current) {
      queuedRefresh.current = active;
      return;
    }
    refreshInFlight.current = true;
    const revision = logoutFlow.revision();
    const profileAvailabilityRevision = availabilityRevision.current;
    const isCurrent = () => active() && revision === logoutFlow.revision() && requestId === requestGeneration.current;
    setGroupLoading(true);
    try {
      if (!supabase) throw new Error('接続設定がありません。');
      const { data: auth, error: authError } = await supabase.auth.getSession();
      if (authError || !auth.session || !await logoutFlow.canUseSession()) throw new Error('ログイン状態を確認できませんでした。');
      const ownResult = await supabase.from('profiles').select('id, username, is_free, free_until').eq('id', auth.session.user.id).maybeSingle();
      if (ownResult.error || !ownResult.data) throw new Error('プロフィールを取得できませんでした。');
      if (isCurrent()) {
        setProfile(current => {
          const next = ownResult.data as Profile;
          return profileAvailabilityRevision === availabilityRevision.current || !current
            ? next
            : { ...next, is_free: current.is_free, free_until: current.free_until };
        });
        setError(null);
        setIsLoading(false);
        setNow(Date.now());
      }
      let groupRows: GroupSummary[] = [];
      const base = apiBaseUrl();
      let failedGroups = !base;
      try {
      if (base) {
        const response = await fetch(`${base}/groups?limit=20`, { headers: { Authorization: `Bearer ${auth.session.access_token}` } });
        if (!response.ok) throw new Error('グループを取得できませんでした。');
        const result = await response.json() as { groups?: GroupSummary[] };
        groupRows = Array.isArray(result.groups) ? result.groups : [];
      }
      } catch { failedGroups = true; }
      if (isCurrent()) {
        if (!failedGroups) setGroups(groupRows);
        setGroupError(failedGroups ? 'グループを取得できませんでした。' : null);
        setNow(Date.now());
      }
    } catch {
      if (isCurrent()) {
        setProfile(null);
        setGroups([]);
        setError('ホーム情報を取得できませんでした。再読み込みしてください。');
      }
    } finally {
      if (isCurrent()) { setIsLoading(false); setGroupLoading(false); }
      refreshInFlight.current = false;
      const nextRefresh = queuedRefresh.current;
      queuedRefresh.current = null;
      if (nextRefresh?.() && AppState.currentState === 'active') void refreshRef.current?.(nextRefresh);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    let mounted = true;
    focused.current = true;
    refreshRef.current = refresh;
    const active = () => mounted;
    const load = () => { void refresh(active); };
    setIsLoading(true); setGroupLoading(true);
    load();
    const unsubscribeAvailability = subscribeAvailabilityChanged(load);
    const appState = AppState.addEventListener('change', state => { if (state === 'active') load(); });
    const unsubscribe = logoutFlow.subscribe(load);
    const unsubscribeOperationLock = availabilityOperationLock.subscribe(() => setIsSaving(availabilityOperationLock.isLocked()));
    setIsSaving(availabilityOperationLock.isLocked());
    const timer = setInterval(() => {
      if (AppState.currentState !== 'active') return;
      setNow(Date.now());
      void refresh(active, false);
    }, 30_000);
    return () => {
      mounted = false; focused.current = false; requestGeneration.current += 1; queuedRefresh.current = null;
      appState.remove(); unsubscribe(); unsubscribeAvailability(); unsubscribeOperationLock(); clearInterval(timer);
    };
  }, [refresh]));

  async function updateAvailability(isFree: boolean, durationMinutes?: number | null) {
    if (!supabase || !availabilityOperationLock.acquire()) return;
    const revision = logoutFlow.revision();
    const isCurrent = () => revision === logoutFlow.revision();
    setError(null);
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session || !await logoutFlow.canUseSession()) throw new Error();
      const base = apiBaseUrl();
      if (!base) throw new Error();
      const response = await fetch(`${base}/profiles/me/is-free`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_free: isFree, ...(isFree ? { duration_minutes: durationMinutes ?? null } : {}) }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { is_free: boolean; free_until: string | null };
      if (!isCurrent()) return;
      availabilityRevision.current += 1;
      setProfile(current => current ? { ...current, is_free: result.is_free, free_until: result.free_until } : current);
      setNow(Date.now());
      notifyAvailabilityChanged();
      if (isFree && durationMinutes) router.replace('/(tabs)/home');
    } catch {
      if (isCurrent()) setError('暇状態を更新できませんでした。もう一度お試しください。');
    } finally {
      availabilityOperationLock.release();
    }
  }

  async function extendAvailability() {
    if (!supabase || !availabilityOperationLock.acquire()) return;
    const revision = logoutFlow.revision();
    const isCurrent = () => revision === logoutFlow.revision();
    setError(null);
    try {
      const { data } = await supabase.auth.getSession();
      const base = apiBaseUrl();
      if (!data.session || !base || !await logoutFlow.canUseSession()) throw new Error();
      const response = await fetch(`${base}/profiles/me/is-free/extend`, {
        method: 'POST', headers: { Authorization: `Bearer ${data.session.access_token}` },
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { is_free: boolean; free_until: string | null };
      if (!isCurrent()) return;
      availabilityRevision.current += 1;
      setProfile(current => current ? { ...current, is_free: result.is_free, free_until: result.free_until } : current);
      setNow(Date.now());
      notifyAvailabilityChanged();
    } catch {
      if (isCurrent()) setError('タイマーを延長できませんでした。24時間を超えていないか確認してください。');
    } finally { availabilityOperationLock.release(); }
  }

  const isFree = isEffectivelyFree(profile?.is_free ?? false, profile?.free_until ?? null, now);

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.content}>
          <View style={styles.header}><Text style={styles.brand}>imahima</Text><Text style={styles.greeting}>{profile?.username ?? ''}</Text></View>
          <View style={styles.body}>
            <Pressable accessibilityRole="button" disabled={isSaving || isLoading || !profile}
              onPress={() => { if (isFree) void updateAvailability(false); else router.push('/(tabs)/timer-settings'); }}
              style={[styles.availability, isFree ? styles.availabilityOn : undefined, (isSaving || isLoading) && styles.disabled]}>
              <Text style={[styles.availabilityText, isFree && styles.availabilityTextOn]}>{isFree ? 'いま暇をOFF' : 'いまひまをON'}</Text>
            </Pressable>
            {isFree ? (
              <View style={styles.timerRow}>
                <Text style={styles.timerLabel}>◷ 自動OFFまで {formatRemaining(profile?.free_until ?? null, now)}</Text>
                {profile?.free_until ? <Button title="30分延長" variant="outline" loading={isSaving} onPress={() => void extendAvailability()} style={styles.extendButton} /> : null}
              </View>
            ) : <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/timer-settings')}><Text style={styles.timerLink}>◷ 自動OFFタイマーを設定  ›</Text></Pressable>}

            <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>参加中のグループ</Text><Text style={styles.count}>{groups.length}</Text></View>
            {groupLoading ? <ActivityIndicator style={styles.state} color={DesignTokens.colors.primary} /> : null}
            {error ? <Pressable accessibilityRole="button" onPress={() => { setIsLoading(true); void refresh(() => focused.current); }}><Text accessibilityRole="alert" style={styles.error}>{error}</Text></Pressable> : null}
            {groupError ? <Pressable accessibilityRole="button" onPress={() => { setIsLoading(true); void refresh(() => focused.current); }}><Text accessibilityRole="alert" style={styles.error}>{groupError}　再読み込み</Text></Pressable> : null}
            {!groupLoading && !error && !groupError && groups.length === 0 ? <Text style={styles.empty}>参加中のグループはありません。</Text> : null}
            {groups.map(group => <GroupCard key={group.id} title={group.name}
              subtitle={`${group.free_count}人が暇 · メンバー${group.member_count}人`}
              onPress={() => router.push({ pathname: '/groups/[id]', params: { id: group.id } } as unknown as Href)} />)}
            <View style={styles.actions}>
              <Button title="＋ グループ作成" onPress={() => router.push('/groups/create' as Href)} style={styles.action} />
              <Button title="招待コードで参加" variant="outline" onPress={() => router.push('/groups/join' as Href)} style={styles.action} />
            </View>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f7f9f6' }, scroll: { flexGrow: 1 },
  content: { width: '100%', maxWidth: 430, flex: 1, alignSelf: 'center' },
  header: { height: 64, paddingHorizontal: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brand: { color: DesignTokens.colors.primary, fontSize: 26, fontWeight: '800' },
  greeting: { color: DesignTokens.colors.muted, fontSize: 13 },
  body: { paddingHorizontal: 24, paddingTop: 12, paddingBottom: 24, gap: 16 },
  availability: { minHeight: 100, borderRadius: 16, backgroundColor: DesignTokens.colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  availabilityOn: { backgroundColor: DesignTokens.colors.secondary, borderWidth: 1, borderColor: DesignTokens.colors.primary },
  availabilityText: { color: '#fff', fontSize: 27, fontWeight: '800' }, availabilityTextOn: { color: DesignTokens.colors.primary },
  disabled: { opacity: 0.55 }, timerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  timerLabel: { flex: 1, color: DesignTokens.colors.primary, fontSize: 12, fontWeight: '700' },
  extendButton: { minHeight: 38, paddingHorizontal: 10 },
  timerLink: { color: DesignTokens.colors.muted, fontSize: 12 }, sectionHeader: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  sectionTitle: { color: DesignTokens.colors.muted, fontSize: 12, fontWeight: '700' }, count: { color: DesignTokens.colors.muted, fontSize: 12 },
  state: { marginVertical: 12 }, error: { color: DesignTokens.colors.danger, padding: 12, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12 },
  empty: { color: DesignTokens.colors.muted, fontSize: 13, paddingVertical: 8 }, actions: { flexDirection: 'row', gap: 10 }, action: { flex: 1, minHeight: 52 },
});
