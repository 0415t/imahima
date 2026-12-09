import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalizeDisplayName } from '../lib/display-name';
import { loadSource } from './helpers/load-source';

const cases = JSON.parse(readFileSync('tests/fixtures/display-name-cases.json', 'utf8')) as [string, unknown, string | null][];
for (const [name, input, expected] of cases) {
    test(`display name: ${name}`, () => {
        if (expected === null) assert.throws(() => normalizeDisplayName(input));
        else assert.equal(normalizeDisplayName(input), expected);
    });
}

test('normalizes very long leading and trailing whitespace without changing the value', () => {
    const implementation = readFileSync(new URL('../lib/display-name.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(implementation, /points\.shift\(/, 'leading trim must not repeatedly shift a code-point array');
    const padding = ' '.repeat(100_000);
    assert.equal(normalizeDisplayName(`${padding}A${padding}`), 'A');
});

function authFixture(reject = false, databaseError = false, session: unknown = null) {
    const calls: unknown[] = [];
    const auth = loadSource<{ signUpUser(email: string, password: string, name?: string): Promise<{ user: unknown; session: unknown; error: Error | null }> }>('lib/auth.ts', {
    './display-name': { normalizeDisplayName },
        './logout': { logoutFlow: { async authenticate(operation: () => Promise<unknown>) {
            calls.push('authenticate');
            if (reject) throw new Error('logout-pending');
            return operation();
        } } },
        './supabase': { supabase: { auth: { async signUp(input: unknown) {
            calls.push(input);
            return { data: { user: databaseError ? null : { id: 'user' }, session }, error: databaseError ? new Error('Database error saving new user') : null };
        } } } },
    });
    return { auth, calls };
}

test('signup sends normalized metadata inside the existing authentication guard', async () => {
    const { auth, calls } = authFixture();
    assert.equal((await auth.signUpUser('a@example.test', 'password', '　太郎 ')).error, null);
    assert.equal(JSON.stringify(calls), JSON.stringify(['authenticate', {
        email: 'a@example.test', password: 'password', options: { data: { username: '太郎' } },
    }]));
});

test('signup returns its session so the UI can distinguish confirmed and email-pending accounts', async () => {
    const session = { access_token: 'session-token' };
    const auth = authFixture(false, false, session).auth;
    assert.equal((await auth.signUpUser('a@example.test', 'password', '太郎')).session, session);
    assert.equal((await auth.signUpUser('b@example.test', 'password', '花子')).session, session);
});

test('invalid and legacy missing names cause no authentication or HTTP operation', async () => {
    const { auth, calls } = authFixture();
    assert.ok((await auth.signUpUser('a', 'b')).error);
    assert.ok((await auth.signUpUser('a', 'b', '　')).error);
    assert.deepEqual(calls, []);
});

test('pending logout blocks signup, and DB errors remain failures', async () => {
    const blocked = authFixture(true);
    assert.ok((await blocked.auth.signUpUser('a', 'b', '太郎')).error);
    assert.deepEqual(blocked.calls, ['authenticate']);
    const failed = authFixture(false, true);
    const result = await failed.auth.signUpUser('a', 'b', '太郎');
    assert.equal(result.user, null);
    assert.ok(result.error);
});
