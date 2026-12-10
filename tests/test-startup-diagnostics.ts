import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getStartupDiagnosticCode, tagStartupDiagnostic } from '../lib/startup-diagnostics';

test('tagging preserves the original error while exposing only a fixed diagnostic code', () => {
    const error = new Error('access_token=secret user@example.test');
    const tagged = tagStartupDiagnostic(error, 'RECOVERY_API_REQUEST_FAILED');
    assert.equal(tagged, error);
    assert.equal(tagged.message, 'access_token=secret user@example.test');
    assert.equal(getStartupDiagnosticCode(tagged), 'RECOVERY_API_REQUEST_FAILED');
});

test('unknown errors map to the fixed unclassified code without reflecting their message', () => {
    const error = new Error('refresh_token=secret user@example.test');
    assert.equal(getStartupDiagnosticCode(error), undefined);
    assert.equal(getStartupDiagnosticCode(tagStartupDiagnostic('private detail', 'NATIVE_DEVICE_ID_READ_FAILED')),
        'NATIVE_DEVICE_ID_READ_FAILED');
});