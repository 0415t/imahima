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

const codes = new Set<string>(STARTUP_DIAGNOSTIC_CODES);
const diagnostics = new WeakMap<object, StartupDiagnosticCode>();

export function tagStartupDiagnostic(error: unknown, code: StartupDiagnosticCode): Error {
    const isErrorLike = error instanceof Error || (typeof error === 'object' && error !== null
        && typeof (error as { message?: unknown }).message === 'string');
    const tagged = isErrorLike ? error as Error : new Error('Startup operation failed');
    diagnostics.set(tagged, code);
    return tagged;
}

export function getStartupDiagnosticCode(error: unknown): StartupDiagnosticCode | undefined {
    if ((typeof error !== 'object' || error === null) && typeof error !== 'function') return undefined;
    const code = diagnostics.get(error as object);
    return code && codes.has(code) ? code : undefined;
}
