const { Buffer } = require('node:buffer');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const configure = require('../../app.config.js');
const { isAllowedMobileApi } = require('../../lib/api-transport-policy.cjs');
const base = require('../../app.json').expo;
const eas = require('../../eas.json');
const tracked = ['IMAHIMA_APP_ENV', 'EAS_BUILD_PROFILE', 'EAS_BUILD', 'EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_API_URL', 'EXPO_PUBLIC_DEV_API_ORIGIN', 'GOOGLE_SERVICES_JSON'];
const saved = Object.fromEntries(tracked.map(key => [key, process.env[key]]));
function resolve(env = {}, config = base) {
  for (const key of tracked) delete process.env[key];
  Object.assign(process.env, env);
  try { return configure({ config: structuredClone(config) }); }
  finally { for (const key of tracked) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } }
}
function fixture(target = 'development') {
  return { IMAHIMA_APP_ENV: target, EAS_BUILD_PROFILE: target,
    EXPO_PUBLIC_SUPABASE_URL: target === 'production' ? 'https://ogfsjaisbhyeogsubtdr.supabase.co' : 'https://wkghgmjennvlcrnuthtd.supabase.co',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_offline_fixture',
    EXPO_PUBLIC_API_URL: target === 'production' ? 'https://dynamic-trust-production-98aaf997.up.railway.app' : target === 'preview' ? 'https://192.168.42.10:3000' : 'http://192.168.42.10:3000' };
}
// A wrong environment mapping or a permissive URL guard would expose these builds to the wrong backend.
test('EAS profiles explicitly choose separate environments and app targets', () => {
  for (const target of ['development', 'preview', 'production']) {
    assert.equal(eas.build[target].environment, target);
    assert.equal(eas.build[target].env.IMAHIMA_APP_ENV, target);
  }
});
test('production APK profile inherits production configuration and maps to production validation', () => {
  const apk = eas.build['production-apk'];
  assert.equal(apk.extends, 'production');
  assert.equal(apk.distribution, 'internal');
  assert.equal(apk.android.buildType, 'apk');
  const config = resolve({ ...fixture('production'), EAS_BUILD_PROFILE: 'production-apk' });
  assert.equal(config.extra.mobileEnvironment, 'production');
  assert.equal(config.android.package, 'com.imahima.app');
  const lan = config.plugins.find(item => Array.isArray(item) && item[0] === './plugins/with-development-lan.cjs');
  assert.equal(lan[1].enabled, false);
});
test('EAS profile and app target matrix rejects every mismatched pair', () => {
  const validPairs = new Set([
    'development:development',
    'preview:preview',
    'production:production',
    'production-apk:production',
  ]);
  for (const profile of ['development', 'preview', 'production', 'production-apk']) {
    for (const target of ['development', 'preview', 'production']) {
      const env = { ...fixture(target), EAS_BUILD_PROFILE: profile };
      const pair = `${profile}:${target}`;
      if (validPairs.has(pair)) assert.doesNotThrow(() => resolve(env), pair);
      else assert.throws(() => resolve(env), /profile/i, pair);
    }
  }
});
test('production-apk applies the production API transport restriction', () => {
  assert.throws(() => resolve({
    ...fixture('production'),
    EAS_BUILD_PROFILE: 'production-apk',
    EXPO_PUBLIC_API_URL: 'http://192.168.42.10:3000',
  }), /EXPO_PUBLIC_API_URL/);
  assert.throws(() => resolve({
    ...fixture('production'),
    EAS_BUILD_PROFILE: 'production-apk',
    EXPO_PUBLIC_API_URL: 'https://other.example.com',
  }), /EXPO_PUBLIC_API_URL/);
});
test('unmarked Web configuration preserves identity, plugins and Firebase override', () => {
  const result = resolve({ GOOGLE_SERVICES_JSON: './offline-firebase.json' });
  assert.equal(result.android.googleServicesFile, './offline-firebase.json');
  assert.equal(result.ios.bundleIdentifier, 'com.fit.imahima.app');
  assert.deepEqual(result.plugins, base.plugins);
});
test('each target accepts its own backend without adding a fixed PC address', () => {
  for (const target of ['development', 'preview', 'production']) {
    const result = resolve(fixture(target));
    assert.equal(result.extra.mobileEnvironment, target);
    assert.equal(result.android.package, 'com.imahima.app');
    assert.equal(result.extra.eas.projectId, base.extra.eas.projectId);
  }
});
test('missing configuration and mismatched EAS targets fail closed', () => {
  for (const key of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_API_URL']) {
    const env = fixture(); delete env[key]; assert.throws(() => resolve(env), new RegExp(key));
  }
  assert.throws(() => resolve({ EAS_BUILD: 'true' }), /IMAHIMA_APP_ENV/);
  assert.throws(() => resolve({ EAS_BUILD_PROFILE: 'development' }), /IMAHIMA_APP_ENV/);
  assert.throws(() => resolve({ ...fixture(), EAS_BUILD_PROFILE: 'production' }), /profile/i);
  assert.throws(() => resolve({ ...fixture(), IMAHIMA_APP_ENV: 'developmnt' }), /IMAHIMA_APP_ENV/);
});
test('cross-project Supabase and server keys never enter native builds or diagnostics', () => {
  assert.throws(() => resolve({ ...fixture(), EXPO_PUBLIC_SUPABASE_URL: fixture('production').EXPO_PUBLIC_SUPABASE_URL }), /EXPO_PUBLIC_SUPABASE_URL/);
  const jwt = role => 'e30.' + Buffer.from(JSON.stringify({ role, ref: 'wkghgmjennvlcrnuthtd' })).toString('base64url') + '.offline';
  resolve({ ...fixture(), EXPO_PUBLIC_SUPABASE_ANON_KEY: jwt('anon') });
  for (const key of ['sb_secret_do_not_print', jwt('service_role'), 'malformed-do-not-print']) {
    assert.throws(() => resolve({ ...fixture(), EXPO_PUBLIC_SUPABASE_ANON_KEY: key }), error => error.message.includes('EXPO_PUBLIC_SUPABASE_ANON_KEY') && !error.message.includes(key));
  }
});
test('development accepts only private IPv4 origins and optional /api', () => {
  for (const host of ['10.0.0.2', '172.16.0.2', '172.31.255.254', '192.168.1.2']) {
    resolve({ ...fixture(), EXPO_PUBLIC_API_URL: 'http://' + host + ':3000/api/' });
  }
  for (const url of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://0.0.0.0:3000', 'http://172.32.0.1:3000', 'http://192.168.999.1:3000', 'http://8.8.8.8', 'http://example.com', 'http://192.168.1.2/other', 'http://u:pw@192.168.1.2', 'http://192.168.1.2?secret=x', 'http://192.168.1.2#x', 'not-a-url']) {
    assert.throws(() => resolve({ ...fixture(), EXPO_PUBLIC_API_URL: url }), /EXPO_PUBLIC_API_URL/);
  }
});
test('shared runtime/build API policy permits LAN HTTP only for development and requires the production origin', () => {
  assert.equal(isAllowedMobileApi('http://192.168.42.10:3000', 'development'), true);
  assert.equal(isAllowedMobileApi('http://10.2.3.4/api', 'development'), true);
  assert.equal(isAllowedMobileApi('https://192.168.42.10:3000', 'preview'), true);
  assert.equal(isAllowedMobileApi('https://dynamic-trust-production-98aaf997.up.railway.app', 'production'), true);
  for (const [url, target] of [
    ['http://192.168.42.10:3000', 'preview'],
    ['http://192.168.42.10:3000', 'production'],
    ['https://192.168.42.10:3000', 'production'],
    ['https://dynamic-trust-production-98aaf997.up.railway.app', 'preview'],
    ['http://8.8.8.8:3000', 'development'],
    ['http://192.168.999.1:3000', 'development'],
    ['http://user:password@192.168.42.10:3000', 'development'],
    ['http://192.168.42.10:3000?token=secret', 'development'],
    ['http://192.168.42.10:3000/other', 'development'],
    ['http://192.168.42.10:3000', 'unknown'],
  ]) assert.equal(isAllowedMobileApi(url, target), false, `${target} must reject ${url}`);
});
test('production rejects local/wrong origins and preview rejects HTTP', () => {
  for (const url of ['http://192.168.1.2', 'http://dynamic-trust-production-98aaf997.up.railway.app', 'https://other.up.railway.app']) {
    assert.throws(() => resolve({ ...fixture('production'), EXPO_PUBLIC_API_URL: url }), /EXPO_PUBLIC_API_URL/);
  }
  resolve({ ...fixture('production'), EXPO_PUBLIC_API_URL: fixture('production').EXPO_PUBLIC_API_URL + '/api/' });
  assert.throws(() => resolve({ ...fixture('preview'), EXPO_PUBLIC_API_URL: fixture().EXPO_PUBLIC_API_URL }), /EXPO_PUBLIC_API_URL/);
});

