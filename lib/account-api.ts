import { apiBaseUrl } from '@/lib/api-url';
import { logoutFlow } from '@/lib/logout';
import { supabase } from '@/lib/supabase';

export type NotificationSettings = { member_free: boolean; chat_message: boolean; free_end: boolean };
export type AccountProfile = { id: string; username: string | null; is_free: boolean | null; free_until: string | null };

async function getCurrentSession() {
  if (!supabase) throw new Error('Supabaseの接続設定がありません。');
  const revision = logoutFlow.revision();
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session || !await logoutFlow.canUseSession() || revision !== logoutFlow.revision()) throw new Error('ログイン状態を確認できませんでした。');
  return { session: data.session, revision };
}

function assertCurrent(revision: number) {
  if (revision !== logoutFlow.revision()) throw new Error('ログイン状態を確認できませんでした。');
}

export async function getAccountProfile() {
  const { session, revision } = await getCurrentSession();
  const result = await supabase!.from('profiles').select('id, username, is_free, free_until').eq('id', session.user.id).maybeSingle();
  assertCurrent(revision);
  if (result.error || !result.data) throw new Error('プロフィールを取得できませんでした。');
  return { profile: result.data as AccountProfile, email: session.user.email ?? '' };
}

export async function updateDisplayName(username: string) {
  const { session, revision } = await getCurrentSession();
  const result = await supabase!.from('profiles').update({ username }).eq('id', session.user.id).select('username').maybeSingle();
  assertCurrent(revision);
  if (result.error || !result.data) throw new Error('表示名を更新できませんでした。');
  return result.data.username as string;
}

async function notificationRequest(method: 'GET' | 'PATCH', patch?: Partial<NotificationSettings>) {
  const { session, revision } = await getCurrentSession();
  const base = apiBaseUrl();
  if (!base) throw new Error('APIに接続できません。');
  const response = await fetch(`${base}/profiles/me/notification-settings`, {
    method,
    headers: { Authorization: `Bearer ${session.access_token}`, ...(patch ? { 'Content-Type': 'application/json' } : {}) },
    ...(patch ? { body: JSON.stringify(patch) } : {}),
  });
  assertCurrent(revision);
  if (!response.ok) throw new Error('通知設定を取得・更新できませんでした。');
  const result = await response.json() as NotificationSettings;
  if (Object.values(result).length !== 3 || Object.values(result).some(value => typeof value !== 'boolean')) throw new Error('通知設定を読み取れませんでした。');
  return result;
}

export function getNotificationSettings() { return notificationRequest('GET'); }
export function updateNotificationSetting(key: keyof NotificationSettings, value: boolean) { return notificationRequest('PATCH', { [key]: value }); }
