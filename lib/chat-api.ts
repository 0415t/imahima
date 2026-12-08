import { apiBaseUrl } from '@/lib/api-url';
import { logoutFlow } from '@/lib/logout';
import { supabase } from '@/lib/supabase';
import type { ChatMessage } from '@/lib/chat-state';

async function chatRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  if (!supabase) throw new Error('Supabaseの接続設定がありません。');
  const revision = logoutFlow.revision();
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session || !await logoutFlow.canUseSession() || revision !== logoutFlow.revision()) {
    throw new Error('ログイン状態を確認できませんでした。');
  }
  const base = apiBaseUrl();
  if (!base) throw new Error('APIに接続できません。');
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${data.session.access_token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(response.status === 429 ? '送信回数が多すぎます。少し待ってください。' : 'チャットを更新できませんでした。');
  if (revision !== logoutFlow.revision() || !await logoutFlow.canUseSession()) throw new Error('ログイン状態を確認できませんでした。');
  return response.status === 204 ? undefined as T : await response.json() as T;
}

const roomPath = (roomId: string) => `/groups/${encodeURIComponent(roomId)}`;

export function createClientMessageId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

export function getChatHistory(roomId: string) {
  return chatRequest<{ messages: ChatMessage[]; sync_event_seq: string; next_cursor: unknown; has_more: boolean }>(`${roomPath(roomId)}/messages?limit=50`);
}

export function getChatUpdates(roomId: string, afterEventSeq: string) {
  return chatRequest<{ messages: ChatMessage[]; events: { event_seq: string; type: string; message_id: string }[]; next_after_event_seq: string; has_more: boolean }>(
    `${roomPath(roomId)}/message-events?limit=100&after_event_seq=${encodeURIComponent(afterEventSeq)}`,
  );
}

export function sendChatMessage(roomId: string, text: string, clientMessageId: string) {
  return chatRequest<{ message: ChatMessage }>(`${roomPath(roomId)}/messages`, 'POST', { body: text, client_message_id: clientMessageId });
}

export function deleteChatMessage(roomId: string, messageId: string) {
  return chatRequest<{ message: ChatMessage }>(`${roomPath(roomId)}/messages/${encodeURIComponent(messageId)}`, 'DELETE');
}
