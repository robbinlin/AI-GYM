// 短跑起跑：平台登記的樁檔測試（docs/PLATFORM.md R4）。之後這個運動的單元測試都放 tests/unit/sprint*.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/sprint/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';

test('sprint：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'sprint');
  assert.equal(getSport('sprint'), manifest);
});
