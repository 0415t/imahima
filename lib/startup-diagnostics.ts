export const STARTUP_DIAGNOSTIC_CODES = [
    'AUTH_SESSION_READ_FAILED',
    'MANAGED_RECORD_READ_FAILED',
    'MANAGED_STATE_INVALID',
    'NATIVE_DEVICE_ID_READ_FAILED',
    'NATIVE_DEVICE_ID_INVALID',
    'DEVICE_KEY_UNAVAILABLE',
    'RECOVERY_API_CONFIGURATION_INVALID',
    'RECOVERY_API_REQUEST_FAILED',
    'STARTUP_FAILURE_UNCLASSIFIED',
] as const;

export type StartupDiagnosticCode = typeof STARTUP_DIAGNOSTIC_CODES[number];

export const DEVICE_KEY_DIAGNOSTIC_CHECKS = [
    'secure-enclave', 'application-support', 'identity-marker', 'identity-record',
    'record-validation', 'keychain-lookup', 'key-inspection',
] as const;

export type DeviceKeyDiagnosticCheckName = typeof DEVICE_KEY_DIAGNOSTIC_CHECKS[number];
export type DeviceKeyDiagnosticStatus = 'OK' | 'FAILED' | 'NOT_CHECKED' | 'NOT_APPLICABLE';
export type DeviceKeyDiagnosticPhase = 'startup' | 'login' | 'session' | 'logout';
export type DeviceKeyDiagnosticCheck = {
    name: DeviceKeyDiagnosticCheckName;
    status: DeviceKeyDiagnosticStatus;
    code: string;
};
export type DeviceKeyDiagnosticReport = {
    phase: DeviceKeyDiagnosticPhase;
    nativeStatus: 'ready' | 'unsupported' | 'unavailable' | 'uninitialized' | 'initializing' | 'key-loss' | 'corrupt' | 'invalid-request';
    nativeCode: string;
    checks: DeviceKeyDiagnosticCheck[];
};

const diagnosticStatuses = new Set<DeviceKeyDiagnosticStatus>(['OK', 'FAILED', 'NOT_CHECKED', 'NOT_APPLICABLE']);
const nativeStatuses = new Set<DeviceKeyDiagnosticReport['nativeStatus']>([
    'ready', 'unsupported', 'unavailable', 'uninitialized', 'initializing', 'key-loss', 'corrupt', 'invalid-request',
]);
const diagnosticCodes = new Set([
    'SECURE_ENCLAVE_AVAILABLE', 'SECURE_ENCLAVE_UNAVAILABLE',
    'APP_SUPPORT_AVAILABLE', 'APP_SUPPORT_UNAVAILABLE', 'IDENTITY_STORAGE_DIRECTORY_ACCESSIBLE',
    'IDENTITY_STORAGE_DIRECTORY_ABSENT', 'APP_SUPPORT_DIRECTORY_ACCESS_DENIED',
    'APP_SUPPORT_DIRECTORY_INVALID', 'APP_SUPPORT_DIRECTORY_IO_ERROR',
    'IDENTITY_MARKER_PRESENT', 'IDENTITY_MARKER_ABSENT', 'IDENTITY_MARKER_READ_FAILED',
    'IDENTITY_MARKER_ACCESS_DENIED', 'IDENTITY_MARKER_PARENT_INVALID', 'IDENTITY_MARKER_IO_ERROR',
    'IDENTITY_MARKER_WRITE_FAILED', 'IDENTITY_MARKER_READBACK_MISMATCH',
    'IDENTITY_RECORD_PRESENT', 'IDENTITY_RECORD_ABSENT', 'IDENTITY_RECORD_READ_FAILED',
    'IDENTITY_RECORD_ACCESS_DENIED', 'IDENTITY_RECORD_PARENT_INVALID', 'IDENTITY_RECORD_IO_ERROR',
    'IDENTITY_RECORD_WRITE_FAILED', 'IDENTITY_RECORD_READBACK_MISMATCH',
    'IDENTITY_RECORD_VALID', 'IDENTITY_RECORD_CORRUPT', 'IDENTITY_UNINITIALIZED',
    'KEYCHAIN_KEY_FOUND', 'KEYCHAIN_KEY_NOT_FOUND', 'KEYCHAIN_SEARCH_FAILED',
    'KEYCHAIN_ACCESS_DENIED', 'KEYCHAIN_UNAVAILABLE',
    'DEVICE_KEY_VALID', 'DEVICE_KEY_CORRUPT', 'DEVICE_KEY_TYPE_UNSUPPORTED', 'DEVICE_KEY_ATTRIBUTES_UNAVAILABLE', 'DEVICE_KEY_UNAVAILABLE',
    'SECURE_ENCLAVE_KEY_CREATE_FAILED', 'SECURE_ENCLAVE_SIGNATURE_FAILED',
    'DIAGNOSTIC_NOT_CHECKED', 'DIAGNOSTIC_NOT_APPLICABLE', 'NATIVE_DIAGNOSTIC_UNCLASSIFIED',
    'NATIVE_STATUS_KEY_LOSS', 'NATIVE_STATUS_CORRUPT', 'NATIVE_STATUS_UNAVAILABLE',
]);
const diagnosticCheckNames = new Set<string>(DEVICE_KEY_DIAGNOSTIC_CHECKS);
const diagnosticReports = new WeakMap<object, DeviceKeyDiagnosticReport>();

