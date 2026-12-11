import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from '../../tests/helpers/load-source';

const settings = {
  supabaseUrl: 'https://wkghgmjennvlcrnuthtd.supabase.co',
  supabaseAnonKey: 'sb_publishable_test_only',
  apiUrl: 'http://192.168.42.10:3000',
};
const wrongEnv = { EXPO_PUBLIC_SUPABASE_URL: 'https://ogfsjaisbhyeogsubtdr.supabase.co', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_wrong', EXPO_PUBLIC_API_URL: 'https://dynamic-trust-production-98aaf997.up.railway.app' };

test('native Supabase consumes the shared validated settings instead of per-file public variables', () => {
  let used: unknown[] = [];
  loadSource('lib/supabase.ts', {
    './supabase-client': { createSupabaseClient: (...args: unknown[]) => { used = args; return {}; } },
    './auth-storage': { __esModule: true, default: 'native-storage' },
    './native-environment': { nativeEnvironment: { ...settings, environment: 'development' } },
  }, { process: { env: wrongEnv } });
  assert.equal(used[0], settings.supabaseUrl);
  assert.equal(used[1], settings.supabaseAnonKey);
  assert.equal(used[2], 'native-storage');
});

test('portable Supabase factory depends only on Supabase JS and injected storage', () => {
  let clientArgs: unknown[] = [];
  const storageAdapter = { getItem() {}, setItem() {}, removeItem() {} };
  loadSource<{ createSupabaseClient(url: string, key: string, storage: typeof storageAdapter): unknown }>('lib/supabase-client.ts', {
    '@supabase/supabase-js': { createClient: (...args: unknown[]) => { clientArgs = args; return {}; } },
  }).createSupabaseClient('https://db.example.test', 'anon-key', storageAdapter);
  assert.equal(clientArgs[0], 'https://db.example.test');
  assert.equal(clientArgs[1], 'anon-key');
  const options = clientArgs[2] as { auth: Record<string, unknown> };
  assert.equal(options.auth.autoRefreshToken, false);
  assert.equal(options.auth.persistSession, true);
  assert.equal(options.auth.detectSessionInUrl, false);
  assert.equal(options.auth.storage, storageAdapter);
});

test('native environment exposes its validated build target for transport policy', () => {
  const { nativeEnvironment } = loadSource<{ nativeEnvironment: typeof settings & { environment?: string } }>(
    'lib/native-environment.ts', {
      'expo-constants': { __esModule: true, default: { expoConfig: { extra: manifest } } },
    }, { process: { env: correctEnv } });
  assert.equal(nativeEnvironment.environment, 'development');
});

test('native runtime permits only the configured development HTTPS origin', () => {
  const apiUrl = 'https://imahima-api-dev.up.railway.app/api';
  const developmentApiOrigin = 'https://imahima-api-dev.up.railway.app';
  const bundle = { ...correctEnv, EXPO_PUBLIC_API_URL: apiUrl, EXPO_PUBLIC_DEV_API_ORIGIN: developmentApiOrigin };
  const { nativeEnvironment } = loadSource<{ nativeEnvironment: typeof settings & { developmentApiOrigin?: string } }>(
    'lib/native-environment.ts', {
      'expo-constants': { __esModule: true, default: { expoConfig: { extra: {
        mobileEnvironment: 'development', mobileBuildSettings: {
          supabaseUrl: settings.supabaseUrl, supabaseAnonKey: settings.supabaseAnonKey, apiUrl, developmentApiOrigin,
        },
      } } } },
    }, { process: { env: bundle } });
  assert.equal(nativeEnvironment.apiUrl, apiUrl);
  assert.equal(nativeEnvironment.developmentApiOrigin, developmentApiOrigin);
  assert.throws(() => loadSource('lib/native-environment.ts', {
    'expo-constants': { __esModule: true, default: { expoConfig: { extra: {
      mobileEnvironment: 'development', mobileBuildSettings: {
        supabaseUrl: settings.supabaseUrl, supabaseAnonKey: settings.supabaseAnonKey, apiUrl,
        developmentApiOrigin: 'https://other.up.railway.app',
      },
    } } } },
  }, { process: { env: bundle } }), /Native environment mismatch/);
});

test('session persistence integration imports a portable Supabase client factory', () => {
  const source = readFileSync('integration/test-session-persistence.ts', 'utf8');
  assert.match(source, /import\('\.\.\/lib\/supabase-client'\)/);
  assert.match(source, /createSupabaseClient\(url, anonKey, window\.localStorage\)/);
});

test('native API normalization consumes the same validated origin', () => {
  const { apiBaseUrl } = loadSource<{ apiBaseUrl(): string }>('lib/api-url.ts', {
    './native-environment': { nativeEnvironment: settings },
  }, { process: { env: wrongEnv } });
  assert.equal(apiBaseUrl(), 'http://192.168.42.10:3000/api');
});

test('native session storage and recovery issuer use the validated Supabase project', () => {
  let project: unknown;
  let prefix: unknown;
  loadSource('lib/logout.ts', {
    '@supabase/supabase-js': {}, './auth-storage': {},
    './logout-flow': { createLogoutFlow: (options: { prefix: string }) => { prefix = options.prefix; } },
    './managed-logout': { createManagedLogout: () => ({}) },
    './api-url': { apiBaseUrl: () => 'http://192.168.42.10:3000/api' },
    './device-recovery-api': { createDeviceRecoveryApi: (_url: string, value: string) => { project = value; } },
    './supabase': { supabase: null }, './session-identity': {},
    './native-environment': { nativeEnvironment: settings },
  }, { process: { env: wrongEnv } });
  assert.equal(project, settings.supabaseUrl);
  assert.equal(prefix, 'imahima:' + settings.supabaseUrl);
});

test('invalid native configuration stops before creating a Supabase client', () => {
  let calls = 0;
  const unavailable = { get nativeEnvironment() { throw new Error('Native environment mismatch'); } };
  assert.throws(() => loadSource('lib/supabase.ts', {
    './supabase-client': { createSupabaseClient: () => { calls++; } },
    './auth-storage': {}, './native-environment': unavailable,
  }, { process: { env: wrongEnv } }), /Native environment/);
  assert.equal(calls, 0);
});

function loadApp(extra: unknown, publicEnv: Record<string, string | undefined>) {
  let clientCalls = 0;
  const module = loadSource<{ supabase: unknown }>('lib/supabase.ts', {
    './supabase-client': { createSupabaseClient: () => { clientCalls++; return {}; } },
    './auth-storage': {},
    './native-environment': { get nativeEnvironment() {
      return loadSource<{ nativeEnvironment: typeof settings }>('lib/native-environment.ts', {
        'expo-constants': { __esModule: true, default: { expoConfig: extra === null ? null : { extra } } },
      }, { process: { env: publicEnv } }).nativeEnvironment;
    } },
  }, { process: { env: publicEnv } });
  return { module, clientCalls };
}
const correctEnv = { EXPO_PUBLIC_SUPABASE_URL: settings.supabaseUrl, EXPO_PUBLIC_SUPABASE_ANON_KEY: settings.supabaseAnonKey, EXPO_PUBLIC_API_URL: settings.apiUrl };
const manifest = { mobileEnvironment: 'development', mobileBuildSettings: settings };

test('matching manifest and public bundle settings allow native client initialization', () => {
  assert.equal(loadApp(manifest, correctEnv).clientCalls, 1);
});
for (const field of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_API_URL'] as const) {
  test('native client rejects a Metro change or missing value in ' + field, () => {
    for (const value of [wrongEnv[field], undefined, '']) {
      assert.throws(() => loadApp(manifest, { ...correctEnv, [field]: value }), /Native environment/);
    }
  });
}
test('missing or stale unmarked native manifests never fall back to raw public variables', () => {
  for (const extra of [null, {}, { mobileEnvironment: 'development' }, { ...manifest, mobileEnvironment: 'unknown' }, { ...manifest, mobileBuildSettings: {} }]) {
    assert.throws(() => loadApp(extra, correctEnv), /Native environment/);
  }
});

// Exercise the installed SDK57 env transform: virtual env in development, literals in release.
const testRequire = createRequire(resolve('verification/mobile-build/runtime.test.ts'));
const { transformSync } = testRequire('@babel/core');
const { expoInlineEnvVars } = testRequire('babel-preset-expo/build/plugins/inline-env-vars');
function transformedNative(isDev: boolean, values: typeof correctEnv) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  let code: string;
  try {
    Object.assign(process.env, values);
    const input = ts.transpileModule(readFileSync('lib/native-environment.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    code = transformSync(input, { babelrc: false, configFile: false, caller: { name: 'metro', isDev }, plugins: [expoInlineEnvVars] }).code;
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  const exports: { nativeEnvironment?: typeof settings } = {};
  const compiled = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  runInNewContext(compiled, { exports, require(name: string) {
    if (name === 'expo-constants') return { expoConfig: { extra: manifest } };
    if (name === 'expo/virtual/env') return { env: values };
    if (name === './api-transport-policy.cjs') return testRequire(resolve('lib/api-transport-policy.cjs'));
    throw new Error('Unexpected runtime import: ' + name);
  } });
  return exports.nativeEnvironment!;
}
for (const isDev of [true, false]) {
  test('SDK57 ' + (isDev ? 'virtual development env' : 'release inlining') + ' rejects a config/bundle mismatch', () => {
    const result = transformedNative(isDev, correctEnv);
    assert.equal(result.supabaseUrl, settings.supabaseUrl);
    assert.equal(result.apiUrl, settings.apiUrl);
    assert.ok(Object.isFrozen(result));
    for (const field of Object.keys(correctEnv) as (keyof typeof correctEnv)[]) {
      assert.throws(() => transformedNative(isDev, { ...correctEnv, [field]: wrongEnv[field] }), (error: unknown) => {
        const message = (error as Error).message;
        return message.startsWith('Native environment mismatch:') && !message.includes(wrongEnv[field]);
      });
    }
  });
}

test('Web keeps its own public settings and same-origin production API without native metadata', () => {
  let used: unknown[] = [];
  loadSource('lib/supabase.web.ts', {
    '@supabase/supabase-js': { createClient: (...args: unknown[]) => { used = args; return {}; } },
    './auth-storage': {}, './auth-url': { scrubAuthCredentialsFromUrl() {} },
  }, { process: { env: wrongEnv } });
  assert.equal(used[0], wrongEnv.EXPO_PUBLIC_SUPABASE_URL);
  const api = loadSource<{ apiBaseUrl(): string }>('lib/api-url.web.ts', {}, {
    __DEV__: false, window: { location: { origin: 'https://web.example.test' } }, process: { env: wrongEnv },
  });
  assert.equal(api.apiBaseUrl(), 'https://web.example.test/api');
});
