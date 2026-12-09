import assert from 'node:assert/strict';
import { it } from 'node:test';
import { formatMessageTime, mergeMessageStates, type ChatMessage } from '../lib/chat-state';
import { createChatRequestState } from '../lib/chat-request-state';

const message = (id: string, roomSeq: string, body: string | null): ChatMessage => ({
  id, room_id: 'room', room_seq: roomSeq, last_event_seq: roomSeq,
  sender: { id: 'sender', username: 'Sender' }, body, created_at: '2026-12-08T03:04:00.000Z', deleted_at: null,
});

it('merges event state updates by message id and sorts using sequence values', () => {
  const result = mergeMessageStates(
    [message('new', '9007199254740993', 'new'), message('old', '2', 'old')],
    [{ ...message('new', '9007199254740993', null), last_event_seq: '9007199254740994', deleted_at: '2026-12-08T03:05:00.000Z' }, message('later', '9007199254740994', 'later')],
  );
  assert.deepEqual(result.map(item => [item.id, item.body]), [['old', 'old'], ['new', null], ['later', 'later']]);
});

it('does not let an older message state replace a newer deletion, but applies newer events', () => {
  const visible = { ...message('m1', '1', 'hello'), last_event_seq: '71' };
  const deleted = { ...message('m1', '1', null), last_event_seq: '72', deleted_at: '2026-12-08T03:05:00.000Z' };
  const stale = { ...message('m1', '1', 'hello'), last_event_seq: '71' };
  assert.equal(mergeMessageStates([deleted], [stale])[0].body, null);
  assert.equal(mergeMessageStates([visible], [deleted])[0].deleted_at, deleted.deleted_at);
});

it('formats message time using the local clock', () => {
  assert.equal(formatMessageTime('2026-12-08T03:04:00', 'en-GB'), '03:04');
});

it('keeps a retry id for the same room, user and body, but creates a new id after success or changed input', () => {
  let serial = 0;
  const state = createChatRequestState(() => `id-${++serial}`);
  const first = state.messageId('room-a', 'user-a', 'hello');
  assert.equal(state.messageId('room-a', 'user-a', 'hello'), first);
  const differentId = state.messageId('room-a', 'user-a', 'different');
  assert.notEqual(differentId, first);
  state.clearMessageId('room-a', 'user-a', 'different', differentId);
  assert.notEqual(state.messageId('room-a', 'user-a', 'different'), 'id-2');
  assert.notEqual(state.messageId('room-b', 'user-a', 'hello'), first);
  assert.notEqual(state.messageId('room-a', 'user-b', 'hello'), first);
});

it('does not let an older send completion clear the ID for a later submission of the same text', () => {
  let serial = 0;
  const state = createChatRequestState(() => `id-${++serial}`);
  const oldId = state.messageId('room-a', 'user-a', 'hello');
  state.messageId('room-a', 'user-a', 'different text');
  const newId = state.messageId('room-a', 'user-a', 'hello');

  state.clearMessageId('room-a', 'user-a', 'hello', oldId);

  assert.notEqual(newId, oldId);
  assert.equal(state.messageId('room-a', 'user-a', 'hello'), newId);
});

it('uses a new client message id when the user starts a fresh composition with a previously failed body', () => {
  let serial = 0;
  const state = createChatRequestState(() => `id-${++serial}`);
  const failedId = state.messageId('room-a', 'user-a', 'same body');
  state.beginMessageComposition();
  const newCompositionId = state.messageId('room-a', 'user-a', 'same body');
  assert.notEqual(newCompositionId, failedId);
  state.clearMessageId('room-a', 'user-a', 'same body', failedId);
  assert.equal(state.messageId('room-a', 'user-a', 'same body'), newCompositionId);
});

it('keeps event synchronization available after a retry of previously loaded history fails', async () => {
  const state = createChatRequestState(() => 'unused');
  const first = state.beginHistoryRequest();
  assert.equal(state.completeHistory(first, '10'), true);
  const retry = state.beginHistoryRequest();
  await assert.rejects(state.runHistoryRequest(retry, async () => { throw new Error('offline'); }, () => {}), /offline/);
  const sync = state.beginSyncRequest(state.currentGeneration());
  assert.ok(sync, 'a failed refresh must not permanently disable event synchronization');
});

it('invalidates results from an earlier chat focus generation', () => {
  const state = createChatRequestState(() => 'unused');
  const oldRequest = state.beginGeneration();
  const currentRequest = state.beginGeneration();
  assert.equal(state.isCurrent(oldRequest), false);
  assert.equal(state.isCurrent(currentRequest), true);
});

it('drops an in-flight event response after a history reload without restoring deleted messages or rewinding the cursor', async () => {
  const state = createChatRequestState(() => 'unused');
  const generation = state.beginGeneration();
  const initialHistory = state.beginHistoryRequest();
  assert.equal(state.completeHistory(initialHistory, '40'), true);

  let resolveEvents!: (value: { cursor: string; messages: ChatMessage[] }) => void;
  const pendingEvents = new Promise<{ cursor: string; messages: ChatMessage[] }>(resolve => { resolveEvents = resolve; });
  let messages = [message('m1', '1', null)];
  const syncTask = state.runSyncRequest(generation, async () => {
    const result = await pendingEvents;
    return { sequence: result.cursor, hasMore: false, value: result.messages };
  }, (updates, isCurrent) => {
    if (!isCurrent()) return false;
    messages = mergeMessageStates(messages, updates);
    return true;
  });

  const reload = state.beginHistoryRequest();
  const reloadApplied = await state.runHistoryRequest(reload, async () => ({
    sequence: '50', value: [message('m1', '1', null)],
  }), (history, isCurrent) => { if (isCurrent()) messages = history; });
  assert.equal(reloadApplied, true);
  resolveEvents({ cursor: '45', messages: [message('m1', '1', 'stale body')] });
  assert.equal(await syncTask, false);

  assert.equal(state.eventSequence(), '50');
  assert.equal(messages[0].body, null);
});

