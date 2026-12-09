import assert from 'node:assert/strict';
import test from 'node:test';

import { formatRemaining, isEffectivelyFree } from '../lib/home-state';

test('availability treats elapsed deadlines as off and null deadlines as unlimited', () => {
  assert.equal(isEffectivelyFree(true, null, 1000), true);
  assert.equal(isEffectivelyFree(true, '1970-01-01T00:00:02.000Z', 1000), true);
  assert.equal(isEffectivelyFree(true, '1970-01-01T00:00:01.000Z', 1000), false);
  assert.equal(isEffectivelyFree(false, null, 0), false);
});


test('remaining-time display is bounded and readable', () => {
  assert.equal(formatRemaining('1970-01-01T01:01:01.000Z', 0), '1時間2分');
  assert.equal(formatRemaining('1970-01-01T00:00:59.000Z', 0), '1分');
  assert.equal(formatRemaining(null, 0), '設定なし');
  assert.equal(formatRemaining('invalid', 0), '設定なし');
  assert.equal(formatRemaining('1970-01-01T00:00:00.000Z', 1000), '終了しました');
});
