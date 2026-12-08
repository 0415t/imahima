import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { getAccountProfile, updateDisplayName } from '@/lib/account-api';
import { normalizeDisplayName } from '@/lib/display-name';
import { createOperationLock } from '@/lib/operation-lock';

export default function EditProfileScreen() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveLock = useRef(createOperationLock());

  useEffect(() => {
    let active = true;
    void getAccountProfile().then(result => { if (active) setName(result.profile.username ?? ''); })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'プロフィールを読み込めませんでした。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function save() {
    let normalized: string;
    try { normalized = normalizeDisplayName(name); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '表示名を確認してください。'); return; }
    if (!saveLock.current.acquire()) return;
    setSaving(true); setError(null);
    try { await updateDisplayName(normalized); router.back(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '表示名を更新できませんでした。'); }
    finally { saveLock.current.release(); setSaving(false); }
  }

  return <ScreenLayout title="プロフィール編集" contentStyle={styles.body}>
    <Pressable accessibilityRole="button" accessibilityLabel="マイページに戻る" disabled={saving} onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable>
    <Text style={styles.title}>表示名を変更</Text>
    {loading ? <ActivityIndicator color={DesignTokens.colors.primary} /> : <>
      <Text style={styles.label}>表示名</Text>
      <TextField value={name} onChangeText={setName} maxLength={60} placeholder="表示名を入力" returnKeyType="done" onSubmitEditing={() => void save()} />
      <Text style={styles.hint}>1〜30文字（Unicodeコードポイント数）で入力してください。絵文字の組み合わせは複数文字として数える場合があります。</Text>
    </>}
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    <Button title="変更を保存" loading={saving} disabled={saving || loading} onPress={() => void save()} />
    <Button title="キャンセル" variant="outline" disabled={saving} onPress={() => router.back()} />
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 16, backgroundColor: '#f7f9f6' }, back: { color: DesignTokens.colors.text, fontSize: 30 }, title: { color: DesignTokens.colors.text, fontSize: 23, fontWeight: '700' },
  label: { color: DesignTokens.colors.text, fontSize: 12, fontWeight: '700', marginBottom: -8 }, hint: { color: DesignTokens.colors.muted, fontSize: 11, lineHeight: 17 }, error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
});
