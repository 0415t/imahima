import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { GroupCard } from '@/components/groups/group-card';
import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { listGroups, type GroupSummary } from '@/lib/groups-api';

export default function GroupsTab() {
  const router = useRouter();
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestGeneration = useRef(0);
  const focused = useRef(false);

  const load = useCallback(async (active: () => boolean) => {
    const requestId = ++requestGeneration.current;
    const current = () => active() && requestGeneration.current === requestId;
    try {
      const result = await listGroups();
      if (current()) { setGroups(result); setError(null); }
    } catch (reason) {
      if (current()) setError(reason instanceof Error ? reason.message : 'グループを取得できませんでした。');
    } finally { if (current()) setLoading(false); }
  }, []);

  useFocusEffect(useCallback(() => {
    let mounted = true; focused.current = true;
    setLoading(true);
    void load(() => mounted);
    return () => { mounted = false; focused.current = false; requestGeneration.current += 1; };
  }, [load]));

  return <ScreenLayout title="グループ" subtitle="友達と「ひま」を共有しよう。" contentStyle={styles.body}>
    <View style={styles.actions}>
      <Button title="＋ グループ作成" onPress={() => router.push('/groups/create')} style={styles.action} />
      <Button title="招待コードで参加" variant="outline" onPress={() => router.push('/groups/join')} style={styles.action} />
    </View>
    <Text style={styles.section}>参加中のグループ  {groups.length}</Text>
    {loading ? <ActivityIndicator color={DesignTokens.colors.primary} style={styles.state} /> : null}
    {error ? <Pressable onPress={() => { setLoading(true); void load(() => focused.current); }}><Text accessibilityRole="alert" style={styles.error}>{error}　再読み込み</Text></Pressable> : null}
    {!loading && !error && groups.length === 0 ? <Text style={styles.empty}>参加中のグループはありません。作成するか、招待コードで参加しましょう。</Text> : null}
    {groups.map(group => <GroupCard key={group.id} title={group.name}
      subtitle={`${group.free_count}人が暇 · メンバー${group.member_count}人`}
      onPress={() => router.push({ pathname: '/groups/[id]', params: { id: group.id, name: group.name } })} />)}
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 14 }, actions: { flexDirection: 'row', gap: 10 }, action: { flex: 1, minHeight: 52 },
  section: { color: DesignTokens.colors.muted, fontSize: 12, fontWeight: '700', marginTop: 8 },
  state: { marginVertical: 14 }, empty: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20, paddingVertical: 12 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, padding: 12, borderRadius: 12 },
});
