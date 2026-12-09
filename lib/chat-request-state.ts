export type ChatHistoryRequest = { generation: number; revision: number };
export type ChatSyncRequest = { generation: number; revision: number; request: number };
type SyncPage<T> = { sequence: string; hasMore: boolean; value: T };
type HistoryResult<T> = { sequence: string; value: T };

export function createChatRequestState(createId: () => string) {
  let generation = 0;
  let historyRevision = 0;
  let syncRevision = 0;
  let nextSyncRequest = 0;
  let activeSyncRequest: number | null = null;
  let historyReady = false;
  let hasLoadedHistory = false;
  let eventSeq = '0';
  let pending: { roomId: string; userId: string; body: string; id: string } | null = null;

  function advanceEventSequence(value: string) {
    if (!/^(0|[1-9][0-9]*)$/.test(value)) return;
    if (BigInt(value) > BigInt(eventSeq)) eventSeq = value;
  }

  function isSyncEpochCurrent(request: ChatSyncRequest) {
    return generation === request.generation && syncRevision === request.revision;
  }

  function isHistoryCurrent(request: ChatHistoryRequest) {
    return generation === request.generation && historyRevision === request.revision;
  }

  function isSyncCurrent(request: ChatSyncRequest) {
    return isSyncEpochCurrent(request) && activeSyncRequest === request.request;
  }

  return {
    beginGeneration() {
      generation += 1;
      historyRevision += 1;
      syncRevision += 1;
      activeSyncRequest = null;
      historyReady = false;
      hasLoadedHistory = false;
      eventSeq = '0';
      return generation;
    },
    currentGeneration() { return generation; },
    isCurrent(value: number) { return generation === value; },
    messageId(roomId: string, userId: string, body: string) {
      if (!pending || pending.roomId !== roomId || pending.userId !== userId || pending.body !== body) {
        pending = { roomId, userId, body, id: createId() };
      }
      return pending.id;
    },
    beginMessageComposition() { pending = null; },
    clearMessageId(roomId: string, userId: string, body: string, messageId: string) {
      if (pending?.roomId === roomId && pending.userId === userId && pending.body === body && pending.id === messageId) {
        pending = null;
      }
    },
    beginHistoryRequest(): ChatHistoryRequest {
      historyRevision += 1;
      syncRevision += 1;
      activeSyncRequest = null;
      historyReady = false;
      return { generation, revision: historyRevision };
    },
    invalidateHistoryRequests() {
      historyRevision += 1;
      historyReady = hasLoadedHistory;
    },
    isHistoryCurrent,
    completeHistory(request: ChatHistoryRequest, sequence: string) {
      if (!isHistoryCurrent(request)) return false;
      advanceEventSequence(sequence);
      historyReady = true;
      hasLoadedHistory = true;
      return true;
    },
    async runHistoryRequest<T>(
      request: ChatHistoryRequest,
      fetchHistory: () => Promise<HistoryResult<T>>,
      apply: (value: T, isCurrent: () => boolean) => void,
    ) {
      if (!isHistoryCurrent(request)) return false;
      try {
        const result = await fetchHistory();
        if (!isHistoryCurrent(request) || !this.completeHistory(request, result.sequence)) return false;
        apply(result.value, () => isHistoryCurrent(request));
        return true;
      } catch (error) {
        if (!isHistoryCurrent(request)) return false;
        historyReady = hasLoadedHistory;
        throw error;
      }
    },
    beginSyncRequest(expectedGeneration: number): ChatSyncRequest | null {
      if (generation !== expectedGeneration || !historyReady || activeSyncRequest !== null) return null;
      nextSyncRequest += 1;
      activeSyncRequest = nextSyncRequest;
      return { generation, revision: syncRevision, request: nextSyncRequest };
    },
    isSyncCurrent,
    isSyncEpochCurrent,
    applySyncPage(request: ChatSyncRequest, sequence: string, apply: (isCurrent: () => boolean) => boolean) {
      if (!isSyncCurrent(request)) return false;
      if (!apply(() => isSyncEpochCurrent(request))) return false;
      advanceEventSequence(sequence);
      return true;
    },
    async runSyncRequest<T>(
      expectedGeneration: number,
      fetchPage: (afterEventSeq: string) => Promise<SyncPage<T>>,
      apply: (value: T, isCurrent: () => boolean) => boolean,
    ) {
      const request = this.beginSyncRequest(expectedGeneration);
      if (!request) return false;
      try {
        for (let page = 0; page < 5; page += 1) {
          const result = await fetchPage(eventSeq);
          if (!isSyncCurrent(request)) return false;
          if (!this.applySyncPage(request, result.sequence, isCurrent => apply(result.value, isCurrent))) return false;
          if (!result.hasMore) break;
        }
        return true;
      } catch (error) {
        if (!isSyncCurrent(request)) return false;
        throw error;
      } finally {
        if (isSyncCurrent(request)) activeSyncRequest = null;
      }
    },
    finishSyncRequest(request: ChatSyncRequest) {
      if (isSyncCurrent(request)) activeSyncRequest = null;
    },
    invalidateSyncRequests() {
      syncRevision += 1;
      activeSyncRequest = null;
    },
    eventSequence() { return eventSeq; },
  };
}
