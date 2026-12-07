import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter, type Href } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { getAccountProfile, type AccountProfile } from '@/lib/account-api';
import { listGroups } from '@/lib/groups-api';
import { isEffectivelyFree } from '@/lib/home-state';

export default function AccountTab() {
  const router = useRouter();
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [email, setEmail] = useState('');
  const [groupCount, setGroupCount] = useState(0);
  const [now, setNow] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (active: () => boolean) => {
    try {
      const [account, groups] = await Promise.all([getAccountProfile(), listGroups()]);
      if (active()) { setProfile(account.profile); setEmail(account.email); setGroupCount(groups.length); setNow(Date.now()); setError(null); }
    } catch (reason) {
      if (active()) setError(reason instanceof Error ? reason.message : 'アカウントを読み込めませんでした。');
    } finally { if (active()) setLoading(false); }
  }, []);

  useFocusEffect(useCallback(() => {
    let mounted = true;
    setLoading(true);
    void load(() => mounted);
    return () => { mounted = false; };
  }, [load]));

  return <ScreenLayout title="マイページ" contentStyle={styles.body}>
    {loading ? <ActivityIndicator color={DesignTokens.colors.primary} /> : null}
    {error ? <Pressable accessibilityRole="button" onPress={() => { setLoading(true); void load(() => true); }}><Text accessibilityRole="alert" style={styles.error}>{error}　再読み込み</Text></Pressable> : null}
    {!loading && !error && profile ? <>
      <View style={styles.profileCard}>
        <Text style={styles.eyebrow}>MY PROFILE</Text>
        <Text numberOfLines={2} style={styles.name}>{profile.username ?? '名前未設定'}</Text>
        <Button title="プロフィールを編集" variant="outline" onPress={() => router.push('/account/profile' as Href)} />
      </View>
      <View style={styles.summary}>
        <View style={styles.summaryCell}><Text style={styles.number}>{groupCount}</Text><Text style={styles.caption}>参加グループ</Text></View>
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
