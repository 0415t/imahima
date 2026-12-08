import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeGroupName, normalizeInviteCode } from '../lib/group-form-validation';

test('group names are trimmed and bounded by Unicode code points', () => {
  assert.equal(normalizeGroupName('  友達  '), '友達');
  assert.equal(normalizeGroupName('😀'.repeat(30)), '😀'.repeat(30));
  assert.throws(() => normalizeGroupName('😀'.repeat(31)));
  assert.throws(() => normalizeGroupName('   '));
  assert.throws(() => normalizeGroupName('bad\0name'));
  assert.throws(() => normalizeGroupName('\ud800'));
});

test('invite codes preserve case and accept only 6 to 64 ASCII alphanumerics', () => {
  assert.equal(normalizeInviteCode(' Ab12Cd '), 'Ab12Cd');
  assert.throws(() => normalizeInviteCode('short'));
  assert.throws(() => normalizeInviteCode('a'.repeat(65)));
  assert.throws(() => normalizeInviteCode('AB_123'));
});
