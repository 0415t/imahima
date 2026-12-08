import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { createGroup } from '@/lib/groups-api';
import { normalizeGroupName } from '@/lib/group-form-validation';
import { createOperationLock } from '@/lib/operation-lock';

export default function GroupCreateScreen() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const submitLock = useRef(createOperationLock());

  async function submit() {
    let normalized: string;
    try { normalized = normalizeGroupName(name); } catch (reason) { setError(reason instanceof Error ? reason.message : 'グループ名を確認してください。'); return; }
    if (!submitLock.current.acquire()) return;
    setSaving(true); setError(null);
    try {
      const result = await createGroup(normalized);
      router.replace({ pathname: '/groups/[id]', params: { id: result.group.id, name: result.group.name } });
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'グループを作成できませんでした。'); }
    finally { submitLock.current.release(); setSaving(false); }
  }

  return <ScreenLayout title="グループ作成" contentStyle={styles.body}>
    <Pressable accessibilityRole="button" accessibilityLabel="戻る" disabled={saving} onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable>
    <Text style={styles.title}>友達と集まる{ '\n' }グループを作ろう。</Text>
    <View style={styles.field}><Text style={styles.label}>グループ名</Text><TextField value={name} onChangeText={setName} maxLength={60} placeholder="例：いつメン" returnKeyType="done" onSubmitEditing={() => void submit()} /></View>
    <Text style={styles.hint}>1〜30文字で入力できます。</Text>
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    <Button title="グループを作成" loading={saving} disabled={saving} onPress={() => void submit()} />
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 16 }, back: { color: DesignTokens.colors.text, fontSize: 30 },
  title: { color: DesignTokens.colors.text, fontSize: 25, lineHeight: 38, fontWeight: '700', marginBottom: 8 },
  field: { gap: 8 }, label: { color: DesignTokens.colors.text, fontSize: 12, fontWeight: '700' },
  hint: { color: DesignTokens.colors.muted, fontSize: 11 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
});
