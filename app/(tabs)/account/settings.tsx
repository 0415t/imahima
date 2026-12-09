import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { DesignTokens } from '@/constants/design-tokens';
import { getAccountProfile, getNotificationSettings, updateNotificationSetting, type NotificationSettings } from '@/lib/account-api';
import { logoutFlow } from '@/lib/logout';
import { getSharedOperationLock } from '@/lib/operation-lock';

const notificationSettingsLock = getSharedOperationLock('account:notification-settings');

const options: { key: keyof NotificationSettings; label: string }[] = [
  { key: 'member_free', label: '暇ON通知' },
  { key: 'chat_message', label: 'チャット通知' },
  { key: 'free_end', label: '暇終了5分前通知' },
];

export default function AccountSettingsScreen() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(notificationSettingsLock.isLocked());
  const [showLogout, setShowLogout] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const focused = useRef(false);
  const focusGeneration = useRef(0);

  useFocusEffect(useCallback(() => {
    const generation = ++focusGeneration.current + reload;
    focusGeneration.current = generation;
    let active = true;
    focused.current = true;
    const authRevision = logoutFlow.revision();
    const current = () => active && focused.current && focusGeneration.current === generation && logoutFlow.revision() === authRevision;
    const unsubscribe = notificationSettingsLock.subscribe(() => setSaving(notificationSettingsLock.isLocked()));
    setSaving(notificationSettingsLock.isLocked());
    setLoading(true); setError(null);
    void (async () => {
      try {
        await notificationSettingsLock.waitUntilReleased();
        if (!current()) return;
        const [account, preferences] = await Promise.all([getAccountProfile(), getNotificationSettings()]);
        if (current()) { setEmail(account.email); setSettings(preferences); }
      } catch (reason) {
        if (current()) setError(reason instanceof Error ? reason.message : '設定を読み込めませんでした。');
      } finally { if (current()) setLoading(false); }
    })();
    return () => { active = false; focused.current = false; focusGeneration.current += 1; unsubscribe(); };
  }, [reload]));

  async function toggle(key: keyof NotificationSettings) {
    if (!settings || !notificationSettingsLock.acquire()) return;
    const generation = focusGeneration.current;
    const authRevision = logoutFlow.revision();
    const current = () => focused.current && focusGeneration.current === generation && logoutFlow.revision() === authRevision;
    setSaving(true); setError(null);
    try { const updated = await updateNotificationSetting(key, !settings[key]); if (current()) setSettings(updated); }
    catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : '通知設定を更新できませんでした。'); }
    finally { notificationSettingsLock.release(); if (current()) setSaving(notificationSettingsLock.isLocked()); }
  }

  async function signOut() {
    if (!notificationSettingsLock.acquire()) return;
    const generation = focusGeneration.current;
    const authRevision = logoutFlow.revision();
    const current = () => focused.current && focusGeneration.current === generation && logoutFlow.revision() === authRevision;
    setSaving(true); setError(null);
    try {
      const result = await logoutFlow.signOut();
      if (result.error) setError('ログアウトを完了できませんでした。再試行してください。');
      else setShowLogout(false);
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : 'ログアウトを完了できませんでした。再試行してください。'); }
    finally { notificationSettingsLock.release(); if (current()) setSaving(notificationSettingsLock.isLocked()); }
  }

  return <>
    <ScreenLayout title="設定" contentStyle={styles.body}>
      <Button title="‹ マイページに戻る" variant="outline" onPress={() => router.replace('/account')} style={styles.backButton} />
      <Text style={styles.section}>アカウント</Text>
      <View style={styles.accountCard}><Text style={styles.label}>メールアドレス</Text><Text numberOfLines={2} style={styles.email}>{email || '読み込み中'}</Text></View>
      <Text style={styles.section}>通知</Text>
      <View style={styles.notifications}>
        {loading ? <ActivityIndicator color={DesignTokens.colors.primary} /> : options.map(option => (
          <View key={option.key} style={styles.row}>
            <Text style={styles.rowLabel}>{option.label}</Text>
            <Switch value={settings?.[option.key] ?? false} accessibilityLabel={option.label} disabled={saving || loading || !settings} onValueChange={() => void toggle(option.key)} />
          </View>
        ))}
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {!loading && error ? <Button title="通知設定を再読み込み" variant="outline" onPress={() => { setError(null); setLoading(true); setReload(value => value + 1); }} /> : null}
      <Button title="ログアウト" variant="danger" onPress={() => setShowLogout(true)} disabled={saving || loading} />
      <Text style={styles.version}>imahima　v1.0.0</Text>
    </ScreenLayout>

    <Modal transparent visible={showLogout} animationType="fade" onRequestClose={() => { if (!saving) setShowLogout(false); }}>
      <View style={styles.overlay}>
        <View style={styles.dialog}>
          <Text style={styles.dialogTitle}>本当にログアウトする？後で暇になっても知らないよ〜！</Text>
          <Text style={styles.dialogDescription}>再び利用するにはログインが必要です。{'\n'}あなたのプロフィールやグループは残ります。</Text>
          <Button title="ログアウト" variant="danger" loading={saving} disabled={saving} onPress={() => void signOut()} />
          <Button title="キャンセル" variant="outline" disabled={saving} onPress={() => setShowLogout(false)} />
        </View>
      </View>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  body: { gap: 16, backgroundColor: '#f7f9f6' }, backButton: { alignSelf: 'flex-start', minHeight: 40, paddingHorizontal: 12 }, section: { color: DesignTokens.colors.muted, fontSize: 12, fontWeight: '700', marginTop: 4 },
  accountCard: { backgroundColor: '#fff', borderRadius: 16, padding: 18, gap: 8 }, label: { color: DesignTokens.colors.muted, fontSize: 12 }, email: { color: DesignTokens.colors.text, fontSize: 15, fontWeight: '700' },
  notifications: { backgroundColor: '#fff', borderRadius: 18, padding: 18, gap: 22 }, row: { minHeight: 28, flexDirection: 'row', alignItems: 'center', gap: 10 }, rowLabel: { flex: 1, color: DesignTokens.colors.text, fontSize: 14, fontWeight: '700' },
  version: { color: DesignTokens.colors.muted, fontSize: 11, textAlign: 'center' }, error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
  overlay: { flex: 1, backgroundColor: 'rgba(20,41,33,0.4)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }, dialog: { width: '100%', maxWidth: 342, backgroundColor: '#fff', padding: 24, borderRadius: 24, gap: 16 },
  dialogTitle: { color: DesignTokens.colors.text, fontSize: 20, fontWeight: '700', lineHeight: 30 }, dialogDescription: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
});
