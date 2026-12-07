export type ChatMessage = {
  id: string;
  room_id: string;
  room_seq: string;
  last_event_seq: string;
  sender: { id: string; username: string } | null;
  body: string | null;
  created_at: string;
  deleted_at: string | null;
};

export function mergeMessageStates(current: ChatMessage[], updates: ChatMessage[]) {
  const byId = new Map(current.map(message => [message.id, message]));
  for (const message of updates) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => {
    const left = BigInt(a.room_seq);
    const right = BigInt(b.room_seq);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

export function formatMessageTime(value: string, locale?: string) {
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value));
}
