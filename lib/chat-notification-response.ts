export type ChatNotificationSession = { userId: string; sessionId: string; revision: number; signedInAt: number };
type Dependencies = {
  defaultAction: string;
  currentSession(): Promise<ChatNotificationSession | null>;
  isReady(): boolean;
  canUseNotification(createdAt: number): Promise<boolean>;
  getGroup(roomId: string): Promise<{ id: string }>;
  navigate(roomId: string): void;
  handledNotifications?: Set<string>;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
type Outcome = 'handled' | 'ignored' | 'deferred';

// Read only the SDK-provided session's password authentication time. User
// last_sign_in_at is account-wide and JWT iat advances on refresh. This is a
// navigation freshness check, not JWT verification or server authorization.
export function notificationAuthenticationTime(token: string): number {
  try {
    const payload = token.split('.')[1];
    if (!payload || !/^[A-Za-z0-9_-]+$/.test(payload) || payload.length % 4 === 1) return NaN;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let encoded = '', bits = 0, buffer = 0;
    for (const character of payload) {
      buffer = (buffer << 6) | alphabet.indexOf(character);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        encoded += '%' + ((buffer >> bits) & 255).toString(16).padStart(2, '0');
      }
    }
    const claims: unknown = JSON.parse(decodeURIComponent(encoded));
    if (!object(claims) || !Array.isArray(claims.amr)) return NaN;
    const password = claims.amr.find(entry => object(entry) && entry.method === 'password');
    if (!object(password) || typeof password.timestamp !== 'number' || !Number.isSafeInteger(password.timestamp) || password.timestamp <= 0 ||
        !Number.isSafeInteger(password.timestamp * 1000)) return NaN;
    return password.timestamp * 1000;
  } catch { return NaN; }
}

export function createChatNotificationResponseHandler(deps: Dependencies) {
  const handled = deps.handledNotifications ?? new Set<string>();
  const pending = new Map<string, Promise<Outcome>>();
  return async (response: unknown): Promise<Outcome> => {
    if (!object(response) || response.actionIdentifier !== deps.defaultAction || !object(response.notification) ||
        !object(response.notification.request) || !object(response.notification.request.content)) return 'ignored';
    const data = response.notification.request.content.data;
    if (!object(data) || data.version !== 1 || data.type !== 'chat_message' ||
        !['roomId', 'messageId', 'notificationId', 'recipientUserId'].every(key => typeof data[key] === 'string' && uuid.test(data[key])) ||
        typeof data.messageCreatedAt !== 'number' || !Number.isSafeInteger(data.messageCreatedAt) || data.messageCreatedAt <= 0) return 'ignored';
    const { roomId, notificationId, recipientUserId, messageCreatedAt } = data as {
      roomId: string; notificationId: string; recipientUserId: string; messageCreatedAt: number;
    };
    if (!deps.isReady()) return 'deferred';
    try {
      const session = await deps.currentSession();
      if (!session) return 'deferred';
      if (session.userId !== recipientUserId || !Number.isFinite(session.signedInAt) ||
          session.signedInAt <= 0 || messageCreatedAt <= session.signedInAt) return 'ignored';
      const key = `${session.userId}:${session.sessionId}:${notificationId}`;
      if (handled.has(key)) return 'handled';
      const existing = pending.get(key);
      if (existing) return existing;
      const stillCurrent = async () => {
        const current = await deps.currentSession();
        return deps.isReady() && current?.userId === session.userId && current.sessionId === session.sessionId
          && current.revision === session.revision && current.signedInAt === session.signedInAt;
      };
      const operation = (async (): Promise<Outcome> => {
        // Reuse the managed registration and persisted logout boundary, with the
        // DB event time instead of the device's (possibly delayed) receipt time.
        if (!await deps.canUseNotification(messageCreatedAt) || !await stillCurrent()) return 'deferred';
        const group = await deps.getGroup(roomId);
        if (group.id.toLowerCase() !== roomId.toLowerCase() ||
            !await deps.canUseNotification(messageCreatedAt) || !await stillCurrent()) return 'deferred';
        if (!deps.isReady()) return 'deferred';
        deps.navigate(roomId.toLowerCase());
        handled.add(key);
        return 'handled';
      })().catch((): Outcome => 'deferred').finally(() => { pending.delete(key); });
      pending.set(key, operation);
      return operation;
    } catch { return 'deferred'; }
  };
}
