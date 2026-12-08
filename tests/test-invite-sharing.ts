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

it('does not copy or report an error when the user cancels Web sharing', async () => {
  let copies = 0;
  const cancellation = new Error('cancelled');
  cancellation.name = 'AbortError';
  const result = await shareInviteMessage('invite ABC', 'web', async () => { throw cancellation; }, async () => { copies++; });
  assert.equal(result, 'cancelled');
  assert.equal(copies, 0);
});
