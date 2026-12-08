export type OperationLock = ReturnType<typeof createOperationLock>;

export function createOperationLock() {
  let locked = false;
  const listeners = new Set<() => void>();
  const waiters = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) {
      try { listener(); } catch { /* A subscriber must not strand the operation lock. */ }
    }
  };
  return {
    acquire() {
      if (locked) return false;
      locked = true;
      notify();
      return true;
    },
    release() {
      if (!locked) return;
      locked = false;
      notify();
      for (const resolve of waiters) resolve();
      waiters.clear();
    },
    isLocked() { return locked; },
    waitUntilReleased() {
      if (!locked) return Promise.resolve();
      return new Promise<void>(resolve => waiters.add(resolve));
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const sharedOperationLocks = new Map<string, OperationLock>();

export function getSharedOperationLock(key: string): OperationLock {
  let lock = sharedOperationLocks.get(key);
  if (!lock) {
    lock = createOperationLock();
    sharedOperationLocks.set(key, lock);
  }
  return lock;
}