test('development accepts one explicitly configured HTTPS API origin and rejects malformed or different origins', () => {
  const apiOrigin = 'https://imahima-api-dev.up.railway.app';
  const config = resolve({ ...fixture(), EXPO_PUBLIC_API_URL: apiOrigin + '/api', EXPO_PUBLIC_DEV_API_ORIGIN: apiOrigin });
  assert.equal(config.extra.mobileBuildSettings.developmentApiOrigin, apiOrigin);
  assert.equal(isAllowedMobileApi(apiOrigin + '/api', 'development', apiOrigin), true);
  for (const url of [apiOrigin.replace('https:', 'http:') + '/api', 'https://other.up.railway.app/api']) {
    assert.equal(isAllowedMobileApi(url, 'development', apiOrigin), false);
    assert.throws(() => resolve({ ...fixture(), EXPO_PUBLIC_API_URL: url, EXPO_PUBLIC_DEV_API_ORIGIN: apiOrigin }), /EXPO_PUBLIC_API_URL/);
  }
  for (const value of [apiOrigin + '/api', apiOrigin + '?x=1', 'https://user:password@imahima-api-dev.up.railway.app', 'http://imahima-api-dev.up.railway.app']) {
    assert.throws(() => resolve({ ...fixture(), EXPO_PUBLIC_API_URL: apiOrigin + '/api', EXPO_PUBLIC_DEV_API_ORIGIN: value }), /EXPO_PUBLIC_DEV_API_ORIGIN/);
  }
});

