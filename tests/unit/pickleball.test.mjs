// 匹克球：平台登記的樁檔測試（docs/PLATFORM.md R4）。之後這個運動的單元測試都放 tests/unit/pickleball*.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/pickleball/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';

test('pickleball：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'pickleball');
  assert.equal(getSport('pickleball'), manifest);
});
