// 匹克球與軟式網球共用的標記核心與介面：平台還沒搬到 shared 之前，兩份必須逐字相同（docs/pickleball/PLATFORM_REQUESTS.md）。
// 樣式檔只差前綴（pickleball ↔ soft-tennis），開頭的註解除外。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const body = (css) => css.replace(/^\/\*[\s\S]*?\*\/\s*/, '');

test('標記核心 kit.js：匹克球與軟式網球兩份逐字相同', () => {
  assert.equal(read('js/sports/soft-tennis/kit.js'), read('js/sports/pickleball/kit.js'));
});
test('標記介面 tagui.js：匹克球與軟式網球兩份逐字相同', () => {
  assert.equal(read('js/app/soft-tennis-tagui.js'), read('js/app/pickleball-tagui.js'));
});
test('樣式：兩份只差前綴', () => {
  assert.equal(body(read('css/soft-tennis.css')), body(read('css/pickleball.css')).replace(/pickleball/g, 'soft-tennis'));
});

test('介面的復原用的是有單元測試的 createUndo（不是另外寫一份）', () => {
  assert.match(read('js/app/pickleball-tagui.js'), /C\.createUndo\(C\.UNDO_LIMIT\)/);
  assert.doesNotMatch(read('js/app/pickleball-tagui.js'), /past\.push|function createUndoStack/);
  assert.match(read('js/app/taekwondo-tag.js'), /M\.createUndo\(M\.UNDO_LIMIT\)/);
});
