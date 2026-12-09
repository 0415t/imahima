import assert from 'node:assert/strict';
import { it } from 'node:test';
import { loadSource } from './helpers/load-source';

it('counts every group page when the account summary has more than fifty memberships', async () => {
  const requestedOffsets: number[] = [];
  const api = loadSource<{ countGroups(): Promise<number> }>('lib/groups-api.ts', {
    '@/lib/api-url': { apiBaseUrl: () => 'http://localhost:3000/api' },
    '@/lib/logout': { logoutFlow: { revision: () => 7, canUseSession: async () => true } },
    '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } }, error: null }) } } },
  }, {
    fetch: async (input: string) => {
      const url = new URL(input);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      requestedOffsets.push(offset);
      const count = offset === 0 ? 100 : 23;
      return { ok: true, status: 200, json: async () => ({ groups: Array.from({ length: count }, (_, index) => ({ id: `${offset + index}`, name: 'group', member_count: 1, free_count: 0 })), next_offset: offset === 0 ? 100 : null }) };
    },
  });

  assert.equal(await api.countGroups(), 123);
  assert.deepEqual(requestedOffsets, [0, 100]);
});
