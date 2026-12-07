import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAuthForm } from '../lib/auth-form-validation';

const empty = { displayName: '', email: '', password: '', passwordConfirmation: '' };

test('sign in requires a well-formed email and password', () => {
  assert.match(validateAuthForm('sign-in', { ...empty, email: 'bad', password: 'x' }) ?? '', /メールアドレス/);
  assert.match(validateAuthForm('sign-in', { ...empty, email: 'a@example.com' }) ?? '', /パスワード/);
  assert.equal(validateAuthForm('sign-in', { ...empty, email: 'a@example.com', password: 'x' }), null);
});

test('sign up requires a normalized 1–30 code point name and matching 8+ character passwords', () => {
  assert.match(validateAuthForm('sign-up', { ...empty, email: 'a@example.com', password: 'password', passwordConfirmation: 'password' }) ?? '', /表示名/);
  assert.match(validateAuthForm('sign-up', { ...empty, displayName: '😀'.repeat(31), email: 'a@example.com', password: 'password', passwordConfirmation: 'password' }) ?? '', /表示名/);
  assert.equal(validateAuthForm('sign-up', { ...empty, displayName: '😀'.repeat(30), email: 'a@example.com', password: 'password', passwordConfirmation: 'password' }), null);
  assert.match(validateAuthForm('sign-up', { ...empty, displayName: '太郎', email: 'a@example.com', password: 'short', passwordConfirmation: 'short' }) ?? '', /8/);
  assert.match(validateAuthForm('sign-up', { ...empty, displayName: '太郎', email: 'a@example.com', password: 'password', passwordConfirmation: 'different' }) ?? '', /一致/);
  assert.equal(validateAuthForm('sign-up', { ...empty, displayName: '太郎', email: 'a@example.com', password: 'password', passwordConfirmation: 'password' }), null);
});
