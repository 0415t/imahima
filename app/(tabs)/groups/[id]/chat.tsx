import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { createClientMessageId, deleteChatMessage, getChatHistory, getChatUpdates, sendChatMessage } from '@/lib/chat-api';
import { formatMessageTime, mergeMessageStates, type ChatMessage } from '@/lib/chat-state';
import { createChatRequestState } from '@/lib/chat-request-state';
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
  const messagesRef = useRef<ChatMessage[]>([]);
  const requestState = useRef(createChatRequestState(createClientMessageId));
  const sendingGeneration = useRef<number | null>(null);
  const draftRevision = useRef(0);
  const previousRoomId = useRef<string | undefined>(undefined);
  const draftIdentity = useRef<{ roomId: string; userId: string } | null>(null);
  const scroll = useRef<ScrollView>(null);
  const nearBottom = useRef(true);
  const initialScrollPending = useRef(true);

  const syncEvents = useCallback(async (generation: number) => {
    if (!roomId) return;
    try {
      const completed = await requestState.current.runSyncRequest(
        generation,
        async afterEventSeq => {
          const result = await getChatUpdates(roomId, afterEventSeq);
          return { sequence: result.next_after_event_seq, hasMore: result.has_more, value: result };
        },
        (result, isCurrent) => {
          if (!isCurrent()) return false;
          if (result.messages.length) {
            messagesRef.current = mergeMessageStates(messagesRef.current, result.messages);
            setMessages(messagesRef.current);
          }
          return true;
        },
      );
      if (completed) setError(null);
    } catch (reason) {
      if (requestState.current.isCurrent(generation)) setError(reason instanceof Error ? reason.message : 'チャットを更新できませんでした。');
    }
  }, [roomId]);

  const load = useCallback(async (active: () => boolean) => {
    if (!roomId) { setError('グループが見つかりません。'); setLoading(false); return; }
    const request = requestState.current.beginHistoryRequest();
    try {
      const completed = await requestState.current.runHistoryRequest(request, async () => {
        if (!supabase) throw new Error('Supabaseの接続設定がありません。');
        const { data, error: authError } = await supabase.auth.getSession();
        if (authError || !data.session || !await logoutFlow.canUseSession()) throw new Error('ログイン状態を確認できませんでした。');
        const [history, members, group] = await Promise.all([getChatHistory(roomId), getGroupMembers(roomId), getGroup(roomId)]);
        return { sequence: history.sync_event_seq, value: { history, members, group, userId: data.session.user.id } };
      }, ({ history, members, group, userId }, isCurrent) => {
        if (!active() || !isCurrent()) return;
        setUserId(userId);
        const identity = draftIdentity.current;
        if (identity && (identity.roomId !== roomId || identity.userId !== userId)) {
          draftRevision.current += 1;
          requestState.current.beginMessageComposition();
          setDraft('');
        }
        draftIdentity.current = { roomId, userId };
        initialScrollPending.current = true;
        messagesRef.current = mergeMessageStates([], history.messages);
        setMessages(messagesRef.current);
        setMemberCount(members.members.length);
        setTitle(group.name);
      });
      if (completed && active() && requestState.current.isHistoryCurrent(request)) setError(null);
    } catch (reason) {
      if (active() && requestState.current.isHistoryCurrent(request)) setError(reason instanceof Error ? reason.message : 'チャットを読み込めませんでした。');
    } finally {
      if (active() && requestState.current.isHistoryCurrent(request)) setLoading(false);
    }
  }, [roomId]);

  useFocusEffect(useCallback(() => {
    const generation = requestState.current.beginGeneration();
    const active = () => requestState.current.isCurrent(generation);
    if (previousRoomId.current !== undefined && previousRoomId.current !== roomId) {
      draftRevision.current += 1;
      requestState.current.beginMessageComposition();
      setDraft('');
      draftIdentity.current = null;
    }
    previousRoomId.current = roomId;
    sendingGeneration.current = null;
    setTitle('グループチャット');
    setMemberCount(0);
    setUserId(null);
    messagesRef.current = [];
    setMessages([]);
    setSelectedMessage(null);
    setError(null);
    setSending(false);
    setDeleting(false);
    setLoading(true);
    nearBottom.current = true;
    initialScrollPending.current = true;
    void load(active);
    const timer = setInterval(() => { void syncEvents(generation); }, 3_000);
    return () => {
      if (requestState.current.isCurrent(generation)) requestState.current.beginGeneration();
      if (sendingGeneration.current === generation) sendingGeneration.current = null;
      clearInterval(timer);
    };
  }, [load, roomId, syncEvents]));

  async function submit() {
    const body = draft.trim();
    if (!roomId || !userId || !body || sendingGeneration.current !== null || Array.from(body).length > 500) return;
    const generation = requestState.current.currentGeneration();
    const active = () => requestState.current.isCurrent(generation);
    const submittedDraftRevision = draftRevision.current;
    const clientMessageId = requestState.current.messageId(roomId, userId, body);
    sendingGeneration.current = generation;
    setSending(true); setError(null);
    try {
      await sendChatMessage(roomId, body, clientMessageId);
      requestState.current.clearMessageId(roomId, userId, body, clientMessageId);
      if (!active()) return;
      if (draftRevision.current === submittedDraftRevision) setDraft('');
      await syncEvents(generation);
      if (active()) setTimeout(() => { if (active()) scroll.current?.scrollToEnd({ animated: true }); }, 0);
    } catch (reason) { if (active()) setError(reason instanceof Error ? reason.message : 'メッセージを送信できませんでした。'); }
    finally { if (sendingGeneration.current === generation) { sendingGeneration.current = null; setSending(false); } }
  }

  async function confirmDelete() {
    if (!roomId || !selectedMessage || deleting) return;
    const generation = requestState.current.currentGeneration();
    const active = () => requestState.current.isCurrent(generation);
    const selected = selectedMessage;
    setDeleting(true); setError(null);
    try {
      const result = await deleteChatMessage(roomId, selected.id);
      if (!active()) return;
      requestState.current.invalidateHistoryRequests();
      requestState.current.invalidateSyncRequests();
      setLoading(false);
      if (result.message) {
        messagesRef.current = mergeMessageStates(messagesRef.current, [result.message]);
        setMessages(messagesRef.current);
      }
      setSelectedMessage(null);
      await syncEvents(generation);
    } catch (reason) { if (active()) setError(reason instanceof Error ? reason.message : 'メッセージを削除できませんでした。'); }
    finally { if (active()) setDeleting(false); }
  }

  return <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
    <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.content, desktop && styles.desktopContent]}>
        <View style={[styles.header, desktop && styles.desktopHeader]}>
          <Pressable accessibilityRole="button" accessibilityLabel="グループに戻る" onPress={() => router.replace(roomId
            ? { pathname: '/groups/[id]', params: { id: roomId } } as Href
            : '/groups' as Href)}><Text style={styles.back}>‹</Text></Pressable>
          <Text numberOfLines={1} style={styles.headerTitle}>{title}</Text>
          <Text style={styles.count}>{memberCount}人</Text>
        </View>
        <ScrollView ref={scroll} style={styles.messages} contentContainerStyle={[styles.messageList, desktop && styles.desktopMessageList]}
          onScroll={event => {
            const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
            nearBottom.current = contentSize.height - contentOffset.y - layoutMeasurement.height <= 80;
          }}
          scrollEventThrottle={100}
          onContentSizeChange={() => {
            if (initialScrollPending.current || nearBottom.current) {
              scroll.current?.scrollToEnd({ animated: false });
              initialScrollPending.current = false;
            }
          }}>
          {loading ? <ActivityIndicator color={DesignTokens.colors.primary} style={styles.loading} /> : null}
          {!loading && !error && messages.length === 0 ? <Text style={styles.empty}>まだメッセージはありません。</Text> : null}
          {messages.map(message => {
            const own = message.sender?.id === userId;
            const canLongPressDelete = Platform.OS !== 'web' && own && message.body !== null;
            const Bubble = canLongPressDelete ? Pressable : View;
            return <View key={message.id} style={[styles.message, own ? styles.ownMessage : styles.otherMessage]}>
              {!own && message.sender ? <Text style={styles.sender}>{message.sender.username}</Text> : null}
              <View style={[styles.messageRow, own && styles.ownRow]}>
                {Platform.OS === 'web' && own && message.body !== null ? <Pressable accessibilityRole="button" accessibilityLabel="メッセージを削除" style={styles.deleteMessage} onPress={() => setSelectedMessage(message)}><Text style={styles.deleteText}>削除</Text></Pressable> : null}
                <Bubble style={[styles.bubble, own ? styles.ownBubble : styles.otherBubble]}
                  accessibilityActions={canLongPressDelete ? [{ name: 'delete', label: '削除' }] : undefined}
                  onAccessibilityAction={canLongPressDelete ? event => {
                    if (event.nativeEvent.actionName === 'delete') setSelectedMessage(message);
                  } : undefined}
                  onLongPress={canLongPressDelete ? () => setSelectedMessage(message) : undefined}
                  accessibilityHint={canLongPressDelete ? '長押しで削除メニューを表示' : undefined}>
                  <Text style={[styles.messageText, own && styles.ownText]}>{message.body ?? 'このメッセージは削除されました'}</Text>
                </Bubble>
              </View>
              <Text style={styles.time}>{formatMessageTime(message.created_at)}</Text>
            </View>;
          })}
          {error ? <Pressable accessibilityRole="button" onPress={() => { const generation = requestState.current.currentGeneration(); setLoading(true); void load(() => requestState.current.isCurrent(generation)); }}><Text accessibilityRole="alert" style={styles.error}>{error}　再読み込み</Text></Pressable> : null}
        </ScrollView>
        <View style={[styles.composer, desktop && styles.desktopComposer]}>
          <TextInput
            accessibilityLabel="メッセージ"
            value={draft}
            onChangeText={value => { if (value !== draft) { draftRevision.current += 1; requestState.current.beginMessageComposition(); } setDraft(value); }}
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
