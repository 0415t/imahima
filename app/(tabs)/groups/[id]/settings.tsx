import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { getGroup, renameGroup } from '@/lib/groups-api';
import { normalizeGroupName } from '@/lib/group-form-validation';

export default function GroupSettingsScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [name, setName] = useState('');
  const [isCreator, setIsCreator] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const screenGeneration = useRef(0);
  const saveOperation = useRef(0);

  useFocusEffect(useCallback(() => {
    const generation = ++screenGeneration.current;
    let active = true;
    void getGroup(id).then(group => { if (active && screenGeneration.current === generation) { setName(group.name); setIsCreator(group.is_creator); } })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'グループ設定を取得できませんでした。'); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      screenGeneration.current += 1;
      saveOperation.current += 1;
      setSaving(false);
    };
  }, [id]));

  async function save() {
    let value: string;
    try { value = normalizeGroupName(name); } catch (reason) { setError(reason instanceof Error ? reason.message : 'グループ名を確認してください。'); return; }
    const generation = screenGeneration.current;
    const operation = ++saveOperation.current;
    setSaving(true); setError(null);
    try { await renameGroup(id, value); if (screenGeneration.current === generation) router.replace({ pathname: '/groups/[id]', params: { id, name: value } }); }
    catch (reason) { if (screenGeneration.current === generation) setError(reason instanceof Error ? reason.message : 'グループ名を変更できませんでした。'); }
    finally { if (saveOperation.current === operation) setSaving(false); }
  }

  return <ScreenLayout title="グループ設定" contentStyle={styles.body}>
    <Pressable accessibilityRole="button" accessibilityLabel="グループに戻る" onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable>
    {loading ? <ActivityIndicator color={DesignTokens.colors.primary} /> : null}
    {isCreator ? <>
      <Text style={styles.title}>グループ名を変更</Text>
      <TextField value={name} onChangeText={setName} maxLength={60} placeholder="グループ名" />
      <Button title="変更を保存" loading={saving} disabled={saving || loading} onPress={() => void save()} />
    </> : <Text style={styles.description}>一般メンバーの設定</Text>}
    <Button title="グループから退出" variant="danger" onPress={() => router.push({ pathname: '/groups/[id]/leave', params: { id } })} />
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 16 }, back: { color: DesignTokens.colors.text, fontSize: 30 }, title: { color: DesignTokens.colors.text, fontSize: 20, fontWeight: '700' },
  description: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
});
