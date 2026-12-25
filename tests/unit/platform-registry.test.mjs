// 平台：運動登記表、manifest 檢查、樣式範圍檢查、比例尺（docs/PLATFORM.md 第 2、4.3、5.3、6、7 節）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SPORTS, GROUPS, getSport, visibleSports, resolveSportId, validateManifest, validateRegistry, sortSports, isVisible, showsModelBox, ALIASES,
} from '../../js/app/platform/registry.js';
import { checkCss, selectorAllowed } from '../../tools/check_sport_css.mjs';
import { scaleFromTwoPoints } from '../../js/sports/shared/scale.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const good = () => ({
  id: 'rowing-x', name: '划船機', group: 'track', order: 20, status: 'planned',
  home: { title: ['看', { em: '槳頻' }, { wbr: true }, '和順序'], lead: null, file: { label: '選擇或拍攝影片' }, demo: true, backLabel: '分析另一支影片' },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: false, share: false },
  css: 'css/rowing-x.css', load: () => null,
});

test('登記表：每個 manifest 都通過檢查、id 不重複', () => {
  assert.deepEqual(validateRegistry(), []);
  const ids = SPORTS.map(s => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const m of SPORTS) assert.deepEqual(validateManifest(m), [], m.id);
});

test('登記表：既有四個運動看得到、id 不改；規劃中的運動都登記了但看不到', () => {
  const vis = visibleSports().map(s => s.id);
  for (const id of ['lift', 'tennis', 'volleyball', 'badminton']) { assert.ok(vis.includes(id), id); assert.notEqual(getSport(id).status, 'planned'); }
  const planned = ['fitness', 'rowing', 'sprint', 'baseball', 'basketball', 'golf', 'table-tennis', 'soft-tennis', 'pickleball', 'beach-volleyball', 'taekwondo', 'archery', 'soccer', 'swimming', 'aerial'];
  // 運動上線時只改自己的 manifest（planned → beta）：這裡只要求登記了，且看不看得到和狀態一致
  for (const id of planned) { const m = getSport(id); assert.ok(m, id); assert.ok(['planned', 'beta', 'ready'].includes(m.status), id); assert.equal(vis.includes(id), m.status !== 'planned', id); assert.equal(isVisible(m), m.status !== 'planned', id); }
  assert.equal(SPORTS.length, 4 + planned.length);
  // 重量、臥推、硬舉是重量訓練裡的動作，不是另外的運動
  for (const id of ['weightlifting', 'bench', 'deadlift', 'squat-sport']) assert.equal(getSport(id), null);
});

test('登記表：依群組順序、群組內 order、再依 id 排', () => {
  const gi = (g) => GROUPS.findIndex(x => x.id === g);
  for (let i = 1; i < SPORTS.length; i++) {
    const a = SPORTS[i - 1], b = SPORTS[i];
    assert.ok(gi(a.group) < gi(b.group) || (gi(a.group) === gi(b.group) && (a.order < b.order || (a.order === b.order && a.id < b.id))), `${a.id} → ${b.id}`);
  }
  const shuffled = [getSport('volleyball'), getSport('lift'), getSport('badminton'), getSport('tennis')];
  assert.deepEqual(sortSports(shuffled).map(s => s.id), ['lift', 'tennis', 'badminton', 'volleyball']);
  assert.deepEqual(GROUPS.map(g => g.id), ['strength', 'racket', 'team', 'track', 'other']);
  // 同群組同排序（高爾夫與跆拳道都是 other／10）時依 id
  const other = SPORTS.filter(s => s.group === 'other').map(s => s.id);
  assert.ok(other.indexOf('golf') < other.indexOf('taekwondo'));
});

