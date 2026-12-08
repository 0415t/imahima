export function createChatRequestState(createId: () => string) {
  let generation = 0;
  let pending: { roomId: string; userId: string; body: string; id: string } | null = null;

  return {
    beginGeneration() { generation += 1; return generation; },
    currentGeneration() { return generation; },
    isCurrent(value: number) { return generation === value; },
    messageId(roomId: string, userId: string, body: string) {
      if (!pending || pending.roomId !== roomId || pending.userId !== userId || pending.body !== body) {
        pending = { roomId, userId, body, id: createId() };
      }
      return pending.id;
    },
    clearMessageId(roomId: string, userId: string, body: string) {
      if (pending?.roomId === roomId && pending.userId === userId && pending.body === body) pending = null;
    },
  };
}
