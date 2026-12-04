import { ipAuditConfig } from './ip-audit';

type Env = Record<string, string | undefined>;

export function validateServerEnv(env: Env): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const production = env.NODE_ENV === 'production';
  try { ipAuditConfig(env); } catch { errors.push('Invalid IP_AUDIT configuration'); }

  for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!env[name]?.trim()) errors.push(`${name} is required`);
  }
  if (env.SUPABASE_URL?.trim()) {
    try {
      const url = new URL(env.SUPABASE_URL);
      if (production && url.protocol !== 'https:') errors.push('SUPABASE_URL must use https in production');
    } catch { errors.push('SUPABASE_URL must be a valid URL'); }
  }
  if (env.PORT !== undefined && !/^\d+$/.test(env.PORT)) errors.push('PORT must be an integer');
  if (env.DEVICE_RECOVERY_CHALLENGE_SECRET && !/^[a-f0-9]{64}$/i.test(env.DEVICE_RECOVERY_CHALLENGE_SECRET)) {
    errors.push('DEVICE_RECOVERY_CHALLENGE_SECRET must be 64 hexadecimal characters');
  }

  if (production) {
    const workers = ['FREE_END_NOTIFICATIONS_ENABLED', 'MEMBER_FREE_NOTIFICATIONS_ENABLED', 'CHAT_MESSAGE_NOTIFICATIONS_ENABLED']
      .filter((name) => env[name] === 'true');
    if (workers.length) {
      warnings.push(`Notification workers enabled in production (${workers.join(', ')}); Push delivery is denied by policy until the Push ownership finding is resolved`);
    }
    if (!env.GROUP_RATE_SECRET) warnings.push('GROUP_RATE_SECRET is not set; the service role key is used for rate-limit hashing');
    if (env.TRUST_RAILWAY_EDGE_IP !== 'true') warnings.push('TRUST_RAILWAY_EDGE_IP is not true; IP rate limits use the proxy address and are shared by all users');
  }
  return { errors, warnings };
}
