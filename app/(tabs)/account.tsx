import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter, type Href } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { getAccountProfile, type AccountProfile } from '@/lib/account-api';
import { countGroups } from '@/lib/groups-api';
import { isEffectivelyFree } from '@/lib/home-state';
import { subscribeAvailabilityChanged } from '@/lib/availability-events';
import { logoutFlow } from '@/lib/logout';
import { getSharedOperationLock } from '@/lib/operation-lock';

const profileEditLock = getSharedOperationLock('account:profile-edit');

export default function AccountTab() {
  const router = useRouter();
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [email, setEmail] = useState('');
  const [groupCount, setGroupCount] = useState<number | null>(null);
  const [groupCountError, setGroupCountError] = useState<string | null>(null);
  const [groupCountLoading, setGroupCountLoading] = useState(true);
  const [now, setNow] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const availabilityTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const profileGeneration = useRef(0);
  const groupsGeneration = useRef(0);
  const focused = useRef(false);

  const loadProfile = useCallback(async (active: () => boolean) => {
    const requestId = ++profileGeneration.current;
    const authRevision = logoutFlow.revision();
    const current = () => active() && focused.current && profileGeneration.current === requestId && logoutFlow.revision() === authRevision;
    try {
      await profileEditLock.waitUntilReleased();
      if (!current()) return;
      const account = await getAccountProfile();
      if (current()) {
        if (availabilityTimer.current) clearTimeout(availabilityTimer.current);
        availabilityTimer.current = null;
        const clock = Date.now();
        const deadline = account.profile.free_until ? Date.parse(account.profile.free_until) : NaN;
        if (account.profile.is_free && Number.isFinite(deadline) && deadline > clock) {
          availabilityTimer.current = setTimeout(() => { availabilityTimer.current = null; setNow(Date.now()); }, deadline - clock);
        }
        setProfile(account.profile); setEmail(account.email); setNow(clock); setError(null);
      }
    } catch (reason) {
      if (current()) setError(reason instanceof Error ? reason.message : 'アカウントを読み込めませんでした。');
    } finally { if (current()) setLoading(false); }
  }, []);

  const loadGroupCount = useCallback(async (active: () => boolean) => {
    const requestId = ++groupsGeneration.current;
    const authRevision = logoutFlow.revision();
    const requestCurrent = () => active() && groupsGeneration.current === requestId;
    const current = () => requestCurrent() && logoutFlow.revision() === authRevision;
    try {
      const count = await countGroups();
      if (current()) { setGroupCount(count); setGroupCountError(null); }
    } catch (reason) {
      if (current()) { setGroupCount(null); setGroupCountError(reason instanceof Error ? reason.message : 'グループ数を取得できませんでした。'); }
    } finally { if (requestCurrent()) setGroupCountLoading(false); }
  }, []);

  useFocusEffect(useCallback(() => {
    let mounted = true; focused.current = true;
    setLoading(true);
    setGroupCountLoading(true);
    setGroupCount(null); setGroupCountError(null);
    void loadProfile(() => mounted);
    void loadGroupCount(() => mounted);
    const unsubscribeAvailability = subscribeAvailabilityChanged(() => { void loadProfile(() => mounted); });
    return () => { mounted = false; focused.current = false; profileGeneration.current += 1; groupsGeneration.current += 1; unsubscribeAvailability(); if (availabilityTimer.current) clearTimeout(availabilityTimer.current); availabilityTimer.current = null; };
  }, [loadGroupCount, loadProfile]));

  return <ScreenLayout title="マイページ" contentStyle={styles.body}>
    {loading ? <ActivityIndicator color={DesignTokens.colors.primary} /> : null}
    {error ? <Pressable accessibilityRole="button" disabled={loading} onPress={() => { setLoading(true); void loadProfile(() => focused.current); }}><Text accessibilityRole="alert" style={styles.error}>{error}　再読み込み</Text></Pressable> : null}
    {!loading && !error && profile ? <>
      <View style={styles.profileCard}>
        <Text style={styles.eyebrow}>MY PROFILE</Text>
        <Text numberOfLines={2} style={styles.name}>{profile.username ?? '名前未設定'}</Text>
        <Button title="プロフィールを編集" variant="outline" onPress={() => router.push('/account/profile' as Href)} />
      </View>
      <View style={styles.summary}>
        <Pressable accessibilityRole="button" accessibilityLabel="グループ数を再読み込み" disabled={groupCountLoading} onPress={() => { setGroupCountLoading(true); setGroupCount(null); setGroupCountError(null); void loadGroupCount(() => focused.current); }} style={styles.summaryCell}><Text style={styles.number}>{groupCountLoading ? "…" : groupCount ?? "—"}</Text><Text style={styles.caption}>参加グループ</Text>{groupCountError ? <Text style={styles.error}>{groupCountError}</Text> : null}</Pressable>
        <View style={styles.summaryCell}><Text style={styles.availability}>{isEffectivelyFree(profile.is_free, profile.free_until, now) ? '暇ON' : '暇OFF'}</Text><Text style={styles.caption}>現在のあなた</Text></View>
      </View>
      <Pressable accessibilityRole="button" style={styles.settingsCard} onPress={() => router.push('/account/settings' as Href)}>
        <View style={styles.settingsText}><Text style={styles.settingsTitle}>設定</Text><Text style={styles.caption}>通知・アカウント</Text><Text numberOfLines={1} style={styles.email}>{email}</Text></View>
        <Text style={styles.chevron}>›</Text>
      </Pressable>
    </> : null}
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 20, backgroundColor: '#f7f9f6' }, profileCard: { backgroundColor: DesignTokens.colors.secondary, borderRadius: 24, padding: 24, gap: 8 },
  eyebrow: { color: DesignTokens.colors.primary, fontSize: 11, fontWeight: '700', letterSpacing: 1 }, name: { color: DesignTokens.colors.text, fontSize: 30, lineHeight: 40, fontWeight: '800', marginBottom: 8 },
  summary: { backgroundColor: '#fff', borderRadius: 18, padding: 18, flexDirection: 'row', gap: 24 }, summaryCell: { flex: 1, gap: 4 }, number: { color: DesignTokens.colors.primary, fontSize: 26, fontWeight: '800' }, availability: { color: DesignTokens.colors.text, fontSize: 20, fontWeight: '700' }, caption: { color: DesignTokens.colors.muted, fontSize: 12 },
  settingsCard: { minHeight: 78, backgroundColor: '#fff', borderRadius: 16, padding: 18, flexDirection: 'row', alignItems: 'center', gap: 12 }, settingsText: { flex: 1, gap: 4 }, settingsTitle: { color: DesignTokens.colors.text, fontSize: 14, fontWeight: '700' }, email: { color: DesignTokens.colors.muted, fontSize: 11 }, chevron: { color: DesignTokens.colors.muted, fontSize: 24 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
});
