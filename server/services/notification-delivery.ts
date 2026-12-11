import { createHash } from 'node:crypto';
import { Expo, type ExpoPushTicket } from 'expo-server-sdk';
import { PushSendError, type PushMessage, type SendPushResult } from './notifications';

export type DeliveryTarget = {
  id: string; userId: string; installationId: string | null; generation: string | null;
  revision: string | null; version: string; token: string;
};
type Page = { eligible: boolean; targets: DeliveryTarget[]; cursor: string | null };
export type AuthorizedSend = (id: string, lease: string, message: PushMessage, signal?: AbortSignal,
  onAccepted?: (count: number) => void) => Promise<SendPushResult>;
export type NotificationKind = 'free_end' | 'member_free' | 'chat_message';

// Controlled test delivery is limited to the fixed DEV Supabase project.
// Automated integration tests may use an isolated loopback Supabase stack.
export function controlledTestDeliveryPolicy(env: Record<string, string | undefined>) {
  const developmentSupabaseOrigin = 'https://wkghgmjennvlcrnuthtd.supabase.co';
  const hashes = new Set((env.PUSH_CONTROLLED_TOKEN_SHA256 ?? '').split(',').filter(Boolean));
  const sameHttpsOrigin = (actualValue: string | undefined, expectedValue: string | undefined) => {
    try {
      if (!actualValue || !expectedValue) return false;
      const actual = new URL(actualValue);
      const expected = new URL(expectedValue);
      return actual.protocol === 'https:' && expected.protocol === 'https:'
        && !actual.username && !actual.password && !expected.username && !expected.password
        && actual.origin === expected.origin;
    } catch { return false; }
  };
  const sameLoopbackTestOrigin = () => {
    try {
      if (!env.SUPABASE_URL || !env.PUSH_CONTROLLED_SUPABASE_URL) return false;
      const actual = new URL(env.SUPABASE_URL);
      const expected = new URL(env.PUSH_CONTROLLED_SUPABASE_URL);
      const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
      return actual.protocol === 'http:' && expected.protocol === 'http:'
        && !actual.username && !actual.password && !expected.username && !expected.password
        && loopback.has(actual.hostname) && actual.origin === expected.origin;
    } catch { return false; }
  };
  const controlledOriginAllowed = env.NODE_ENV === 'production' && env.IMAHIMA_TARGET_ENV === 'development'
    ? sameHttpsOrigin(env.SUPABASE_URL, env.PUSH_CONTROLLED_SUPABASE_URL)
      && sameHttpsOrigin(env.SUPABASE_URL, developmentSupabaseOrigin)
      && env.PUSH_EMERGENCY_STOP === 'false' && env.PUSH_PRODUCTION_ENABLED === 'false'
    : env.NODE_ENV === 'test' && sameLoopbackTestOrigin();
  const controlledTestEnabled = controlledOriginAllowed && env.PUSH_DELIVERY_MODE === 'controlled-test'
    && hashes.size > 0 && [...hashes].every(value => /^[a-f0-9]{64}$/.test(value));
  return (target: DeliveryTarget) => {
    if (env.NODE_ENV === 'production' && env.IMAHIMA_TARGET_ENV !== 'development') {
      return env.PUSH_DELIVERY_MODE === 'production'
        && env.PUSH_PRODUCTION_ENABLED === 'true'
        && env.PUSH_EMERGENCY_STOP === 'false'
        && sameHttpsOrigin(env.SUPABASE_URL, env.PUSH_PRODUCTION_SUPABASE_URL);
    }
    return controlledTestEnabled
      && hashes.has(createHash('sha256').update(target.token, 'utf8').digest('hex'));
  };
}

export function createAuthorizedNotificationSender(options: {
  authorize(kind: NotificationKind, id: string, lease: string, after: string | null, signal: AbortSignal): Promise<Page>;
  deleteInvalid(target: DeliveryTarget, signal: AbortSignal): Promise<void>;
  accessToken?: string;
  allowTarget?: (target: DeliveryTarget) => boolean;
}) {
  return (kind: NotificationKind): AuthorizedSend => async (id, lease, message, signal, onAccepted) => {
    const timeout = AbortSignal.timeout(30_000);
    const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const failures = { temporary: 0, permanent: 0, unknown: 0 };
    const invalid: DeliveryTarget[] = [];
    let sent = 0;
    let cursor: string | null = null;
    do {
      active.throwIfAborted();
      let page: Page;
      try { page = await options.authorize(kind, id, lease, cursor, active); }
      catch { failures.unknown++; break; }
      active.throwIfAborted();
      if (!page.eligible) break;
      if (page.cursor !== null && cursor !== null && page.cursor <= cursor) throw new Error('Invalid delivery cursor');
      cursor = page.cursor;
      const targets = page.targets.filter(target => Expo.isExpoPushToken(target.token) && options.allowTarget?.(target) === true);
      failures.permanent += page.targets.length - targets.length;
      if (!targets.length) continue;
      const currentTargets = targets.filter(target => options.allowTarget?.(target) === true);
      failures.permanent += targets.length - currentTargets.length;
      if (!currentTargets.length) continue;
      let tickets: ExpoPushTicket[];
      try {
        const payload = JSON.stringify(currentTargets.map(target => ({ ...message, to: target.token, sound: 'default' })));
        if (message.expiration !== undefined && Date.now() >= message.expiration * 1000) break;
        // Expo's SDK retries HTTP 429 internally. Each transport attempt here
        // must be authorized by the DB, so use one request per authorized page.
        const response = await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST', redirect: 'error', signal: active,
          headers: { 'content-type': 'application/json',
            ...(options.accessToken ? { authorization: 'Bearer ' + options.accessToken } : {}) },
          body: payload,
        });
        if (response.status === 429) { failures.temporary += currentTargets.length; continue; }
        if (!response.ok) throw new Error('Expo delivery request failed');
        const body = await response.json();
        if (!Array.isArray(body?.data) || body.data.length !== currentTargets.length) throw new Error('Invalid Expo tickets');
        tickets = body.data;
      } catch {
        active.throwIfAborted();
        failures.unknown += currentTargets.length;
        continue;
      }
      active.throwIfAborted();
      tickets.forEach((ticket, index) => {
        if (ticket?.status === 'ok') { sent++; onAccepted?.(sent); return; }
        const code = ticket?.status === 'error' ? ticket.details?.error : undefined;
        if (code === 'MessageRateExceeded') failures.temporary++;
        else if (code === 'DeviceNotRegistered') { failures.permanent++; invalid.push(currentTargets[index]); }
        else if (code === 'MessageTooBig' || code === 'InvalidCredentials' || code === 'DeveloperError') failures.permanent++;
        else failures.unknown++;
      });
    } while (cursor !== null);
    // Keep best-effort cleanup out of the remaining pages' send budget.
    for (const target of invalid) {
      if (active.aborted) break;
      try { await options.deleteInvalid(target, active); }
      catch { console.warn('[push] Registration cleanup unavailable'); }
    }
    if (!sent && !Object.values(failures).some(Boolean)) failures.permanent++;
    return { sent, failures, error: sent ? null : new PushSendError(failures) };
  };
}
