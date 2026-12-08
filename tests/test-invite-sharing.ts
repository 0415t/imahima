import assert from 'node:assert/strict';
import { it } from 'node:test';
import { shareInviteMessage } from '../lib/invite-sharing';

it('copies an invite on Web when the native share sheet is unavailable', async () => {
  const copied: string[] = [];
  const result = await shareInviteMessage('invite ABC', 'web', async () => { throw new Error('unsupported'); }, async value => { copied.push(value); });
  assert.equal(result, 'copied');
  assert.deepEqual(copied, ['invite ABC']);
});

it('reports a failed Web share when both share and clipboard are unavailable', async () => {
  const result = await shareInviteMessage('invite ABC', 'web', async () => { throw new Error('unsupported'); }, async () => { throw new Error('unavailable'); });
  assert.equal(result, 'failed');
});
