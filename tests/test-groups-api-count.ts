import assert from 'node:assert/strict';
import { it } from 'node:test';
import { loadSource } from './helpers/load-source';

function createApi(fetch: (input: string) => Promise<unknown>, auth: { revision(): number; canUseSession(): Promise<boolean> } = { revision: () => 7, canUseSession: async () => true }) {
  return loadSource<{ countGroups(): Promise<number> }>('lib/groups-api.ts', {
    '@/lib/api-url': { apiBaseUrl: () => 'http://localhost:3000/api' },
    '@/lib/logout': { logoutFlow: auth },
    '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } }, error: null }) } } },
  }, { fetch });
}

function page(offset: number, count: number, nextOffset: number | null) {
  return { ok: true, status: 200, json: async () => ({ groups: Array.from({ length: count }, (_, index) => ({ id: `${offset + index}`, name: 'group', member_count: 1, free_count: 0 })), next_offset: nextOffset }) };
}

it('counts every group page when the account summary has more than fifty memberships', async () => {
  const requestedOffsets: number[] = [];
  const api = createApi(async input => {
      const url = new URL(input);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      requestedOffsets.push(offset);
      return offset === 0 ? page(0, 100, 100) : page(100, 23, null);
  });

  assert.equal(await api.countGroups(), 123);
  assert.deepEqual(requestedOffsets, [0, 100]);
});

it('rejects a page jump instead of returning an incomplete group count', async () => {
  const api = createApi(async input => Number(new URL(input).searchParams.get('offset')) === 0
    ? page(0, 100, 250)
    : page(250, 2, null));

  await assert.rejects(api.countGroups(), /could not be verified/);
});

it('rejects an empty intermediate page instead of treating skipped rows as a complete count', async () => {
  const api = createApi(async input => {
    const offset = Number(new URL(input).searchParams.get('offset'));
    if (offset === 0) return page(0, 100, 100);
    if (offset === 100) return page(100, 0, 200);
    return page(200, 1, null);
  });

  await assert.rejects(api.countGroups(), /could not be verified/);
});

it('does not return a count when a later page request fails', async () => {
  const api = createApi(async input => {
    const offset = Number(new URL(input).searchParams.get('offset'));
    if (offset === 0) return page(0, 100, 100);
    return { ok: false, status: 503, json: async () => ({}) };
  });

  await assert.rejects(api.countGroups());
});

it('rejects when pagination reaches the API offset ceiling with more results available', async () => {
  const requestedOffsets: number[] = [];
  const api = createApi(async input => {
    const offset = Number(new URL(input).searchParams.get('offset'));
    requestedOffsets.push(offset);
    return page(offset, 100, offset === 100_000 ? 100_100 : offset + 100);
  });

  await assert.rejects(api.countGroups(), /could not be verified/);
  assert.equal(requestedOffsets.at(-1), 100_000);
});

it('does not combine pages across an authentication revision change', async () => {
  let revision = 7;
  let canUseCalls = 0;
  const api = createApi(async input => Number(new URL(input).searchParams.get('offset')) === 0
    ? page(0, 100, 100)
    : page(100, 2, null), {
    revision: () => revision,
    canUseSession: async () => { canUseCalls++; if (canUseCalls === 2) revision++; return true; },
  });

  await assert.rejects(api.countGroups(), /login|session|verified/i);
});

function createLeaveApi(status: number, payload: unknown) {
  return loadSource<{ leaveGroup(id: string): Promise<void> }>('lib/groups-api.ts', {
    '@/lib/api-url': { apiBaseUrl: () => 'http://localhost:3000/api' },
    '@/lib/logout': { logoutFlow: { revision: () => 1, canUseSession: async () => true } },
    '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test' } }, error: null }) } } },
  }, { fetch: async () => ({ ok: status >= 200 && status < 300, status, json: async () => payload }) }).leaveGroup;
}

it('treats only the leave endpoint’s exact already-absent 404 response as completed', async () => {
  await assert.doesNotReject(createLeaveApi(404, { error: 'Group not found' })('group-1'));
  await assert.rejects(createLeaveApi(404, { error: 'Profile not found' })('group-1'));
  await assert.rejects(createLeaveApi(401, { error: 'Group not found' })('group-1'));
  await assert.rejects(createLeaveApi(503, { error: 'Group not found' })('group-1'));
});
