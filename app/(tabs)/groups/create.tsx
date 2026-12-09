import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { createGroup } from '@/lib/groups-api';
import { normalizeGroupName } from '@/lib/group-form-validation';
import { getSharedOperationLock } from '@/lib/operation-lock';
import { logoutFlow } from '@/lib/logout';

const groupCreateLock = getSharedOperationLock('group:create');

export default function GroupCreateScreen() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const focused = useRef(false);
  const focusGeneration = useRef(0);

  useFocusEffect(useCallback(() => {
    const generation = ++focusGeneration.current;
    focused.current = true;
    setSaving(groupCreateLock.isLocked());
    const unsubscribe = groupCreateLock.subscribe(() => setSaving(groupCreateLock.isLocked()));
    return () => { focused.current = false; focusGeneration.current = generation + 1; unsubscribe(); };
  }, []));

  async function submit() {
    let normalized: string;
    try { normalized = normalizeGroupName(name); } catch (reason) { setError(reason instanceof Error ? reason.message : 'グループ名を確認してください。'); return; }
    if (!focused.current || !groupCreateLock.acquire()) return;
    const generation = focusGeneration.current;
    const authRevision = logoutFlow.revision();
    const current = () => focused.current && focusGeneration.current === generation && logoutFlow.revision() === authRevision;
    setSaving(true); setError(null);
    try {
      const result = await createGroup(normalized);
      if (current()) router.replace({ pathname: '/groups/[id]', params: { id: result.group.id, name: result.group.name } });
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : 'グループを作成できませんでした。'); }
    finally { groupCreateLock.release(); if (current()) setSaving(groupCreateLock.isLocked()); }
  }

  return <ScreenLayout title="グループ作成" contentStyle={styles.body}>
    <Pressable accessibilityRole="button" accessibilityLabel="戻る" disabled={saving || groupCreateLock.isLocked()} onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable>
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
