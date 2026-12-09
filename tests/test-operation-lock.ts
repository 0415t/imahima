import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { it } from 'node:test';
import { createOperationLock, getSharedOperationLock } from '../lib/operation-lock';

it('synchronously rejects a second operation until the first one releases the lock', () => {
  const lock = createOperationLock();
  assert.equal(lock.acquire(), true);
  assert.equal(lock.acquire(), false);
  lock.release();
  assert.equal(lock.acquire(), true);
});

it('shares a keyed lock across screen instances and notifies subscribers on acquire and release', () => {
  const firstScreen = getSharedOperationLock('test-group-rename:group-a');
  const remountedScreen = getSharedOperationLock('test-group-rename:group-a');
  const otherGroup = getSharedOperationLock('test-group-rename:group-b');
  const states: boolean[] = [];
  const unsubscribe = remountedScreen.subscribe(() => states.push(remountedScreen.isLocked()));

  assert.equal(firstScreen, remountedScreen);
  assert.notEqual(firstScreen, otherGroup);
  assert.equal(firstScreen.acquire(), true);
  assert.equal(remountedScreen.isLocked(), true);
  assert.equal(remountedScreen.acquire(), false);
  firstScreen.release();
  assert.deepEqual(states, [true, false]);

  unsubscribe();
  assert.equal(remountedScreen.acquire(), true);
  remountedScreen.release();
});

it('waits for a shared operation to release before allowing a refreshed read to proceed', async () => {
  const lock = getSharedOperationLock('test-group-rename:wait');
  assert.equal(lock.acquire(), true);
  let released = false;
  const waiting = lock.waitUntilReleased().then(() => { released = true; });
  await setImmediate();
  assert.equal(released, false);
  lock.release();
  await waiting;
  assert.equal(released, true);
  await lock.waitUntilReleased();
});
