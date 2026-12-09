import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { getGroup, getGroupMembers, type GroupDetails, type GroupMember } from '@/lib/groups-api';
import { isEffectivelyFree } from '@/lib/home-state';
import { getSharedOperationLock } from '@/lib/operation-lock';

export default function GroupDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string; name?: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const [group, setGroup] = useState<GroupDetails | null>(null);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const retainedMembers = useRef<GroupMember[]>([]);
  const expiryTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const requestGeneration = useRef(0);
  const focused = useRef(false);

  const clearExpiryTimers = useCallback(() => {
    expiryTimers.current.forEach(clearTimeout);
    expiryTimers.current = [];
  }, []);

  const scheduleExpiryTimers = useCallback((currentMembers: GroupMember[], clock: number) => {
    clearExpiryTimers();
    for (const member of currentMembers) {
      const deadline = member.free_until ? Date.parse(member.free_until) : NaN;
      if (member.is_free && Number.isFinite(deadline) && deadline > clock) {
        expiryTimers.current.push(setTimeout(() => setNow(Date.now()), deadline - clock));
      }
    }
  }, [clearExpiryTimers]);

  const load = useCallback(async (active: () => boolean) => {
    const requestId = ++requestGeneration.current;
    const current = () => active() && requestGeneration.current === requestId;
    if (!id) { setError('グループが見つかりません。'); setLoading(false); return; }
    try {
      await getSharedOperationLock(`group-rename:${id}`).waitUntilReleased();
      if (!current()) return;
      const [details, result] = await Promise.all([getGroup(id), getGroupMembers(id)]);
      if (current()) {
        const clock = Date.now();
        retainedMembers.current = result.members;
        setGroup(details); setMembers(result.members); setNow(clock); setError(null);
        scheduleExpiryTimers(result.members, clock);
      }
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : 'グループを取得できませんでした。'); }
    finally { if (current()) setLoading(false); }
  }, [id, scheduleExpiryTimers]);

  useFocusEffect(useCallback(() => {
    let mounted = true;
    focused.current = true;
    const clock = Date.now();
    setNow(clock);
    scheduleExpiryTimers(retainedMembers.current, clock);
    setLoading(true); void load(() => mounted);
    return () => { mounted = false; focused.current = false; requestGeneration.current += 1; clearExpiryTimers(); };
  }, [clearExpiryTimers, load, scheduleExpiryTimers]));

  return <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
    <ScrollView contentContainerStyle={styles.scroll}>
      <View style={styles.content}>
        <View style={styles.header}><Pressable accessibilityRole="button" accessibilityLabel="グループ一覧に戻る" onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable><Text numberOfLines={1} style={styles.headerTitle}>{group?.name ?? params.name ?? 'グループ詳細'}</Text><Pressable accessibilityRole="button" accessibilityLabel="グループ設定" onPress={() => router.push({ pathname: '/groups/[id]/settings', params: { id } })}><Text style={styles.more}>•••</Text></Pressable></View>
        <Text style={styles.title}>メンバー</Text>
        {loading ? <ActivityIndicator color={DesignTokens.colors.primary} style={styles.state} /> : null}
        {error ? <Pressable onPress={() => { setLoading(true); void load(() => focused.current); }}><Text accessibilityRole="alert" style={styles.error}>{error}　再読み込み</Text></Pressable> : null}
        {!loading && !error && members.length === 0 ? <Text style={styles.empty}>メンバーはいません。</Text> : null}
        {members.map(member => {
          const isFree = isEffectivelyFree(member.is_free, member.free_until, now);
          return <View key={member.id} style={styles.member}><View style={styles.avatar}><Text style={styles.avatarText}>{member.username.slice(0, 1)}</Text></View><View style={styles.memberBody}><Text style={styles.name}>{member.username}</Text><Text style={styles.status}>{isFree ? 'いま暇' : 'いまは暇じゃない'}</Text></View><View style={[styles.dot, isFree ? styles.dotOn : undefined]} /></View>;
        })}
        <View style={styles.actions}>
          <Button title="グループチャット" onPress={() => router.push({ pathname: '/groups/[id]/chat', params: { id } } as unknown as Href)} />
          <Button title="招待コードを見る" variant="outline" onPress={() => router.push({ pathname: '/groups/[id]/invite', params: { id } })} />
          {group?.is_creator ? <Button title="グループ設定" variant="outline" onPress={() => router.push({ pathname: '/groups/[id]/settings', params: { id } })} /> : null}
          <Button title="グループから退出" variant="danger" onPress={() => router.push({ pathname: '/groups/[id]/leave', params: { id } })} />
        </View>
      </View>
    </ScrollView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f7f9f6' }, scroll: { flexGrow: 1 }, content: { width: '100%', maxWidth: 430, flex: 1, alignSelf: 'center', paddingHorizontal: 24, paddingBottom: 24 },
  header: { height: 64, flexDirection: 'row', alignItems: 'center', gap: 12 }, back: { color: DesignTokens.colors.text, fontSize: 30 }, headerTitle: { flex: 1, color: DesignTokens.colors.text, fontSize: 18, fontWeight: '700' }, more: { color: DesignTokens.colors.text, fontSize: 18, padding: 8 },
  title: { color: DesignTokens.colors.text, fontSize: 24, fontWeight: '700', paddingVertical: 16 }, state: { margin: 20 }, empty: { color: DesignTokens.colors.muted, paddingVertical: 20 },
  member: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: DesignTokens.colors.border }, avatar: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: DesignTokens.colors.secondary }, avatarText: { color: DesignTokens.colors.primary, fontWeight: '700', fontSize: 18 }, memberBody: { flex: 1, gap: 3 }, name: { color: DesignTokens.colors.text, fontWeight: '700' }, status: { color: DesignTokens.colors.muted, fontSize: 12 }, dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: DesignTokens.colors.border }, dotOn: { backgroundColor: DesignTokens.colors.primary },
  actions: { gap: 10, marginTop: 24 }, error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
});
