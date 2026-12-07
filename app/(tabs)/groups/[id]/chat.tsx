import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { createClientMessageId, deleteChatMessage, getChatHistory, getChatUpdates, sendChatMessage } from '@/lib/chat-api';
import { formatMessageTime, mergeMessageStates, type ChatMessage } from '@/lib/chat-state';
import { getGroup, getGroupMembers } from '@/lib/groups-api';
import { logoutFlow } from '@/lib/logout';
import { supabase } from '@/lib/supabase';

export default function GroupChatScreen() {
  const router = useRouter();
  const { id: routeId } = useLocalSearchParams<{ id?: string | string[] }>();
  const roomId = Array.isArray(routeId) ? routeId[0] : routeId;
  const { width } = useWindowDimensions();
  const desktop = width >= 720;
  const [title, setTitle] = useState('グループチャット');
  const [memberCount, setMemberCount] = useState(0);
  const [userId, setUserId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [selectedMessage, setSelectedMessage] = useState<ChatMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const eventSequence = useRef('0');
  const polling = useRef(false);
  const initialized = useRef(false);
  const mounted = useRef(false);
  const scroll = useRef<ScrollView>(null);

  const syncEvents = useCallback(async (active: () => boolean) => {
    if (!roomId || !initialized.current || polling.current) return;
    polling.current = true;
    try {
      for (let page = 0; page < 5; page += 1) {
        const result = await getChatUpdates(roomId, eventSequence.current);
        if (!active()) return;
        eventSequence.current = result.next_after_event_seq ?? eventSequence.current;
        if (result.messages.length) setMessages(current => mergeMessageStates(current, result.messages));
        if (!result.has_more) break;
      }
      if (active()) setError(null);
    } catch (reason) {
      if (active()) setError(reason instanceof Error ? reason.message : 'チャットを更新できませんでした。');
    } finally { polling.current = false; }
  }, [roomId]);

  const load = useCallback(async (active: () => boolean) => {
    if (!roomId) { setError('グループが見つかりません。'); setLoading(false); return; }
    try {
      if (!supabase) throw new Error('Supabaseの接続設定がありません。');
      const { data, error: authError } = await supabase.auth.getSession();
      if (authError || !data.session || !await logoutFlow.canUseSession()) throw new Error('ログイン状態を確認できませんでした。');
      if (active()) setUserId(data.session.user.id);
      const [history, members, group] = await Promise.all([getChatHistory(roomId), getGroupMembers(roomId), getGroup(roomId)]);
      if (!active()) return;
      setMessages(mergeMessageStates([], history.messages));
      eventSequence.current = history.sync_event_seq;
      setMemberCount(members.members.length);
      initialized.current = true;
      if (active()) setTitle(group.name);
      setError(null);
    } catch (reason) {
      if (active()) setError(reason instanceof Error ? reason.message : 'チャットを読み込めませんでした。');
    } finally { if (active()) setLoading(false); }
  }, [roomId]);

  useFocusEffect(useCallback(() => {
    mounted.current = true;
    initialized.current = false;
    setLoading(true);
    void load(() => mounted.current);
    const timer = setInterval(() => { void syncEvents(() => mounted.current); }, 3_000);
    return () => { mounted.current = false; initialized.current = false; clearInterval(timer); polling.current = false; };
  }, [load, syncEvents]));

  async function submit() {
    const body = draft.trim();
    if (!roomId || !body || sending || Array.from(body).length > 500) return;
    setSending(true); setError(null);
    try {
      await sendChatMessage(roomId, body, createClientMessageId());
      setDraft(current => current === draft ? '' : current);
      await syncEvents(() => mounted.current);
      setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 0);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'メッセージを送信できませんでした。'); }
    finally { setSending(false); }
  }

  async function confirmDelete() {
    if (!roomId || !selectedMessage || deleting) return;
    setDeleting(true); setError(null);
    try {
      const result = await deleteChatMessage(roomId, selectedMessage.id);
      if (result.message && mounted.current) setMessages(current => mergeMessageStates(current, [result.message]));
      if (mounted.current) setSelectedMessage(null);
      await syncEvents(() => mounted.current);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'メッセージを削除できませんでした。'); }
    finally { setDeleting(false); }
  }

  return <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
    <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.content, desktop && styles.desktopContent]}>
        <View style={[styles.header, desktop && styles.desktopHeader]}>
          <Pressable accessibilityRole="button" accessibilityLabel="グループに戻る" onPress={() => router.back()}><Text style={styles.back}>‹</Text></Pressable>
          <Text numberOfLines={1} style={styles.headerTitle}>{title}</Text>
          <Text style={styles.count}>{memberCount}人</Text>
        </View>
        <ScrollView ref={scroll} style={styles.messages} contentContainerStyle={[styles.messageList, desktop && styles.desktopMessageList]} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
          <Text style={styles.day}>今日</Text>
          {loading ? <ActivityIndicator color={DesignTokens.colors.primary} style={styles.loading} /> : null}
          {!loading && !error && messages.length === 0 ? <Text style={styles.empty}>まだメッセージはありません。</Text> : null}
          {messages.map(message => {
            const own = message.sender?.id === userId;
            return <View key={message.id} style={[styles.message, own ? styles.ownMessage : styles.otherMessage]}>
              {!own && message.sender ? <Text style={styles.sender}>{message.sender.username}</Text> : null}
              <View style={[styles.messageRow, own && styles.ownRow]}>
                {own && message.body !== null ? <Pressable accessibilityRole="button" accessibilityLabel="メッセージを削除" style={styles.deleteMessage} onPress={() => setSelectedMessage(message)}><Text style={styles.deleteText}>削除</Text></Pressable> : null}
                <View style={[styles.bubble, own ? styles.ownBubble : styles.otherBubble]}>
                  <Text style={[styles.messageText, own && styles.ownText]}>{message.body ?? 'このメッセージは削除されました'}</Text>
                </View>
              </View>
              <Text style={styles.time}>{formatMessageTime(message.created_at)}</Text>
            </View>;
          })}
          {error ? <Pressable accessibilityRole="button" onPress={() => { setLoading(true); void load(() => true); }}><Text accessibilityRole="alert" style={styles.error}>{error}　再読み込み</Text></Pressable> : null}
        </ScrollView>
        <View style={[styles.composer, desktop && styles.desktopComposer]}>
          <TextInput
            accessibilityLabel="メッセージ"
            value={draft}
            onChangeText={setDraft}
            placeholder="メッセージを入力"
            placeholderTextColor={DesignTokens.colors.muted}
            multiline
            maxLength={500}
            style={styles.input}
            onSubmitEditing={() => { if (Platform.OS === 'web') void submit(); }}
          />
          <Button title="送信" loading={sending} disabled={sending || !draft.trim()} onPress={() => void submit()} style={styles.sendButton} />
        </View>
      </View>
    </KeyboardAvoidingView>

    <Modal transparent visible={selectedMessage !== null} animationType="fade" onRequestClose={() => { if (!deleting) setSelectedMessage(null); }}>
      <View style={styles.modalOverlay}>
        <View style={styles.dialog}>
          <Text style={styles.dialogTitle}>メッセージを削除しますか？</Text>
          <Text style={styles.dialogDescription}>削除したメッセージは元に戻せません。</Text>
          <Button title="削除する" variant="danger" loading={deleting} disabled={deleting} onPress={() => void confirmDelete()} />
          <Button title="キャンセル" variant="outline" disabled={deleting} onPress={() => setSelectedMessage(null)} />
        </View>
      </View>
    </Modal>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f7f9f6' }, keyboard: { flex: 1 }, content: { width: '100%', maxWidth: 430, flex: 1, alignSelf: 'center' },
  desktopContent: { maxWidth: 1100 }, header: { height: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 24 }, desktopHeader: { paddingHorizontal: 32 },
  back: { color: DesignTokens.colors.text, fontSize: 30, width: 32 }, headerTitle: { flex: 1, color: DesignTokens.colors.text, fontSize: 18, fontWeight: '700' }, count: { color: DesignTokens.colors.muted, fontSize: 11 },
  messages: { flex: 1 }, messageList: { flexGrow: 1, gap: 20, paddingHorizontal: 24, paddingTop: 12, paddingBottom: 20 }, desktopMessageList: { paddingHorizontal: 32 }, day: { color: DesignTokens.colors.muted, fontSize: 11, textAlign: 'center' }, loading: { margin: 20 }, empty: { color: DesignTokens.colors.muted, textAlign: 'center', padding: 24 },
  message: { maxWidth: '100%', gap: 5 }, ownMessage: { alignSelf: 'flex-end', alignItems: 'flex-end' }, otherMessage: { alignSelf: 'flex-start', alignItems: 'flex-start' }, sender: { color: DesignTokens.colors.muted, fontSize: 11 }, messageRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, ownRow: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '82%', padding: 14, borderRadius: 18 }, otherBubble: { backgroundColor: DesignTokens.colors.surface }, ownBubble: { backgroundColor: DesignTokens.colors.primary }, messageText: { color: DesignTokens.colors.text, fontSize: 14, lineHeight: 21 }, ownText: { color: '#fff' }, deleteMessage: { width: 72, height: 44, borderRadius: 16, borderWidth: 1, borderColor: DesignTokens.colors.border, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' }, deleteText: { color: DesignTokens.colors.text, fontSize: 13 }, time: { color: DesignTokens.colors.muted, fontSize: 10 },
  composer: { minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 10, backgroundColor: '#fff', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: DesignTokens.colors.border }, desktopComposer: { paddingHorizontal: 32 }, input: { flex: 1, maxHeight: 100, minHeight: 48, borderRadius: 16, backgroundColor: '#f7f9f6', paddingHorizontal: 16, paddingVertical: 12, color: DesignTokens.colors.text, fontSize: 14 }, sendButton: { width: 88, minHeight: 48 }, error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12, padding: 12 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(20,41,33,0.4)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }, dialog: { width: '100%', maxWidth: 342, backgroundColor: '#fff', padding: 24, borderRadius: 24, gap: 16 }, dialogTitle: { color: DesignTokens.colors.text, fontSize: 20, fontWeight: '700', lineHeight: 30 }, dialogDescription: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
});
