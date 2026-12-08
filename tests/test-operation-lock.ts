import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createOperationLock } from '../lib/operation-lock';

it('synchronously rejects a second operation until the first one releases the lock', () => {
  const lock = createOperationLock();
  assert.equal(lock.acquire(), true);
  assert.equal(lock.acquire(), false);
  lock.release();
  assert.equal(lock.acquire(), true);
});
