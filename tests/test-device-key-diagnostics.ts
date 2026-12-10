import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  getStartupDiagnosticReport,
  normalizeDeviceKeyDiagnostic,
  type DeviceKeyDiagnosticReport,
} from '../lib/startup-diagnostics';
import { getStartupDiagnosticCode } from '../lib/startup-diagnostics';
import { loadSource } from './helpers/load-source';

const checkOrder = [
  'secure-enclave', 'application-support', 'identity-marker', 'identity-record',
  'record-validation', 'keychain-lookup', 'key-inspection',
];

const healthyChecks = [
  { name: 'secure-enclave', status: 'OK', code: 'SECURE_ENCLAVE_AVAILABLE' },
  { name: 'application-support', status: 'OK', code: 'APP_SUPPORT_AVAILABLE' },
  { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_ABSENT' },
  { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_ABSENT' },
  { name: 'record-validation', status: 'OK', code: 'IDENTITY_UNINITIALIZED' },
  { name: 'keychain-lookup', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
  { name: 'key-inspection', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
];

function assertSourceOrder(source: string, earlier: string, later: string): void {
  const earlierIndex = source.indexOf(earlier);
  const laterIndex = source.indexOf(later);
  assert.notEqual(earlierIndex, -1, `source is missing earlier marker: ${earlier}`);
  assert.notEqual(laterIndex, -1, `source is missing later marker: ${later}`);
  assert.ok(earlierIndex < laterIndex, `${earlier} must precede ${later}`);
}

function rawReport(checks: unknown[] = healthyChecks, status = 'key-loss', reason = 'KEYCHAIN_KEY_NOT_FOUND') {
  return { status, reason, checks };
}

test('iOS Application Support folder is mutable when setting backup metadata', () => {
  const source = readFileSync('modules/device-key/ios/DeviceKeyModule.swift', 'utf8');
  assert.match(source, /^\s*var folder = support\.appendingPathComponent\("imahima-device-key", isDirectory: true\)$/m);
  assert.match(source, /try folder\.setResourceValues\(values\)/);
});
test('device key diagnostics return a fixed ordered report without identifiers or native error text', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport([
    ...healthyChecks.slice(0, 4),
    { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_PRESENT' },
    { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_PRESENT' },
    { name: 'record-validation', status: 'OK', code: 'IDENTITY_RECORD_VALID' },
    { name: 'keychain-lookup', status: 'OK', code: 'KEYCHAIN_KEY_FOUND' },
    { name: 'key-inspection', status: 'FAILED', code: 'DEVICE_KEY_CORRUPT', installationId: 'private-id', error: 'secret' },
  ]), 'startup');
  assert.deepEqual(report.checks.map(check => check.name), checkOrder);
  assert.deepEqual(report.checks.map(check => check.status), ['OK', 'OK', 'OK', 'OK', 'OK', 'OK', 'FAILED']);
  assert.equal(report.phase, 'startup');
  assert.equal(report.nativeStatus, 'key-loss');
  assert.equal(report.nativeCode, 'KEYCHAIN_KEY_NOT_FOUND');
  assert.doesNotMatch(JSON.stringify(report), /private-id|secret|installationId|error/);
});

test('a failed Application Support check prevents dependent reads and reports NOT_CHECKED', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport([
    healthyChecks[0]!,
    { name: 'application-support', status: 'FAILED', code: 'APP_SUPPORT_UNAVAILABLE' },
    ...healthyChecks.slice(2),
  ]), 'startup');

  assert.equal(report.checks[1]?.status, 'FAILED');
  assert.deepEqual(report.checks.slice(2).map(check => check.status), ['NOT_CHECKED', 'NOT_CHECKED', 'NOT_CHECKED', 'NOT_CHECKED', 'NOT_CHECKED']);
});

test('a missing or inaccessible identity directory is not misreported as two absent files', () => {
  for (const code of ['APP_SUPPORT_DIRECTORY_ACCESS_DENIED', 'APP_SUPPORT_DIRECTORY_INVALID', 'APP_SUPPORT_DIRECTORY_IO_ERROR']) {
    const report = normalizeDeviceKeyDiagnostic(rawReport([
      healthyChecks[0]!,
      { name: 'application-support', status: 'FAILED', code },
      { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_ABSENT' },
      { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_ABSENT' },
      { name: 'record-validation', status: 'OK', code: 'IDENTITY_UNINITIALIZED' },
      { name: 'keychain-lookup', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
      { name: 'key-inspection', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
    ]), 'startup');
    assert.equal(report.checks[1]?.status, 'FAILED');
    assert.equal(report.checks[1]?.code, code);
    assert.deepEqual(report.checks.slice(2).map(check => check.status), [
      'NOT_CHECKED', 'NOT_CHECKED', 'NOT_CHECKED', 'NOT_CHECKED', 'NOT_CHECKED',
    ]);
  }
});

test('an absent identity directory on a fresh installation is a valid uninitialized state', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport([
    { name: 'secure-enclave', status: 'OK', code: 'SECURE_ENCLAVE_AVAILABLE' },
    { name: 'application-support', status: 'OK', code: 'IDENTITY_STORAGE_DIRECTORY_ABSENT' },
    { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_ABSENT' },
    { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_ABSENT' },
    { name: 'record-validation', status: 'OK', code: 'IDENTITY_UNINITIALIZED' },
    { name: 'keychain-lookup', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
    { name: 'key-inspection', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
  ], 'uninitialized', 'IDENTITY_UNINITIALIZED'), 'login');

  assert.equal(report.nativeStatus, 'uninitialized');
  assert.deepEqual(report.checks.map(check => check.status), [
    'OK', 'OK', 'OK', 'OK', 'OK', 'NOT_APPLICABLE', 'NOT_APPLICABLE',
  ]);
  assert.equal(report.checks[1]?.code, 'IDENTITY_STORAGE_DIRECTORY_ABSENT');
});

test('Application Support creation failures retain fixed failure codes in normal identity reads', () => {
  const source = readFileSync('modules/device-key/ios/DeviceKeyModule.swift', 'utf8');
  const initStart = source.indexOf('init(readOnly:');
  const directoryCodeStart = source.indexOf('private static func directoryErrorCode');
  const directoryValidationStart = source.indexOf('private static func validateExistingDirectory');
  assert.notEqual(initStart, -1);
  assert.notEqual(directoryCodeStart, -1);
  assert.notEqual(directoryValidationStart, -1);
  const initializer = source.slice(initStart, directoryCodeStart);
  assert.match(initializer, /status: \.unavailable, code: Self\.directoryErrorCode\(error\)/);
  const classifier = source.slice(directoryCodeStart, directoryValidationStart);
  assert.match(classifier, /case \.notFound, \.notDirectory:[\s\S]*?\.appSupportDirectoryInvalid/);
  assert.match(classifier, /case \.accessDenied:[\s\S]*?\.appSupportDirectoryAccessDenied/);
  assert.match(classifier, /case \.io:[\s\S]*?\.appSupportDirectoryIOError/);
});

test('file reads distinguish absence, access denial, and generic I/O without leaking OS errors', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport([
    healthyChecks[0]!, healthyChecks[1]!,
    { name: 'identity-marker', status: 'FAILED', code: 'IDENTITY_MARKER_ACCESS_DENIED', error: 'secret path' },
    { name: 'identity-record', status: 'FAILED', code: 'IDENTITY_RECORD_IO_ERROR', error: 'private path' },
  ]), 'startup');
  assert.equal(report.checks[2]?.code, 'IDENTITY_MARKER_ACCESS_DENIED');
  assert.equal(report.checks[3]?.code, 'IDENTITY_RECORD_IO_ERROR');
  assert.ok(report.checks.slice(5).every(check => check.status === 'NOT_CHECKED'));
  assert.doesNotMatch(JSON.stringify(report), /secret path|private path|error/);
});

test('Keychain access and key attribute inspection have distinct fixed diagnostic codes', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport([
    healthyChecks[0]!, healthyChecks[1]!,
    { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_PRESENT' },
    { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_PRESENT' },
    { name: 'record-validation', status: 'OK', code: 'IDENTITY_RECORD_VALID' },
    { name: 'keychain-lookup', status: 'FAILED', code: 'KEYCHAIN_ACCESS_DENIED' },
    { name: 'key-inspection', status: 'NOT_CHECKED', code: 'DIAGNOSTIC_NOT_CHECKED' },
  ]), 'startup');
  assert.equal(report.checks[5]?.code, 'KEYCHAIN_ACCESS_DENIED');
  assert.equal(report.checks[6]?.status, 'NOT_CHECKED');

  const keyInspection = normalizeDeviceKeyDiagnostic(rawReport([
    ...healthyChecks.slice(0, 2),
    { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_PRESENT' },
    { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_PRESENT' },
    { name: 'record-validation', status: 'OK', code: 'IDENTITY_RECORD_VALID' },
    { name: 'keychain-lookup', status: 'OK', code: 'KEYCHAIN_KEY_FOUND' },
    { name: 'key-inspection', status: 'FAILED', code: 'DEVICE_KEY_ATTRIBUTES_UNAVAILABLE' },
  ]), 'startup');
  assert.equal(keyInspection.checks[6]?.code, 'DEVICE_KEY_ATTRIBUTES_UNAVAILABLE');
});

test('an independent Secure Enclave failure does not suppress safe file and Keychain checks', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport([
    { name: 'secure-enclave', status: 'FAILED', code: 'SECURE_ENCLAVE_UNAVAILABLE' },
    { name: 'application-support', status: 'OK', code: 'APP_SUPPORT_AVAILABLE' },
    { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_PRESENT' },
    { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_PRESENT' },
    { name: 'record-validation', status: 'OK', code: 'IDENTITY_RECORD_VALID' },
    { name: 'keychain-lookup', status: 'OK', code: 'KEYCHAIN_KEY_FOUND' },
    { name: 'key-inspection', status: 'OK', code: 'DEVICE_KEY_VALID' },
  ]), 'startup');

  assert.equal(report.checks[0]?.status, 'FAILED');
  assert.ok(report.checks.slice(1).every(check => check.status === 'OK'));
});

test('a corrupt identity record prevents dependent Keychain lookup and inspection', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport([
    { name: 'secure-enclave', status: 'OK', code: 'SECURE_ENCLAVE_AVAILABLE' },
    { name: 'application-support', status: 'OK', code: 'APP_SUPPORT_AVAILABLE' },
    { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_PRESENT' },
    { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_PRESENT' },
    { name: 'record-validation', status: 'FAILED', code: 'IDENTITY_RECORD_CORRUPT' },
    { name: 'keychain-lookup', status: 'OK', code: 'KEYCHAIN_KEY_FOUND' },
    { name: 'key-inspection', status: 'OK', code: 'DEVICE_KEY_VALID' },
  ]), 'startup');

  assert.equal(report.checks[4]?.status, 'FAILED');
  assert.deepEqual(report.checks.slice(5).map(check => check.status), ['NOT_CHECKED', 'NOT_CHECKED']);
});

test('a fresh uninitialized identity marks Keychain checks NOT_APPLICABLE', () => {
  const report = normalizeDeviceKeyDiagnostic(rawReport(), 'startup');
  assert.equal(report.checks[4]?.code, 'IDENTITY_UNINITIALIZED');
  assert.deepEqual(report.checks.slice(5).map(check => check.status), ['NOT_APPLICABLE', 'NOT_APPLICABLE']);
});

test('iOS native diagnosis reads checks in dependency order without key or storage mutations', () => {
  const source = readFileSync('modules/device-key/ios/DeviceKeyModule.swift', 'utf8');
  const start = source.indexOf('  static func diagnose()');
  assert.notEqual(start, -1, 'source is missing Store.diagnose()');
  const opening = source.indexOf('{', start);
  assert.notEqual(opening, -1, 'Store.diagnose() is missing its opening brace');
  let depth = 0, end = opening;
  for (; end < source.length; end++) {
    if (source[end] === '{') depth++;
    if (source[end] === '}' && --depth === 0) break;
  }
  assert.notEqual(end, source.length, 'Store.diagnose() is missing its closing brace');
  const body = source.slice(opening, end + 1);
  assert.match(source, /diagnosticsQueue\.sync\s*\{\s*Store\.diagnose\(\)\s*\}/);
  assertSourceOrder(body, 'Store(readOnly: true)', 'name: "application-support"');
  assertSourceOrder(body, 'SecureEnclave.isAvailable', 'name: "application-support"');
  assertSourceOrder(body, 'name: "application-support"', 'name: "identity-marker"');
  assertSourceOrder(body, 'name: "identity-marker"', 'name: "identity-record"');
  assertSourceOrder(body, 'name: "identity-record"', 'name: "record-validation"');
  assertSourceOrder(body, 'name: "record-validation"', 'name: "keychain-lookup"');
  assertSourceOrder(body, 'name: "keychain-lookup"', 'name: "key-inspection"');
  assert.doesNotMatch(body, /createInstallation|createDirectory|setResourceValues|\.write\(|generate\(|SecItemAdd|SecItemDelete|SecKeyCreateSignature/);
  assert.match(source, /\.identityStorageDirectoryAccessible : \.identityStorageDirectoryAbsent/);
  assert.match(source, /contentsOfDirectory\(atPath: folder\.path\)/);
  assert.match(source, /case \.notFound:\s*return false/);
  assert.match(source, /guard store\.directoryPresent else/);
  assert.match(readFileSync('modules/device-key/ios/DeviceProof.swift', 'utf8'), /IDENTITY_STORAGE_DIRECTORY_ABSENT/);
  const initializerStart = source.indexOf('init(readOnly:');
  const initializerEnd = source.indexOf('private static func directoryErrorCode', initializerStart);
  assertSourceOrder(source.slice(initializerStart, initializerEnd), 'validateExistingDirectory(folder)', 'file = folder.appendingPathComponent');
  const directoryCheck = source.slice(source.indexOf('private static func validateExistingDirectory'), source.indexOf('private func readBytes'));
  assert.doesNotMatch(directoryCheck, /createDirectory|setResourceValues|\.write\(|SecItemAdd|SecItemDelete|SecKeyCreateSignature/);
});

test('diagnostic order assertions reject a missing expected marker', () => {
  assert.throws(() => assertSourceOrder('later marker only', 'missing marker', 'later marker only'), /missing earlier marker/);
  assert.throws(() => assertSourceOrder('earlier marker only', 'earlier marker only', 'missing marker'), /missing later marker/);
});

test('startup and sign-in diagnostic screens show the fixed native status and code', () => {
  for (const path of ['app/_layout.tsx', 'app/sign-in.tsx']) {
    const source = readFileSync(path, 'utf8');
    assert.match(source, /nativeStatus/);
    assert.match(source, /nativeCode/);
  }
});

test('missing, malformed, or secret native fields become fixed NOT_CHECKED diagnostics', () => {
  const report = normalizeDeviceKeyDiagnostic({
    status: 'unknown-secret-status', reason: 'token=secret', checks: [
      { name: 'application-support', status: 'FAILED', code: 'raw-path=C:/private' },
      { name: 'identity-record', status: 'FAILED', code: 'private error' },
    ],
    installationId: 'private-id',
  }, 'login');

  assert.equal(report.phase, 'login');
  assert.equal(report.nativeStatus, 'unavailable');
  assert.equal(report.nativeCode, 'NATIVE_DIAGNOSTIC_UNCLASSIFIED');
  assert.equal(report.checks[0]?.status, 'NOT_CHECKED');
  assert.equal(report.checks[1]?.status, 'FAILED');
  assert.ok(report.checks.slice(2).every(check => check.status === 'NOT_CHECKED'));
  assert.doesNotMatch(JSON.stringify(report), /secret|private|raw-path|unknown/);
});

test('getIdentity preserves key-loss, corrupt, and unavailable statuses for the UI report', async () => {
  const diagnosis: DeviceKeyDiagnosticReport = normalizeDeviceKeyDiagnostic(rawReport([
    healthyChecks[0]!, healthyChecks[1]!,
    { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_PRESENT' },
    { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_PRESENT' },
    { name: 'record-validation', status: 'OK', code: 'IDENTITY_RECORD_VALID' },
    { name: 'keychain-lookup', status: 'FAILED', code: 'KEYCHAIN_KEY_NOT_FOUND' },
  ]), 'startup');
  let nativeStatus = 'key-loss';
  let nativeReason = 'KEYCHAIN_KEY_NOT_FOUND';
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'ios' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => ({ status: nativeStatus, reason: nativeReason }),
      createInstallation: async () => assert.fail('diagnostic failure must never create a key'),
      signDeviceProof: async () => assert.fail('diagnostic failure must never sign'),
      diagnoseIdentity: async () => ({
        status: nativeStatus, reason: nativeReason,
        checks: diagnosis.checks,
      }),
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true, fetch: async () => assert.fail('no network diagnostic') });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  for (const [status, reason, create, phase] of [
    ['key-loss', 'KEYCHAIN_KEY_NOT_FOUND', false, 'startup'],
    ['corrupt', 'IDENTITY_RECORD_CORRUPT', false, 'login'],
    ['unavailable', 'KEYCHAIN_SEARCH_FAILED', true, 'login'],
  ] as const) {
    nativeStatus = status;
    nativeReason = reason;
    await assert.rejects(api.identity(create, phase), error => {
      assert.equal(getStartupDiagnosticCode(error), 'DEVICE_KEY_UNAVAILABLE');
      assert.equal(getStartupDiagnosticReport(error)?.phase, phase);
      assert.equal(getStartupDiagnosticReport(error)?.nativeStatus, status);
      assert.equal(getStartupDiagnosticReport(error)?.nativeCode, reason);
      assert.equal(getStartupDiagnosticReport(error)?.checks[5]?.code, 'KEYCHAIN_KEY_NOT_FOUND');
      return true;
    });
  }
});

test('the original native failure reason survives a later diagnostic with different results', async () => {
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'ios' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => ({ status: 'unavailable', reason: 'IDENTITY_RECORD_IO_ERROR' }),
      createInstallation: async () => assert.fail('diagnostic failure must never create a key'),
      signDeviceProof: async () => assert.fail('diagnostic failure must never sign'),
      diagnoseIdentity: async () => ({
        status: 'ready', reason: 'DEVICE_KEY_VALID',
        checks: healthyChecks,
      }),
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  await assert.rejects(api.identity(false, 'startup'), error => {
    const report = getStartupDiagnosticReport(error);
    assert.equal(getStartupDiagnosticCode(error), 'DEVICE_KEY_UNAVAILABLE');
    assert.equal(report?.nativeStatus, 'unavailable');
    assert.equal(report?.nativeCode, 'IDENTITY_RECORD_IO_ERROR');
    assert.equal(report?.checks[4]?.status, 'OK');
    assert.equal(report?.checks[4]?.code, 'IDENTITY_UNINITIALIZED');
    return true;
  });
});

test('iOS unsupported identity collects diagnostics while preserving signed-out and login fail-closed behavior', async () => {
  let diagnosticCalls = 0;
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
      getDeviceKeyDiagnosticReport?(): DeviceKeyDiagnosticReport | undefined;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'ios' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => ({ status: 'unsupported', reason: 'SECURE_ENCLAVE_UNAVAILABLE' }),
      createInstallation: async () => assert.fail('unsupported hardware must not attempt key creation'),
      signDeviceProof: async () => assert.fail('diagnostics must never sign'),
      diagnoseIdentity: async () => {
        diagnosticCalls++;
        return {
          status: 'unsupported', reason: 'SECURE_ENCLAVE_UNAVAILABLE', checks: [
            { name: 'secure-enclave', status: 'FAILED', code: 'SECURE_ENCLAVE_UNAVAILABLE' },
            { name: 'application-support', status: 'OK', code: 'IDENTITY_STORAGE_DIRECTORY_ABSENT' },
            { name: 'identity-marker', status: 'OK', code: 'IDENTITY_MARKER_ABSENT' },
            { name: 'identity-record', status: 'OK', code: 'IDENTITY_RECORD_ABSENT' },
            { name: 'record-validation', status: 'OK', code: 'IDENTITY_UNINITIALIZED' },
            { name: 'keychain-lookup', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
            { name: 'key-inspection', status: 'NOT_APPLICABLE', code: 'DIAGNOSTIC_NOT_APPLICABLE' },
          ],
        };
      },
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  assert.equal(await api.identity(false, 'startup'), null, 'existing signed-out decision remains unchanged');
  assert.equal(diagnosticCalls, 1);
  assert.equal(api.getDeviceKeyDiagnosticReport?.()?.phase, 'startup');
  assert.equal(api.getDeviceKeyDiagnosticReport?.()?.checks[0]?.status, 'FAILED');
  assert.equal(api.getDeviceKeyDiagnosticReport?.()?.nativeCode, 'SECURE_ENCLAVE_UNAVAILABLE');
  assert.equal(api.getDeviceKeyDiagnosticReport?.()?.checks[1]?.code, 'IDENTITY_STORAGE_DIRECTORY_ABSENT');
  assert.equal(api.getDeviceKeyDiagnosticReport?.()?.checks[1]?.status, 'OK');

  await assert.rejects(api.identity(true, 'login'), error => {
    assert.equal(getStartupDiagnosticCode(error), 'DEVICE_KEY_UNAVAILABLE');
    assert.equal(getStartupDiagnosticReport(error)?.phase, 'login');
    assert.equal(getStartupDiagnosticReport(error)?.checks[0]?.code, 'SECURE_ENCLAVE_UNAVAILABLE');
    return true;
  });
  assert.equal(diagnosticCalls, 2);
});

test('login identity(true) reports create-stage failure without exposing its native reason', async () => {
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'ios' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => ({ status: 'uninitialized' }),
      createInstallation: async () => ({ status: 'unavailable', reason: 'APP_SUPPORT_UNAVAILABLE' }),
      signDeviceProof: async () => assert.fail('diagnostics must not sign'),
      diagnoseIdentity: async () => ({
        status: 'unavailable', reason: 'APP_SUPPORT_UNAVAILABLE', checks: [
          { name: 'secure-enclave', status: 'OK', code: 'SECURE_ENCLAVE_AVAILABLE' },
          { name: 'application-support', status: 'FAILED', code: 'APP_SUPPORT_UNAVAILABLE' },
        ],
      }),
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  await assert.rejects(api.identity(true, 'login'), error => {
    const report = getStartupDiagnosticReport(error);
    assert.equal(getStartupDiagnosticCode(error), 'DEVICE_KEY_UNAVAILABLE');
    assert.equal(report?.phase, 'login');
    assert.equal(report?.nativeStatus, 'unavailable');
    assert.equal(report?.checks[1]?.code, 'APP_SUPPORT_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(report), /APP_SUPPORT_UNAVAILABLE.*(secret|path)/);
    return true;
  });
});

test('diagnostic failure retains the original fixed auth failure and hides the thrown detail', async () => {
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'ios' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => ({ status: 'key-loss', reason: 'KEYCHAIN_KEY_NOT_FOUND' }),
      createInstallation: async () => assert.fail('diagnostic failures must never create keys'),
      signDeviceProof: async () => assert.fail('diagnostic failures must never sign'),
      diagnoseIdentity: async () => { throw new Error('private path and token=secret'); },
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  await assert.rejects(api.identity(false, 'startup'), error => {
    assert.equal(getStartupDiagnosticCode(error), 'DEVICE_KEY_UNAVAILABLE');
    assert.equal((error as Error).message, 'Managed device key unavailable');
    assert.equal(getStartupDiagnosticReport(error)?.nativeStatus, 'key-loss');
    assert.ok(getStartupDiagnosticReport(error)?.checks.every(check => check.status === 'NOT_CHECKED'));
    assert.doesNotMatch(JSON.stringify(getStartupDiagnosticReport(error)), /private|secret|token/);
    return true;
  });
});

test('native bridge exceptions are replaced with a fixed diagnostic error message', async () => {
  let createFails = false;
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'ios' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => {
        if (createFails) return { status: 'uninitialized' };
        throw new Error('secret path /private/token=raw');
      },
      createInstallation: async () => { throw new Error('create bridge leaked secret'); },
      signDeviceProof: async () => assert.fail('diagnostics must never sign'),
      diagnoseIdentity: async () => { throw new Error('second secret'); },
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  await assert.rejects(api.identity(false, 'startup'), error => {
    assert.equal(getStartupDiagnosticCode(error), 'NATIVE_DEVICE_ID_READ_FAILED');
    assert.equal((error as Error).message, 'Secure device identity could not be checked.');
    assert.equal(getStartupDiagnosticReport(error)?.phase, 'startup');
    assert.doesNotMatch((error as Error).message, /private|token|raw|secret/);
    return true;
  });

  createFails = true;
  await assert.rejects(api.identity(true, 'login'), error => {
    assert.equal(getStartupDiagnosticCode(error), 'NATIVE_DEVICE_ID_READ_FAILED');
    assert.equal((error as Error).message, 'Secure device identity could not be checked.');
    assert.equal(getStartupDiagnosticReport(error)?.phase, 'login');
    assert.doesNotMatch((error as Error).message, /create bridge leaked secret/);
    return true;
  });
});

test('authentication labels its preflight identity read as login rather than startup', async () => {
  const phases: string[] = [];
  const flowModule = loadSource<{
    createLogoutFlow(input: Record<string, unknown>): { authenticate<T>(operation: () => Promise<T>): Promise<T> };
  }>('lib/logout-flow.ts', {
    './session-identity': { jwtSessionId: () => 'session-id' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
  });
  const flow = flowModule.createLogoutFlow({
    storage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
    prefix: 'test', session: async () => null,
    managed: {
      availability: async (phase: string) => { phases.push(phase); return 'ready'; },
      prepareAuthentication: async () => {},
    },
  });

  assert.equal(await flow.authenticate(async () => 'signed-in'), 'signed-in');
  assert.deepEqual(phases, ['login']);
});

test('Android keeps its existing identity result and marks iOS-only subchecks NOT_APPLICABLE', async () => {
  let nativeDiagnostics = 0;
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'android' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => ({ status: 'key-loss', reason: 'KEYCHAIN_KEY_NOT_FOUND' }),
      createInstallation: async () => assert.fail('must not create a replacement key'),
      signDeviceProof: async () => assert.fail('must not sign during diagnosis'),
      diagnoseIdentity: async () => { nativeDiagnostics++; return null; },
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  await assert.rejects(api.identity(false, 'startup'), error => {
    const report = getStartupDiagnosticReport(error);
    assert.equal(report?.checks.length, 7);
    assert.ok(report?.checks.every(check => check.status === 'NOT_APPLICABLE'));
    return true;
  });
  assert.equal(nativeDiagnostics, 0);
});

test('Android unsupported identity does not invoke iOS diagnostics or change its signed-out result', async () => {
  let nativeDiagnostics = 0;
  const apiModule = loadSource<{
    createDeviceRecoveryApi(api: string, auth: string, environment: string): {
      identity(create: boolean, phase?: 'startup' | 'login'): Promise<string | null>;
    };
  }>('lib/device-recovery-api.ts', {
    'expo-modules-core': { uuid: { v4: () => '11111111-1111-4111-8111-111111111111' } },
    'react-native': { Platform: { OS: 'android' } },
    './session-identity': { jwtSessionId: () => 'session' },
    './startup-diagnostics': await import('../lib/startup-diagnostics'),
    '../modules/device-key': {
      supportsLogoutRecoverySigning: () => true,
      getIdentity: async () => ({ status: 'unsupported' }),
      createInstallation: async () => assert.fail('unsupported Android must not create a key'),
      signDeviceProof: async () => assert.fail('Android should not enter iOS diagnostic path'),
      diagnoseIdentity: async () => { nativeDiagnostics++; return null; },
    },
  }, { URL, AbortController, setTimeout, clearTimeout, __DEV__: true });
  const api = apiModule.createDeviceRecoveryApi('https://api.example.test', 'https://auth.example.test', 'production');

  assert.equal(await api.identity(false, 'startup'), null);
  assert.equal(await api.identity(true, 'login'), null);
  assert.equal(nativeDiagnostics, 0);
});
