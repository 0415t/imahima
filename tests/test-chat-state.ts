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
    [message('new', '9007199254740993', null), message('later', '9007199254740994', 'later')],
  );
  assert.deepEqual(result.map(item => [item.id, item.body]), [['old', 'old'], ['new', null], ['later', 'later']]);
});

it('formats message time using the local clock', () => {
  assert.equal(formatMessageTime('2026-12-08T03:04:00', 'en-GB'), '03:04');
});

it('keeps a retry id for the same room, user and body, but creates a new id after success or changed input', () => {
  let serial = 0;
  const state = createChatRequestState(() => `id-${++serial}`);
  const first = state.messageId('room-a', 'user-a', 'hello');
  assert.equal(state.messageId('room-a', 'user-a', 'hello'), first);
  assert.notEqual(state.messageId('room-a', 'user-a', 'different'), first);
  state.clearMessageId('room-a', 'user-a', 'different');
  assert.notEqual(state.messageId('room-a', 'user-a', 'different'), 'id-2');
  assert.notEqual(state.messageId('room-b', 'user-a', 'hello'), first);
  assert.notEqual(state.messageId('room-a', 'user-b', 'hello'), first);
});

it('invalidates results from an earlier chat focus generation', () => {
  const state = createChatRequestState(() => 'unused');
  const oldRequest = state.beginGeneration();
  const currentRequest = state.beginGeneration();
  assert.equal(state.isCurrent(oldRequest), false);
  assert.equal(state.isCurrent(currentRequest), true);
});
