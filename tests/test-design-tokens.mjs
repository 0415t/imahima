import assert from 'node:assert/strict';
import test from 'node:test';

import { DesignTokens } from '../constants/design-tokens.ts';

test('design tokens match the Figma UI kit palette and geometry', () => {
  assert.deepEqual(DesignTokens.colors, {
    primary: '#16775a',
    secondary: '#e3f5e9',
    text: '#203d36',
    muted: '#6b7c76',
    border: '#dfe7df',
    dangerBackground: '#fff0ee',
    danger: '#b84949',
    surface: '#ffffff',
  });
  assert.equal(DesignTokens.spacing.unit, 8);
  assert.equal(DesignTokens.radii.button, 16);
  assert.equal(DesignTokens.sizes.buttonHeight, 52);
  assert.equal(DesignTokens.sizes.inputHeight, 54);
  assert.equal(DesignTokens.sizes.switchWidth, 48);
  assert.equal(DesignTokens.sizes.switchHeight, 28);
});