function fixedDiagnosticCode(value: unknown) {
    return typeof value === 'string' && diagnosticCodes.has(value) ? value : 'DIAGNOSTIC_NOT_CHECKED';
}

export function normalizeDeviceKeyDiagnostic(raw: unknown, phase: DeviceKeyDiagnosticPhase): DeviceKeyDiagnosticReport {
    const value = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {};
    const validStatus = nativeStatuses.has(value.status as DeviceKeyDiagnosticReport['nativeStatus']);
    const status = validStatus
        ? value.status as DeviceKeyDiagnosticReport['nativeStatus'] : 'unavailable';
    const reason = fixedDiagnosticCode(value.reason);
    const rawChecks = Array.isArray(value.checks) ? value.checks : [];
    const byName = new Map<string, Record<string, unknown>>();
    for (const candidate of rawChecks) {
        if (typeof candidate !== 'object' || candidate === null) continue;
        const check = candidate as Record<string, unknown>;
        if (typeof check.name === 'string' && diagnosticCheckNames.has(check.name)) byName.set(check.name, check);
    }
    const checks = DEVICE_KEY_DIAGNOSTIC_CHECKS.map(name => {
        const input = byName.get(name);
        const checkStatus = input && diagnosticStatuses.has(input.status as DeviceKeyDiagnosticStatus)
            ? input.status as DeviceKeyDiagnosticStatus : 'NOT_CHECKED';
        return { name, status: checkStatus, code: fixedDiagnosticCode(input?.code) };
    });

    const setNotChecked = (name: DeviceKeyDiagnosticCheckName) => {
        const check = checks.find(item => item.name === name)!;
        check.status = 'NOT_CHECKED';
        check.code = 'DIAGNOSTIC_NOT_CHECKED';
    };
    const setNotApplicable = (name: DeviceKeyDiagnosticCheckName) => {
        const check = checks.find(item => item.name === name)!;
        check.status = 'NOT_APPLICABLE';
        check.code = 'DIAGNOSTIC_NOT_APPLICABLE';
    };
    if (!checks.every(check => check.status === 'NOT_APPLICABLE')) {
        const applicationSupport = checks[1]!;
        if (applicationSupport.status !== 'OK') {
            for (const name of DEVICE_KEY_DIAGNOSTIC_CHECKS.slice(2)) setNotChecked(name);
        } else {
            const readsAvailable = checks[2]!.status === 'OK' && checks[3]!.status === 'OK';
            if (!readsAvailable) {
                for (const name of DEVICE_KEY_DIAGNOSTIC_CHECKS.slice(4)) setNotChecked(name);
            } else if (checks[4]!.code === 'IDENTITY_UNINITIALIZED'
                || (checks[2]!.code === 'IDENTITY_MARKER_ABSENT' && checks[3]!.code === 'IDENTITY_RECORD_ABSENT')) {
                setNotApplicable('keychain-lookup');
                setNotApplicable('key-inspection');
            } else if (checks[4]!.status !== 'OK') {
                setNotChecked('keychain-lookup');
                setNotChecked('key-inspection');
            } else if (checks[5]!.status !== 'OK' || checks[5]!.code !== 'KEYCHAIN_KEY_FOUND') {
                setNotChecked('key-inspection');
            }
        }
    }

    return {
        phase,
        nativeStatus: status,
        nativeCode: !validStatus ? 'NATIVE_DIAGNOSTIC_UNCLASSIFIED' : reason === 'DIAGNOSTIC_NOT_CHECKED'
            ? status === 'key-loss' ? 'NATIVE_STATUS_KEY_LOSS'
                : status === 'corrupt' ? 'NATIVE_STATUS_CORRUPT'
                    : status === 'unavailable' ? 'NATIVE_STATUS_UNAVAILABLE' : 'NATIVE_DIAGNOSTIC_UNCLASSIFIED'
            : reason,
        checks,
    };
}

const codes = new Set<string>(STARTUP_DIAGNOSTIC_CODES);
const diagnostics = new WeakMap<object, StartupDiagnosticCode>();

export function tagStartupDiagnostic(error: unknown, code: StartupDiagnosticCode, report?: DeviceKeyDiagnosticReport): Error {
    const isErrorLike = error instanceof Error || (typeof error === 'object' && error !== null
        && typeof (error as { message?: unknown }).message === 'string');
    const tagged = isErrorLike ? error as Error : new Error('Startup operation failed');
    diagnostics.set(tagged, code);
    if (report) diagnosticReports.set(tagged, report);
    return tagged;
}

export function getStartupDiagnosticReport(error: unknown): DeviceKeyDiagnosticReport | undefined {
    if ((typeof error !== 'object' || error === null) && typeof error !== 'function') return undefined;
    return diagnosticReports.get(error as object);
}

export function getStartupDiagnosticCode(error: unknown): StartupDiagnosticCode | undefined {
    if ((typeof error !== 'object' || error === null) && typeof error !== 'function') return undefined;
    const code = diagnostics.get(error as object);
    return code && codes.has(code) ? code : undefined;
}
