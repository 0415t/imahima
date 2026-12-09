import { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { leaveGroup } from '@/lib/groups-api';
import { logoutFlow } from '@/lib/logout';
import { getSharedOperationLock } from '@/lib/operation-lock';

const leaveLocks = new Map<string, ReturnType<typeof getSharedOperationLock>>();
function lockFor(id: string) {
  let lock = leaveLocks.get(id);
  if (!lock) { lock = getSharedOperationLock(`group:leave:${id}`); leaveLocks.set(id, lock); }
  return lock;
}

export default function LeaveGroupScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const lock = lockFor(id);
  const [saving, setSaving] = useState(lock.isLocked());
  const [error, setError] = useState<string | null>(null);
  const focused = useRef(false);
  const focusGeneration = useRef(0);
  useFocusEffect(useCallback(() => {
    const generation = ++focusGeneration.current;
    focused.current = true;
    setSaving(lock.isLocked());
    const unsubscribe = lock.subscribe(() => setSaving(lock.isLocked()));
    return () => { focused.current = false; focusGeneration.current = generation + 1; unsubscribe(); };
  }, [lock]));
  async function confirm() {
    if (!id || !focused.current || !lock.acquire()) return;
    const generation = focusGeneration.current;
    const authRevision = logoutFlow.revision();
    const targetGroupId = id;
    const current = () => focused.current && focusGeneration.current === generation && id === targetGroupId && logoutFlow.revision() === authRevision;
    setSaving(true); setError(null);
    try { await leaveGroup(id); if (current()) router.replace('/groups'); }
    catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : 'グループから退出できませんでした。'); }
    finally { lock.release(); if (current()) setSaving(lock.isLocked()); }
  }
  return <ScreenLayout title="グループ退出" contentStyle={styles.body}>
    <Text style={styles.title}>グループから{ '\n' }退出しますか？</Text>
    <Text style={styles.description}>退出すると、グループのメンバーやチャットを確認できなくなります。</Text>
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    <Button title="退出する" variant="danger" loading={saving} disabled={saving} onPress={() => void confirm()} />
    <Button title="キャンセル" variant="outline" disabled={saving} onPress={() => router.back()} />
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 16 }, title: { color: DesignTokens.colors.text, fontSize: 25, lineHeight: 38, fontWeight: '700' },
  description: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, padding: 12, borderRadius: 12 },
});
