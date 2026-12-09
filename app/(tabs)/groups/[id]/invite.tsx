import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Share, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { getInviteCode } from '@/lib/groups-api';
import { shareInviteMessage } from '@/lib/invite-sharing';

export default function GroupInviteScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [invite, setInvite] = useState<{ groupId: string; code: string | null; loading: boolean; error: string | null }>({ groupId: id, code: null, loading: true, error: null });
  const currentInvite = invite.groupId === id;
  const code = currentInvite ? invite.code : null;
  const loading = !currentInvite || invite.loading;
  const error = currentInvite ? invite.error : null;
  const [shareResult, setShareResult] = useState<{ groupId: string; message: string } | null>(null);
  const shareStatus = shareResult?.groupId === id ? shareResult.message : null;
  useEffect(() => {
    let active = true;
    void getInviteCode(id).then(result => { if (active) setInvite({ groupId: id, code: result.invite_code, loading: false, error: null }); })
      .catch(reason => { if (active) setInvite({ groupId: id, code: null, loading: false, error: reason instanceof Error ? reason.message : '招待コードを取得できませんでした。' }); });
    return () => { active = false; };
  }, [id]);
  async function shareCode() {
    if (!code) return;
    const message = `グループに参加してね！招待コード: ${code}`;
    const result = await shareInviteMessage(message, Platform.OS === 'web' ? 'web' : 'native',
      async value => Share.share({ message: value }),
      async value => {
        if (typeof navigator === 'undefined' || !navigator.clipboard) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(value);
      });
    setShareResult(result === 'copied' ? { groupId: id, message: '招待コードをコピーしました。' } : result === 'failed' ? { groupId: id, message: '共有できませんでした。招待コードを選択してコピーしてください。' } : null);
  }
  return <ScreenLayout title="グループ招待" contentStyle={styles.body}>
    <Text style={styles.title}>招待コードで、{ '\n' }友達を招待しよう。</Text>
    <Text style={styles.description}>このコードを友達に共有してください。</Text>
    {loading ? <ActivityIndicator color={DesignTokens.colors.primary} /> : null}
    {code ? <View style={styles.codeCard}><Text selectable style={styles.code}>{code}</Text><Text style={styles.caption}>招待コード</Text></View> : null}
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {shareStatus ? <Text accessibilityRole="alert" style={styles.error}>{shareStatus}</Text> : null}
    <Button title="コードを共有" disabled={!code} onPress={() => void shareCode()} />
    <Button title="戻る" variant="outline" onPress={() => router.back()} />
  </ScreenLayout>;
}

const styles = StyleSheet.create({
  body: { gap: 18 }, title: { color: DesignTokens.colors.text, fontSize: 25, lineHeight: 38, fontWeight: '700' },
  description: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
  codeCard: { minHeight: 120, alignItems: 'center', justifyContent: 'center', borderRadius: 20, backgroundColor: DesignTokens.colors.secondary, gap: 8 },
  code: { color: DesignTokens.colors.primary, fontSize: 32, fontWeight: '800', letterSpacing: 4 }, caption: { color: DesignTokens.colors.muted, fontSize: 12 },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, padding: 12, borderRadius: 12 },
});
