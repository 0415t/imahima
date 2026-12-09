import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { joinGroup } from '@/lib/groups-api';
import { normalizeInviteCode } from '@/lib/group-form-validation';
import { createOperationLock } from '@/lib/operation-lock';

export default function GroupJoinScreen() {
  const router = useRouter();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const focusGeneration = useRef(0);
  const submitLock = useRef(createOperationLock());

  useFocusEffect(useCallback(() => {
    const generation = ++focusGeneration.current;
    return () => { if (focusGeneration.current === generation) focusGeneration.current += 1; };
  }, []));

  async function submit() {
    let inviteCode: string;
    try { inviteCode = normalizeInviteCode(code); } catch (reason) { setError(reason instanceof Error ? reason.message : '招待コードを確認してください。'); return; }
    if (!submitLock.current.acquire()) return;
    const generation = focusGeneration.current;
    setSaving(true); setError(null);
    try {
      const result = await joinGroup(inviteCode);
      if (generation > 0 && focusGeneration.current === generation) router.replace({ pathname: '/groups/[id]', params: { id: result.group.id, name: result.group.name } });
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'グループに参加できませんでした。'); }
    finally { submitLock.current.release(); setSaving(false); }
  }

  return <ScreenLayout title="グループ参加" contentStyle={styles.body}>
    <Pressable accessibilityRole="button" accessibilityLabel="戻る" onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable>
    <Text style={styles.title}>招待コードで、{ '\n' }グループに参加。</Text>
    <Text style={styles.hint}>友達から受け取ったコードを入力してください。</Text>
    <TextField value={code} onChangeText={setCode} editable={!saving} autoCapitalize="none" autoCorrect={false} maxLength={64} placeholder="招待コード" returnKeyType="done" onSubmitEditing={() => { if (!submitLock.current.isLocked()) void submit(); }} />
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    <Button title="グループに参加" loading={saving} disabled={saving} onPress={() => void submit()} />
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 16 }, back: { color: DesignTokens.colors.text, fontSize: 30 },
  title: { color: DesignTokens.colors.text, fontSize: 25, lineHeight: 38, fontWeight: '700', marginBottom: 4 },
  hint: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
});
