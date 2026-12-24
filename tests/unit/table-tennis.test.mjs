// 桌球：平台登記的樁檔測試（docs/PLATFORM.md R4）。之後這個運動的單元測試都放 tests/unit/table-tennis*.test.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../js/sports/table-tennis/manifest.js';
import { validateManifest, getSport } from '../../js/app/platform/registry.js';

test('table-tennis：manifest 通過 validateManifest，並登記在登記表裡', () => {
  assert.deepEqual(validateManifest(manifest), []);
  assert.equal(manifest.id, 'table-tennis');
  assert.equal(getSport('table-tennis'), manifest);
});
