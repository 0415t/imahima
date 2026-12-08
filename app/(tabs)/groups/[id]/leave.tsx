import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { leaveGroup } from '@/lib/groups-api';

export default function LeaveGroupScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setSaving(true); setError(null);
    try { await leaveGroup(id); router.replace('/groups'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'グループから退出できませんでした。'); }
    finally { setSaving(false); }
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
