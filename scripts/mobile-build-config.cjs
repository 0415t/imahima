const { Buffer } = require('node:buffer');
const projects = {
    development: 'https://wkghgmjennvlcrnuthtd.supabase.co',
    preview: 'https://wkghgmjennvlcrnuthtd.supabase.co',
    production: 'https://ogfsjaisbhyeogsubtdr.supabase.co',
};
const profileTargets = { development: 'development', preview: 'preview', production: 'production', 'production-apk': 'production' };
const productionApi = 'https://dynamic-trust-production-98aaf997.up.railway.app';
function requireSetting(condition, name) {
    // Never include user-supplied values: these settings can accidentally contain secrets.
    if (!condition) throw new Error('Invalid mobile build setting: ' + name);
}
function settingUrl(raw, name) {
    let url;
    try { url = new URL(raw); } catch { requireSetting(false, name); }
    requireSetting(raw === raw.trim() && !url.username && !url.password && !url.search && !url.hash, name);
    return url;
}
function isPrivateIpv4(host) {
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
    const [a, b] = host.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
function validatePublicKey(key, ref) {
    requireSetting(typeof key === 'string' && key === key.trim(), 'EXPO_PUBLIC_SUPABASE_ANON_KEY');
    if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return;
    let claims;
    try {
        const parts = key.split('.');
        requireSetting(parts.length === 3 && parts.every(part => /^[A-Za-z0-9_-]+$/.test(part)), 'EXPO_PUBLIC_SUPABASE_ANON_KEY');
        claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch { requireSetting(false, 'EXPO_PUBLIC_SUPABASE_ANON_KEY'); }
    requireSetting(claims?.role === 'anon' && claims.ref === ref, 'EXPO_PUBLIC_SUPABASE_ANON_KEY');
}
function configureMobileBuild(config, env) {
    const target = env.IMAHIMA_APP_ENV;
    // Ordinary Web exports do not opt into native build policy.
    if (!target && !env.EAS_BUILD_PROFILE && env.EAS_BUILD !== 'true') return config;
    requireSetting(Object.hasOwn(projects, target ?? ''), 'IMAHIMA_APP_ENV');
    requireSetting(!env.EAS_BUILD_PROFILE || profileTargets[env.EAS_BUILD_PROFILE] === target, 'EAS_BUILD_PROFILE / IMAHIMA_APP_ENV profile mismatch');
    const supabase = settingUrl(env.EXPO_PUBLIC_SUPABASE_URL, 'EXPO_PUBLIC_SUPABASE_URL');
    requireSetting(supabase.origin === projects[target] && supabase.pathname === '/', 'EXPO_PUBLIC_SUPABASE_URL');
    validatePublicKey(env.EXPO_PUBLIC_SUPABASE_ANON_KEY, supabase.hostname.split('.')[0]);
    const api = settingUrl(env.EXPO_PUBLIC_API_URL, 'EXPO_PUBLIC_API_URL');
    requireSetting(['/','/api','/api/'].includes(api.pathname), 'EXPO_PUBLIC_API_URL');
    requireSetting(target === 'production'
        ? api.origin === productionApi
        : isPrivateIpv4(api.hostname) && (api.protocol === 'https:' || (target === 'development' && api.protocol === 'http:')),
    'EXPO_PUBLIC_API_URL');
    return {
        ...config,
        extra: { ...config.extra, mobileEnvironment: target, mobileBuildSettings: {
            supabaseUrl: env.EXPO_PUBLIC_SUPABASE_URL,
            supabaseAnonKey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
            apiUrl: env.EXPO_PUBLIC_API_URL,
        } },
        plugins: [...(config.plugins ?? []), ['./plugins/with-development-lan.cjs', { enabled: target === 'development' }]],
    };
}
module.exports = { configureMobileBuild };
