// 跆拳道：平台登記的樁檔測試（docs/PLATFORM.md R4）。之後這個運動的單元測試都放 tests/unit/taekwondo*.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/taekwondo/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';

test('taekwondo：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'taekwondo');
  assert.equal(getSport('taekwondo'), manifest);
});
