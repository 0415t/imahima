import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { getGroup, renameGroup } from '@/lib/groups-api';
import { normalizeGroupName } from '@/lib/group-form-validation';
import { getSharedOperationLock } from '@/lib/operation-lock';

export default function GroupSettingsScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [name, setName] = useState('');
  const [isCreator, setIsCreator] = useState(false);
  const [loading, setLoading] = useState(true);
  const [groupReady, setGroupReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const screenGeneration = useRef(0);
  const retryLoad = useRef<(() => void) | null>(null);
  const saveLock = useRef(getSharedOperationLock(`group-rename:${id}`)).current;

  useFocusEffect(useCallback(() => {
    const generation = ++screenGeneration.current;
    let active = true;
    let pendingRead = false;
    const unsubscribe = saveLock.subscribe(() => { if (active) setSaving(saveLock.isLocked()); });
    setSaving(saveLock.isLocked());
    const loadGroup = async () => {
      if (!active || pendingRead) return;
      pendingRead = true;
      try {
        if (saveLock.isLocked()) await saveLock.waitUntilReleased();
        if (!active || screenGeneration.current !== generation) return;
        const group = await getGroup(id);
        if (active && screenGeneration.current === generation) {
          setName(group.name);
          setIsCreator(group.is_creator);
          setGroupReady(true);
        }
      } catch (reason) {
        if (active && screenGeneration.current === generation) setError(reason instanceof Error ? reason.message : 'グループ設定を取得できませんでした。');
      } finally {
        pendingRead = false;
        if (active && screenGeneration.current === generation) setLoading(false);
      }
    };
    const reloadGroup = () => {
      if (pendingRead) return;
      setLoading(true);
      setGroupReady(false);
      setError(null);
      void loadGroup();
    };
    retryLoad.current = reloadGroup;
    setLoading(true);
    setGroupReady(false);
    setError(null);
    void loadGroup();
    return () => {
      active = false;
      screenGeneration.current += 1;
      if (retryLoad.current === reloadGroup) retryLoad.current = null;
      unsubscribe();
      setSaving(false);
    };
  }, [id, saveLock]));

  async function save() {
    if (loading || !groupReady || saveLock.isLocked()) return;
    let value: string;
    try { value = normalizeGroupName(name); } catch (reason) { setError(reason instanceof Error ? reason.message : 'グループ名を確認してください。'); return; }
    if (!saveLock.acquire()) return;
    const generation = screenGeneration.current;
    setError(null);
    try { await renameGroup(id, value); if (screenGeneration.current === generation) router.replace({ pathname: '/groups/[id]', params: { id, name: value } }); }
    catch (reason) { if (screenGeneration.current === generation) setError(reason instanceof Error ? reason.message : 'グループ名を変更できませんでした。'); }
    finally { saveLock.release(); }
  }

  return <ScreenLayout title="グループ設定" contentStyle={styles.body}>
    <Pressable accessibilityRole="button" accessibilityLabel="グループに戻る" onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable>
    {loading ? <ActivityIndicator color={DesignTokens.colors.primary} /> : null}
    {isCreator ? <>
      <Text style={styles.title}>グループ名を変更</Text>
      <TextField value={name} onChangeText={setName} maxLength={60} placeholder="グループ名" />
      <Button title="変更を保存" loading={saving} disabled={saving || loading || !groupReady} onPress={() => void save()} />
    </> : <Text style={styles.description}>一般メンバーの設定</Text>}
    <Button title="グループから退出" variant="danger" onPress={() => router.push({ pathname: '/groups/[id]/leave', params: { id } })} />
    {error ? <>
      <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <Button title="再読み込み" variant="outline" disabled={loading} onPress={() => retryLoad.current?.()} />
    </> : null}
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 16 }, back: { color: DesignTokens.colors.text, fontSize: 30 }, title: { color: DesignTokens.colors.text, fontSize: 20, fontWeight: '700' },
  description: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
});
