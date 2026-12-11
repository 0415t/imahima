import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isIosAffected,
  resolveIosAffected,
} from '../../scripts/ci/ios-change-detection.mjs';

test('wires the detected iOS requirement into the stable gate', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ios-native.yml', import.meta.url), 'utf8');
  assert.match(workflow, /outputs:\s*\n\s+run_ios: \$\{\{ steps\.detect\.outputs\.run_ios \}\}/);
  assert.match(workflow, /if: needs\.detect-changes\.outputs\.run_ios == 'true'/);
  assert.match(workflow, /IOS_REQUIRED: \$\{\{ needs\.detect-changes\.outputs\.run_ios \}\}/);
});

test('runs iOS validation for native module and Expo configuration changes', () => {
  for (const path of [
    'modules/device-key/ios/DeviceKeyModule.swift',
    'modules/device-key/expo-module.config.json',
    'plugins/with-development-lan.cjs',
    'app.config.js',
    'scripts/mobile-build-config.cjs',
    'app.json',
    'eas.json',
  ]) {
    assert.equal(isIosAffected(path), true, `${path} should trigger iOS validation`);
  }
});

test('runs iOS validation for app bundle and shared dependency changes', () => {
  for (const path of [
    'app/(auth)/sign-in.tsx',
    'components/auth-form.tsx',
    'hooks/use-session.ts',
    'lib/supabase.ts',
    'constants/theme.ts',
    'assets/icon.png',
    'package.json',
    'package-lock.json',
    '.node-version',
    'babel.config.js',
    'metro.config.js',
    'patches/react-native.patch',
    'ios/ImAhimaApp/AppDelegate.swift',
  ]) {
    assert.equal(isIosAffected(path), true, `${path} should trigger iOS validation`);
  }
});

test('skips iOS validation for backend-only and documentation changes', () => {
  for (const path of [
    'server/routes/health.ts',
    'supabase/migrations/20261201000000_example.sql',
    'docs/development.md',
    'README.md',
  ]) {
    assert.equal(isIosAffected(path), false, `${path} should not trigger iOS validation`);
  }
});

test('uses the pull request base-to-head diff and skips unrelated changes', () => {
  const baseSha = 'a'.repeat(40);
  const headSha = 'b'.repeat(40);
  let receivedRange;

  const result = resolveIosAffected({
    eventName: 'pull_request',
    eventPayload: { pull_request: { base: { sha: baseSha }, head: { sha: headSha } } },
    getChangedPaths: (range) => {
      receivedRange = range;
      return ['server/routes/health.ts', 'docs/ci.md'];
    },
  });

  assert.equal(receivedRange, `${baseSha}...${headSha}`);
  assert.equal(result, false);
});

test('treats manual dispatch as an explicit request to run iOS validation', () => {
  const diffCalls = [];
  const result = resolveIosAffected({
    eventName: 'workflow_dispatch',
    refName: 'feat/ci-workflow-isolation',
    eventPayload: {},
    getChangedPaths: (range) => {
      diffCalls.push(range);
      return [];
    },
  });

  assert.equal(result, true);
  assert.deepEqual(diffCalls, []);
});

test('skips manual dispatch on main so an iOS check cannot hold a Railway deployment', () => {
  const result = resolveIosAffected({
    eventName: 'workflow_dispatch',
    refName: 'main',
    eventPayload: {},
    getChangedPaths: () => [],
  });

  assert.equal(result, false);
});

test('always runs iOS validation for merge queue candidates', () => {
  const result = resolveIosAffected({
    eventName: 'merge_group',
    eventPayload: {},
    getChangedPaths: () => [],
  });

  assert.equal(result, true);
});

test('fails closed when a pull request has invalid commit metadata', () => {
  assert.throws(
    () => resolveIosAffected({
      eventName: 'pull_request',
      eventPayload: { pull_request: { base: { sha: 'bad' }, head: { sha: 'also-bad' } } },
      getChangedPaths: () => [],
    }),
    /valid base and head commit SHAs/,
  );
});

test('fails closed when changed-file detection cannot read the PR diff', () => {
  assert.throws(
    () => resolveIosAffected({
      eventName: 'pull_request',
      eventPayload: {
        pull_request: {
          base: { sha: 'a'.repeat(40) },
          head: { sha: 'b'.repeat(40) },
        },
      },
      getChangedPaths: () => { throw new Error('diff unavailable'); },
    }),
    /diff unavailable/,
  );
});

test('fails closed when the changed-file detector returns malformed data', () => {
  assert.throws(
    () => resolveIosAffected({
      eventName: 'pull_request',
      eventPayload: {
        pull_request: {
          base: { sha: 'a'.repeat(40) },
          head: { sha: 'b'.repeat(40) },
        },
      },
      getChangedPaths: () => null,
    }),
    /changed-file detector returned invalid data/,
  );
});

test('fails closed for unsupported workflow events', () => {
  assert.throws(
    () => resolveIosAffected({
      eventName: 'push',
      eventPayload: {},
      getChangedPaths: () => [],
    }),
    /unsupported event/,
  );
});