test('TestFlight production profile ignores development API origin and keeps exact production API pinning', () => {
  const apiOrigin = 'https://imahima-api-dev.up.railway.app';
  const production = fixture('production');
  const config = resolve({ ...production, EAS_BUILD_PROFILE: 'production', EXPO_PUBLIC_DEV_API_ORIGIN: apiOrigin });
  assert.equal(config.extra.mobileEnvironment, 'production');
  assert.equal(config.extra.mobileBuildSettings.developmentApiOrigin, undefined);
  assert.equal(isAllowedMobileApi(apiOrigin + '/api', 'production', apiOrigin), false);
  assert.throws(() => resolve({ ...production, EXPO_PUBLIC_API_URL: apiOrigin + '/api', EXPO_PUBLIC_DEV_API_ORIGIN: apiOrigin }), /EXPO_PUBLIC_API_URL/);
});

// Incorrectly sharing development mods with release profiles would permit cleartext/local loads.
test('LAN policy enables development only and preserves unrelated native settings', () => {
  const plugin = require('../../plugins/with-development-lan.cjs');
  for (const target of ['development', 'preview', 'production']) {
    const config = resolve(fixture(target));
    const entry = config.plugins.find(item => Array.isArray(item) && item[0] === './plugins/with-development-lan.cjs');
    assert.equal(entry[1].enabled, target === 'development');
    const manifest = { manifest: { application: [{ $: { 'android:label': 'imahima', 'android:usesCleartextTraffic': 'true' } }] } };
    plugin.applyAndroidManifest(manifest, entry[1].enabled);
    assert.equal(manifest.manifest.application[0].$['android:usesCleartextTraffic'], String(target === 'development'));
    assert.equal(manifest.manifest.application[0].$['android:label'], 'imahima');
    const plist = { ITSAppUsesNonExemptEncryption: false, NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true, NSExceptionDomains: { localhost: { NSExceptionAllowsInsecureHTTPLoads: true } } }, NSLocalNetworkUsageDescription: 'old' };
    plugin.applyInfoPlist(plist, entry[1].enabled);
    assert.equal(plist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
    assert.equal(plist.NSAppTransportSecurity.NSAllowsLocalNetworking, target === 'development');
    assert.equal(plist.NSAppTransportSecurity.NSExceptionDomains, undefined);
    assert.equal(Boolean(plist.NSLocalNetworkUsageDescription), target === 'development');
    assert.equal(plist.ITSAppUsesNonExemptEncryption, false);
  }
});

test('registered Expo mods resolve native LAN policy in memory without generating a project', async () => {
  const { withPlugins, compileModsAsync } = require('expo/config-plugins');
  const projectRoot = require('node:path').dirname(require.resolve('../../app.config.js'));
  for (const target of ['development', 'preview', 'production']) {
    const config = resolve(fixture(target));
    const entry = config.plugins.find(item => Array.isArray(item) && item[0] === './plugins/with-development-lan.cjs');
    const registered = withPlugins({ ...config, _internal: { projectRoot } }, [entry]);
    const result = await compileModsAsync(registered, { projectRoot, platforms: ['android', 'ios'], introspect: true });
    assert.equal(result._internal.modResults.android.manifest.manifest.application[0].$['android:usesCleartextTraffic'], String(target === 'development'));
    assert.equal(result._internal.modResults.ios.infoPlist.NSAppTransportSecurity.NSAllowsLocalNetworking, target === 'development');
  }
});

test('native manifest records exactly the public settings validated by app config', () => {
  for (const target of ['development', 'preview', 'production']) {
    const env = fixture(target);
    const result = resolve(env);
    assert.deepEqual(result.extra.mobileBuildSettings, {
      supabaseUrl: env.EXPO_PUBLIC_SUPABASE_URL,
      supabaseAnonKey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
      apiUrl: env.EXPO_PUBLIC_API_URL,
    });
  }
  assert.equal(resolve().extra.mobileBuildSettings, undefined);
});
