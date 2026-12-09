import { apiBaseUrl } from '@/lib/api-url';
import { logoutFlow } from '@/lib/logout';
import { supabase } from '@/lib/supabase';

export type GroupSummary = { id: string; name: string; member_count: number; free_count: number };
export type GroupMember = { id: string; username: string; is_free: boolean; free_until: string | null };
export type GroupDetails = { id: string; name: string; is_creator: boolean };

async function groupRequest<T>(path: string, method = 'GET', body?: unknown, acceptAlreadyAbsentMember = false): Promise<T> {
  if (!supabase) throw new Error('接続設定がありません。');
  const revision = logoutFlow.revision();
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session || !await logoutFlow.canUseSession() || revision !== logoutFlow.revision()) throw new Error('ログイン状態を確認できませんでした。');
  const base = apiBaseUrl();
  if (!base) throw new Error('APIに接続できません。');
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${data.session.access_token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    if (acceptAlreadyAbsentMember && method === 'DELETE' && response.status === 404) {
      const payload = await response.json().catch(() => null) as { error?: unknown } | null;
      if (payload?.error === 'Group not found') return undefined as T;
    }
    if (response.status === 403) throw new Error('この操作を行う権限がありません。');
    if (response.status === 404) throw new Error('グループが見つかりません。');
    if (response.status === 429) throw new Error('操作が多すぎます。少し待ってからお試しください。');
    throw new Error('グループの処理に失敗しました。');
  }
  if (revision !== logoutFlow.revision() || !await logoutFlow.canUseSession()) throw new Error('ログイン状態を確認できませんでした。');
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export async function listGroups() {
  const result = await groupRequest<{ groups: GroupSummary[]; next_offset: number | null }>('/groups?limit=50');
  return result.groups;
}

export async function countGroups() {
  const requestRevision = logoutFlow.revision();
  const pageSize = 100;
  let count = 0;
  let offset = 0;
  while (true) {
    const result = await groupRequest<{ groups: GroupSummary[]; next_offset: number | null }>(`/groups?limit=${pageSize}&offset=${offset}`);
    if (requestRevision !== logoutFlow.revision() || !Array.isArray(result.groups)) {
      throw new Error('Group count could not be verified');
    }
    count += result.groups.length;
    if (result.next_offset === null) return count;
    if (result.groups.length === 0 || result.next_offset !== offset + pageSize || result.next_offset > 100_000) {
      throw new Error('Group count could not be verified');
    }
    offset = result.next_offset;
  }
}

export function getGroup(id: string) { return groupRequest<GroupDetails>(`/groups/${encodeURIComponent(id)}`); }
export function getGroupMembers(id: string) { return groupRequest<{ members: GroupMember[]; evaluated_at: string }>(`/groups/${encodeURIComponent(id)}/members?limit=100`); }
export function getInviteCode(id: string) { return groupRequest<{ invite_code: string }>(`/groups/${encodeURIComponent(id)}/invite-code`); }
export function createGroup(name: string) { return groupRequest<{ group: { id: string; name: string }; invite_code: string }>('/groups', 'POST', { name }); }
export function joinGroup(inviteCode: string) { return groupRequest<{ group: { id: string; name: string } }>('/groups/join', 'POST', { invite_code: inviteCode }); }
export function renameGroup(id: string, name: string) { return groupRequest<{ group: { id: string; name: string } }>(`/groups/${encodeURIComponent(id)}`, 'PATCH', { name }); }
export function leaveGroup(id: string) { return groupRequest<void>(`/groups/${encodeURIComponent(id)}/members/me`, 'DELETE', undefined, true); }
