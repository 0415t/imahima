type Env = Record<string, string | undefined>;
export const DEVELOPMENT_SUPABASE_ORIGIN = 'https://wkghgmjennvlcrnuthtd.supabase.co';

function isDevelopmentDatabaseUrl(value: string | undefined, login: string): boolean {
  try {
    if (!value) return false;
    const url = new URL(value);
    const username = decodeURIComponent(url.username);
    return url.protocol === 'postgresql:'
      && !!url.password
      && username === `${login}.wkghgmjennvlcrnuthtd`
      && /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)
      && url.port === '5432' && url.pathname === '/postgres'
      && url.searchParams.get('sslmode') === 'verify-full'
      && url.searchParams.get('sslrootcert') === '/tmp/imahima-supabase-db-ca.crt'
      && [...url.searchParams.keys()].length === 2;
  } catch { return false; }
}

export function validateServerEnv(env: Env): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const production = env.NODE_ENV === 'production';
  const mode = env.IMAHIMA_SERVER_MODE ?? 'combined';
  const target = env.IMAHIMA_TARGET_ENV ?? (production ? 'production' : undefined);

  if (mode !== 'combined' && mode !== 'api-only') errors.push('IMAHIMA_SERVER_MODE must be combined or api-only');
  if (target !== undefined && target !== 'development' && target !== 'production') errors.push('IMAHIMA_TARGET_ENV must be development or production');
  if (target === 'development' && (!production || mode !== 'api-only')) {
    errors.push('IMAHIMA_TARGET_ENV=development requires NODE_ENV=production and IMAHIMA_SERVER_MODE=api-only');
  }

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

  if (mode === 'api-only') {
    if (!production) errors.push('IMAHIMA_SERVER_MODE=api-only requires NODE_ENV=production');
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') errors.push('API-only mode forbids NODE_TLS_REJECT_UNAUTHORIZED=0');
    if (target !== 'development') errors.push('API-only mode requires IMAHIMA_TARGET_ENV=development');
    try {
      const url = new URL(env.SUPABASE_URL ?? '');
      if (url.origin !== DEVELOPMENT_SUPABASE_ORIGIN || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
        errors.push('API-only mode requires the configured development Supabase origin');
      }
    } catch { /* The required URL error above is sufficient and does not expose its value. */ }
    if (!isDevelopmentDatabaseUrl(env.DEVICE_VERIFIER_DATABASE_URL, 'imahima_device_api_login')) {
      errors.push('DEVICE_VERIFIER_DATABASE_URL must use the dedicated development verifier login');
    }
    if (!isDevelopmentDatabaseUrl(env.DEVICE_RECOVERY_DATABASE_URL, 'imahima_logout_recovery_api_login')) {
      errors.push('DEVICE_RECOVERY_DATABASE_URL must use the dedicated development recovery login');
    }
    if (env.DEVICE_VERIFIER_DATABASE_URL && env.DEVICE_RECOVERY_DATABASE_URL) {
      try {
        if (new URL(env.DEVICE_VERIFIER_DATABASE_URL).hostname !== new URL(env.DEVICE_RECOVERY_DATABASE_URL).hostname) {
          errors.push('Development verifier and recovery logins must use the same Supabase database endpoint');
        }
      } catch { /* The individual URL checks report safe setting names. */ }
    }
    if (!env.SUPABASE_DB_CA_BASE64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(env.SUPABASE_DB_CA_BASE64)) {
      errors.push('SUPABASE_DB_CA_BASE64 is required for verified development database TLS');
    }
    if (!env.DEVICE_RECOVERY_CHALLENGE_SECRET || !/^[a-f0-9]{64}$/i.test(env.DEVICE_RECOVERY_CHALLENGE_SECRET)) {
      errors.push('DEVICE_RECOVERY_CHALLENGE_SECRET is required for API-only mode');
    }
    if (env.TRUST_RAILWAY_EDGE_IP !== 'true') errors.push('API-only mode requires TRUST_RAILWAY_EDGE_IP=true');
    const workerFlags = ['FREE_END_NOTIFICATIONS_ENABLED', 'MEMBER_FREE_NOTIFICATIONS_ENABLED', 'CHAT_MESSAGE_NOTIFICATIONS_ENABLED'];
    if (workerFlags.some((name) => env[name] !== 'true' && env[name] !== 'false')) {
      errors.push('API-only mode requires every notification worker flag to be explicitly true or false');
    }
    const workers = workerFlags.filter((name) => env[name] === 'true');
    if (workers.length && !(
      env.PUSH_DELIVERY_MODE === 'controlled-test'
      && env.PUSH_CONTROLLED_SUPABASE_URL === DEVELOPMENT_SUPABASE_ORIGIN
      && env.SUPABASE_URL === DEVELOPMENT_SUPABASE_ORIGIN
      && env.PUSH_EMERGENCY_STOP === 'false'
      && env.PUSH_PRODUCTION_ENABLED === 'false'
      && (env.PUSH_CONTROLLED_TOKEN_SHA256 ?? '').split(',').filter(Boolean).length > 0
      && (env.PUSH_CONTROLLED_TOKEN_SHA256 ?? '').split(',').filter(Boolean).every((hash) => /^[a-f0-9]{64}$/.test(hash))
    )) errors.push(`API-only mode requires workers off or a complete controlled-test allowlist (${workers.join(', ')})`);
    if (env.PUSH_PRODUCTION_ENABLED !== 'false') errors.push('API-only development target requires PUSH_PRODUCTION_ENABLED=false');
    if (workers.length === 0 && (env.PUSH_DELIVERY_MODE !== 'disabled' || env.PUSH_EMERGENCY_STOP !== 'true')) {
      errors.push('API-only initial mode requires PUSH_DELIVERY_MODE=disabled and PUSH_EMERGENCY_STOP=true');
    }
    if (workers.length > 0 && (env.PUSH_DELIVERY_MODE !== 'controlled-test' || env.PUSH_EMERGENCY_STOP !== 'false')) {
      errors.push('API-only workers require controlled-test mode with the emergency stop explicitly cleared');
    }
  }

  if (production) {
    const workers = ['FREE_END_NOTIFICATIONS_ENABLED', 'MEMBER_FREE_NOTIFICATIONS_ENABLED', 'CHAT_MESSAGE_NOTIFICATIONS_ENABLED']
      .filter((name) => env[name] === 'true');
    if (workers.length) {
      warnings.push(`Notification workers enabled in production (${workers.join(', ')}); outbound delivery still requires PUSH_PRODUCTION_ENABLED=true and PUSH_EMERGENCY_STOP=false`);
    }
    if (!env.GROUP_RATE_SECRET) warnings.push('GROUP_RATE_SECRET is not set; the service role key is used for rate-limit hashing');
    if (env.TRUST_RAILWAY_EDGE_IP !== 'true') warnings.push('TRUST_RAILWAY_EDGE_IP is not true; IP rate limits use the proxy address and are shared by all users');
  }
  return { errors, warnings };
}