it('allows only the newest overlapping history response to replace the chat state', async () => {
  const state = createChatRequestState(() => 'unused');
  state.beginGeneration();
  const older = state.beginHistoryRequest();
  let resolveOld!: (value: { sequence: string; value: string }) => void;
  const oldResponse = new Promise<{ sequence: string; value: string }>(resolve => { resolveOld = resolve; });
  let value = '';
  const oldRequest = state.runHistoryRequest(older, () => oldResponse, (loaded, isCurrent) => {
    if (isCurrent()) value = loaded;
  });
  const newer = state.beginHistoryRequest();
  assert.equal(await state.runHistoryRequest(newer, async () => ({ sequence: '12', value: 'newer' }), (loaded, isCurrent) => {
    if (isCurrent()) value = loaded;
  }), true);
  resolveOld({ sequence: '8', value: 'older' });
  assert.equal(await oldRequest, false);
  assert.equal(value, 'newer');
  assert.equal(state.eventSequence(), '12');
});

it('invalidates event responses already in flight when a delete succeeds', async () => {
  const state = createChatRequestState(() => 'unused');
  const generation = state.beginGeneration();
  const history = state.beginHistoryRequest();
  state.completeHistory(history, '20');
  let resolveEvents!: (value: { sequence: string; hasMore: boolean; value: ChatMessage[] }) => void;
  const oldEvents = new Promise<{ sequence: string; hasMore: boolean; value: ChatMessage[] }>(resolve => { resolveEvents = resolve; });
  let messages = [message('m1', '1', 'hello')];
  const oldSync = state.runSyncRequest(generation, () => oldEvents, (updates, isCurrent) => {
    if (!isCurrent()) return false;
    messages = mergeMessageStates(messages, updates);
    return true;
  });

  state.invalidateSyncRequests();
  messages = mergeMessageStates(messages, [{ ...message('m1', '1', null), last_event_seq: '22', deleted_at: '2026-12-08T03:05:00.000Z' }]);
  resolveEvents({ sequence: '21', hasMore: false, value: [message('m1', '1', 'stale body')] });

  assert.equal(await oldSync, false);
  assert.equal(state.eventSequence(), '20');
  assert.equal(messages[0].body, null);
});

it('does not advance the event cursor when the synchronous state commit rejects a page', async () => {
  const state = createChatRequestState(() => 'unused');
  const generation = state.beginGeneration();
  const history = state.beginHistoryRequest();
  state.completeHistory(history, '20');

  const applied = await state.runSyncRequest(generation, async () => ({ sequence: '21', hasMore: false, value: ['event'] }), () => false);

  assert.equal(applied, false);
  assert.equal(state.eventSequence(), '20');
});

it('commits accepted events synchronously before advancing the cursor and preserves deletion over queued React snapshots', async () => {
  const state = createChatRequestState(() => 'unused');
  const generation = state.beginGeneration();
  const history = state.beginHistoryRequest();
  state.completeHistory(history, '20');
  let messagesRef = [message('m1', '1', 'hello')];
  const queuedSnapshots: ChatMessage[][] = [];

  await state.runSyncRequest(generation, async () => ({ sequence: '21', hasMore: false, value: [message('m2', '2', 'new')] }), (updates, isCurrent) => {
    if (!isCurrent()) return false;
    messagesRef = mergeMessageStates(messagesRef, updates);
    queuedSnapshots.push(messagesRef);
    return true;
  });
  assert.equal(state.eventSequence(), '21');

  state.invalidateSyncRequests();
  messagesRef = mergeMessageStates(messagesRef, [{ ...message('m1', '1', null), last_event_seq: '22', deleted_at: '2026-12-08T03:05:00.000Z' }]);
  queuedSnapshots.push(messagesRef);
  let rendered: ChatMessage[] = [];
  for (const snapshot of queuedSnapshots) rendered = snapshot;

  assert.equal(rendered.find(item => item.id === 'm2')?.body, 'new');
  assert.equal(rendered.find(item => item.id === 'm1')?.body, null);
  assert.equal(state.eventSequence(), '21');
});

it('drops an older history response after delete and keeps event polling enabled', async () => {
  const state = createChatRequestState(() => 'unused');
  const generation = state.beginGeneration();
  const initialHistory = state.beginHistoryRequest();
  assert.equal(state.completeHistory(initialHistory, '20'), true);
  const reload = state.beginHistoryRequest();
  let resolveHistory!: (value: { sequence: string; value: ChatMessage[] }) => void;
  const staleHistory = new Promise<{ sequence: string; value: ChatMessage[] }>(resolve => { resolveHistory = resolve; });
  let messages = [message('m1', '1', 'hello')];
  const reloadTask = state.runHistoryRequest(reload, () => staleHistory, (history, isCurrent) => {
    if (isCurrent()) messages = history;
  });

  state.invalidateHistoryRequests();
  state.invalidateSyncRequests();
  messages = mergeMessageStates(messages, [{ ...message('m1', '1', null), last_event_seq: '22', deleted_at: '2026-12-08T03:05:00.000Z' }]);
  resolveHistory({ sequence: '21', value: [message('m1', '1', 'stale body')] });

  assert.equal(await reloadTask, false);
  assert.equal(messages[0].body, null);
  assert.equal(state.eventSequence(), '20');
  const nextSync = state.beginSyncRequest(generation);
  assert.ok(nextSync);
  if (nextSync) state.finishSyncRequest(nextSync);
});