test('resolveSportId：別名、大小寫與空白、不認得的值', () => {
  assert.equal(resolveSportId('lift'), 'lift');
  for (const a of Object.keys(ALIASES)) assert.equal(resolveSportId(a), 'lift');
  assert.equal(resolveSportId(' Tennis '), 'tennis');
  assert.equal(resolveSportId('BADMINTON'), 'badminton');
  assert.equal(resolveSportId('volleyball'), 'volleyball');
  for (const bad of ['', 'nope', null, undefined, 42, '<script>', 'lift;']) assert.equal(resolveSportId(bad), null, String(bad));
  // planned 的 id 認得（回傳 id），但不可見——網址與存檔遇到時由外殼忽略
  // 用騰空動作當例子（和 e2e_platform 的樁運動同一個）：它若上線，這裡會失敗，提醒換一個規劃中的運動
  assert.equal(getSport('aerial')?.status, 'planned', '騰空動作已不是規劃中，請換一個規劃中的運動當例子');
  assert.equal(resolveSportId('aerial'), 'aerial');
  assert.equal(isVisible(getSport(resolveSportId('aerial'))), false);
});

test('validateManifest：每一種錯誤都抓得到', () => {
  assert.deepEqual(validateManifest(good()), []);
  const bad = (patch, re) => { const m = { ...good(), ...patch }; const e = validateManifest(m); assert.ok(e.some(x => re.test(x)), `${JSON.stringify(Object.keys(patch))} → ${e.join(' | ')}`); };
  bad({ id: 'Rowing' }, /id/);
  bad({ id: 'row_ing' }, /id/);
  bad({ id: '-row' }, /id/);
  bad({ name: '' }, /名稱/);
  bad({ name: '划船機測試版' }, /超過 5 個字/);
  bad({ name: '划 船' }, /空白/);
  bad({ group: 'water' }, /群組/);
  bad({ order: '1' }, /order/);
  bad({ status: 'live' }, /status/);
  bad({ load: 'rowing-main.js' }, /load/);
  bad({ css: 'css/other.css' }, /css/);
  bad({ preload: 'yes' }, /preload/);
  bad({ home: null }, /home/);
  bad({ home: { ...good().home, title: [] } }, /title/);
  bad({ home: { ...good().home, title: ['a', { strong: 'b' }] } }, /title/);
  bad({ home: { ...good().home, title: ['a', { em: 'b', x: 1 }] } }, /title/);
  bad({ home: { ...good().home, lead: 3 } }, /lead/);
  bad({ home: { ...good().home, file: { label: '' } } }, /file/);
  bad({ home: { ...good().home, demo: 'true' } }, /demo/);
  bad({ home: { ...good().home, backLabel: '' } }, /backLabel/);
  bad({ home: { ...good().home, modelBox: 0 } }, /modelBox/);
  bad({ uses: { ...good().uses, gps: true } }, /gps/);
  bad({ uses: { ...good().uses, pose: 'yes' } }, /uses\.pose/);
  const { audio, ...noAudio } = good().uses; bad({ uses: noAudio }, /uses\.audio/);
  assert.deepEqual(validateManifest(null), ['manifest 不是物件']);
  assert.ok(validateRegistry([good(), good()]).some(e => /重複/.test(e)));
});

test('姿勢模型卡片：用到姿勢的運動才顯示；羽球照舊不顯示', () => {
  assert.equal(showsModelBox(getSport('lift')), true);
  assert.equal(showsModelBox(getSport('tennis')), true);
  assert.equal(showsModelBox(getSport('volleyball')), false);
  assert.equal(showsModelBox(getSport('badminton')), false);
  assert.equal(showsModelBox(getSport('rowing')), true);
  assert.equal(showsModelBox(getSport('archery')), false);
});

test('首頁：既有四個運動的標題文字和重構前一樣', () => {
  const text = (id) => getSport(id).home.title.map(p => (typeof p === 'string' ? p : p.em ?? '')).join('');
  assert.equal(text('lift'), '用手機拍一段深蹲，同時看槓鈴速度和身體姿勢');
  assert.equal(text('tennis'), '用手機拍一段網球，看自己的動作和矯正版疊在一起');
  assert.equal(text('volleyball'), '用固定機位拍一段排球，看整個回合的3D 重播和數據');
  assert.equal(text('badminton'), '邊看比賽邊標記，每一拍點三下，自動算出戰術統計和3D 重播');
  assert.equal(getSport('badminton').home.file, null);
  assert.equal(getSport('badminton').home.backLabel, '回首頁');
  assert.equal(getSport('tennis').home.lead, '進度紀錄也只存在這台裝置上。');
});

