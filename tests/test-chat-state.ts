import assert from 'node:assert/strict';
import { it } from 'node:test';
import { formatMessageTime, mergeMessageStates, type ChatMessage } from '../lib/chat-state';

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