test('樁檔：每個規劃中的運動都有 manifest、入口、樣式檔、單元測試，入口匯出 createSport', async () => {
  for (const m of SPORTS.filter(s => s.status === 'planned')) {
    for (const f of [`js/sports/${m.id}/manifest.js`, `js/app/${m.id}-main.js`, `css/${m.id}.css`, `tests/unit/${m.id}.test.mjs`]) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
    assert.equal(m.css, `css/${m.id}.css`);
    const src = fs.readFileSync(path.join(ROOT, `js/app/${m.id}-main.js`), 'utf8');
    assert.match(src, /export function createSport\(ctx\)/);
    assert.match(src, new RegExp(`homeError\\('${m.name}還在開發中。'\\)`));
  }
});

test('樣式範圍檢查：允許的前綴、擋下覆寫共用類別', () => {
  assert.ok(selectorAllowed('[id^="view-rowing-"] .x', 'rowing'));
  assert.ok(selectorAllowed('#view-rowing-result h2', 'rowing'));
  assert.ok(selectorAllowed('#sport-home[data-sport="rowing"] .card', 'rowing'));
  assert.ok(selectorAllowed('.rowing-chart', 'rowing'));
  assert.ok(selectorAllowed('#rowing-canvas', 'rowing'));
  for (const s of ['.btn', 'p', '#view-home', '.rowingx', '.sprint-x', '#sport-home .card', 'body .rowing-x']) assert.equal(selectorAllowed(s, 'rowing'), false, s);
  const r = checkCss('.rowing-a { color: var(--cyan) }\n.btn { color: red }\n@media (max-width: 400px) { .rowing-b, h2 { margin: 0 } }\n@keyframes spin { from { opacity: 0 } }\n.rowing-c { color: #fff }', 'rowing');
  assert.equal(r.errors.length, 3, r.errors.join(' | '));
  assert.ok(r.errors.some(e => /\.btn/.test(e)) && r.errors.some(e => /h2/.test(e)) && r.errors.some(e => /keyframes/.test(e)));
  assert.equal(r.warnings.length, 1);
  // 專案裡每個運動的樣式檔都要通過
  for (const f of fs.readdirSync(path.join(ROOT, 'css')).filter(f => f.endsWith('.css') && f !== 'app.css')) {
    assert.deepEqual(checkCss(fs.readFileSync(path.join(ROOT, 'css', f), 'utf8'), path.basename(f, '.css')).errors, [], f);
  }
});

test('scaleFromTwoPoints：比例尺與角度', () => {
  const a = scaleFromTwoPoints({ x: 10, y: 20 }, { x: 110, y: 20 }, 2);
  assert.equal(a.mPerPx, 0.02); assert.equal(a.px, 100); assert.ok(Math.abs(a.angleDeg) < 1e-9);
  const b = scaleFromTwoPoints({ x: 0, y: 0 }, { x: 30, y: 40 }, 5);
  assert.ok(Math.abs(b.mPerPx - 0.1) < 1e-12); assert.ok(Math.abs(b.angleDeg - 53.130102) < 1e-5);
  // 方向不影響（兩點對調、往左畫）
  const c = scaleFromTwoPoints({ x: 30, y: 40 }, { x: 0, y: 0 }, 5);
  assert.ok(Math.abs(c.angleDeg - b.angleDeg) < 1e-9);
  const d = scaleFromTwoPoints({ x: 0, y: 0 }, { x: 0, y: -50 }, 1);
  assert.equal(d.angleDeg, 90);
  assert.throws(() => scaleFromTwoPoints({ x: 1, y: 1 }, { x: 1, y: 1 }, 1), RangeError);
  assert.throws(() => scaleFromTwoPoints({ x: 0, y: 0 }, { x: 1, y: 1 }, 0), RangeError);
  assert.throws(() => scaleFromTwoPoints({ x: 0, y: 0 }, { x: 1, y: 1 }, NaN), RangeError);
});
