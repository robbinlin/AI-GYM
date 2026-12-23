// 網球「我的進度」的端對端測試（規格 11.2；這一版涵蓋 M2 的 E1、E8、E10–E15，另外檢查第一次儲存、自動儲存、原地更新）。
// 用法：URL=http://localhost:8765/index.html node tools/e2e_tennis_progress.cjs <輸出前綴> [寬] [高]
// 全程不能有頁面錯誤或主控台錯誤，任何畫面都不能有水平溢出。截圖寫到輸出前綴（請指定版本庫以外的暫存資料夾）。
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [out = '/tmp/tnp', w = '400', hgt = '860'] = process.argv.slice(2);
  const base = (process.env.URL || 'http://localhost:8765/index.html').replace(/\?.*$/, '');
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errs = [], external = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  page.on('request', r => { const u = r.url(); if (!u.startsWith('http://localhost') && !u.startsWith('data:') && !u.startsWith('blob:') && !/fonts\.(googleapis|gstatic)\.com/.test(u)) external.push(u); });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail); };
  const overflow = async (label) => { const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); if (o > 0) check(`沒有水平溢出（${label}）`, false, `${o}px`); return o; };
  const wait = (ms) => page.waitForTimeout(ms);
  const idx = () => page.evaluate(() => JSON.parse(localStorage.getItem('motionlab.tennis.progress.index') || 'null'));
  const goto = async () => { await page.goto(base + '?sport=tennis'); await page.waitForSelector('#tn-progress-body button'); };
  const inject = (spec, info) => page.evaluate(async ([spec, info]) => {
    const { makeTennisRaw } = await import('./js/sports/tennis/demo.js');
    const t = await window.__motionlab.loadTennis();
    t.startFromRaw(makeTennisRaw(spec), info);
  }, [spec, info]);
  const fhs = (n, o = {}) => Array.from({ length: n }, () => ({ kind: 'forehand', ...o }));

  // E1：清空儲存 → 網球 → 我的進度：空狀態與「用示範資料試試看」
  await page.goto(base + '?sport=tennis');
  await page.evaluate(() => { localStorage.clear(); indexedDB.deleteDatabase?.('motionlab-tennis'); });
  await goto();
  check('E1 首頁卡片的空狀態', await page.isVisible('#tn-progress-demo') && (await page.textContent('#tn-progress-body')).includes('下次比較有沒有進步'));
  await page.click('#tn-progress-body button.ghost');
  await page.waitForSelector('#view-tn-history:not([hidden])');
  check('E1 我的進度的空狀態', await page.isVisible('#tnh-empty') && await page.isVisible('#tnh-demo'));
  await page.screenshot({ path: out + '_empty.png', fullPage: true }); await overflow('空狀態');

  // E8：一般的示範資料 → 結果頁不出現儲存提示，也不會被存
  await page.click('#btn-home'); await page.click('#btn-demo');
  await page.waitForSelector('#view-tennis:not([hidden])'); await wait(300);
  check('E8 示範資料沒有儲存提示', await page.isHidden('#tn-save') && await page.isHidden('#tn-save-btn'));
  check('E8 示範資料沒有被存', ((await idx())?.sessions?.length ?? 0) === 0);

  // 第一次儲存：提示 → 存起來 → 已存到；之後自動存、可以復原
  await page.click('#btn-home');
  await inject({ headingDeg: 90, strokes: fhs(3) }, { fileName: '正拍練習_1.mp4', source: { name: '正拍練習_1.mp4', size: 1234567, duration: 8.1, width: 720, height: 1280, fps: 30, slow: 1 } });
  await page.waitForSelector('#tn-save-yes');
  check('第一次分析：出現儲存提示', (await page.textContent('#tn-save')).includes('只存數字，不存影片'));
  await page.screenshot({ path: out + '_firstsave.png' }); await overflow('第一次儲存提示');
  await page.fill('#tn-save-name', '小明');
  await page.click('#tn-save-yes'); await wait(150);
  let ix = await idx();
  check('存起來：建立球員與 1 筆紀錄', ix?.profiles?.length === 1 && ix.profiles[0].name === '小明' && ix.sessions.length === 1 && ix.sessions[0].label === '正拍練習_1');
  check('存起來：顯示已存到與復原', (await page.textContent('#tn-save')).includes('已存到') && await page.isVisible('#tn-save-undo'));
  // 原地更新：改第一拍的拍型，1 秒後同一筆更新
  await page.selectOption('#tn-table tbody tr:nth-child(1) select', 'backhand1'); await wait(1400);
  ix = await idx();
  check('修改拍型：同一筆原地更新', ix.sessions.length === 1 && ix.sessions[0].types.backhand1 === 1, JSON.stringify(ix.sessions[0].types));
  // 第二次分析：自動存 → 復原
  await page.click('#btn-home');
  await inject({ headingDeg: 90, strokes: fhs(4, { turn: 30 }) }, { fileName: '正拍練習_2.mp4' });
  await page.waitForSelector('#tn-save-undo');
  check('第二次分析：自動存', (await idx()).sessions.length === 2);
  await page.click('#tn-save-undo'); await wait(150);
  check('E10 復原自動儲存', (await idx()).sessions.length === 1 && await page.isVisible('#tn-save-btn'));
  await page.click('#tn-save-btn'); await wait(150);
  check('按「存到我的進度」再存一次', (await idx()).sessions.length === 2);

  // E10：改名、加備註、刪除（確認框）
  await page.click('#tn-history-btn'); await page.waitForSelector('#view-tn-history:not([hidden])');
  check('從結果頁進入我的進度：有「回到結果」', await page.isVisible('#tnh-back'));
  const rows0 = await page.$$eval('.tnh-row', r => r.length);
  await page.click('.tnh-row:nth-child(1) [data-act="rename"]'); await page.fill('#tnh-edit-input', '=第二天 <b>粗體</b>'); await page.click('#tnh-edit-ok'); await wait(100);
  check('E10 改名（當成文字，不是 HTML）', (await page.textContent('.tnh-row:nth-child(1) .tnh-label')) === '=第二天 <b>粗體</b>' && !(await page.$('.tnh-row b b')));
  await page.click('.tnh-row:nth-child(1) [data-act="note"]'); await page.fill('#tnh-edit-input', '風很大\n第二行'); await page.click('#tnh-edit-ok'); await wait(100);
  check('E10 加備註', (await page.textContent('.tnh-row:nth-child(1) .tnh-note')) === '風很大\n第二行');
  await page.click('.tnh-row:nth-child(2) [data-act="delete"]');
  check('E10 刪除要確認，確認文字寫明會刪什麼', (await page.textContent('.tnh-row:nth-child(2) .tn-confirm')).includes('刪了不能復原'));
  await page.click('.tnh-row:nth-child(2) [data-confirm="ok"]'); await wait(100);
  check('E10 刪除後列表即時更新', (await page.$$eval('.tnh-row', r => r.length)) === rows0 - 1 && (await idx()).sessions.length === 1);
  await page.screenshot({ path: out + '_list.png', fullPage: true }); await overflow('紀錄列表');

  // 示範球員：用示範資料試試看
  await page.click('#tnh-add'); await page.fill('#tnh-name-input', '阿華'); await page.click('#tnh-name-ok'); await wait(100);
  await page.click('#tnh-demo'); await page.waitForFunction(() => document.querySelectorAll('.tnh-row').length === 2);
  ix = await idx();
  check('用示範資料試試看：示範球員與 2 筆合成紀錄', ix.profiles.some(p => p.demo && p.name === '示範球員') && ix.sessions.filter(s => s.demo).length === 2);

  // E11：匯出 JSON → 刪除全部 → 匯入
  await page.selectOption('#tnh-scope', 'all');
  let [dl] = await Promise.all([page.waitForEvent('download'), page.click('#tnh-export-json')]);
  const jsonPath = out + '_export.json'; await dl.saveAs(jsonPath);
  const exported = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  check('E11 匯出 JSON：預設不含示範資料', exported.sessions.length === 1 && !exported.sessions.some(s => s.demo) && exported.profiles.length === 2, `${exported.sessions.length} 筆、${exported.profiles.length} 位`);
  await page.check('#tnh-include-demo');
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#tnh-export-json')]);
  const jsonAll = out + '_export_all.json'; await dl.saveAs(jsonAll);
  const all = JSON.parse(fs.readFileSync(jsonAll, 'utf8'));
  check('E11 勾選後示範資料也匯出', all.sessions.length === 3 && all.profiles.length === 3);
  const before = await page.evaluate(() => window.__motionlab.state.tennisProgress.store.exportJSON({ includeDemo: true }));
  await page.click('.tnh-wipe summary'); await page.fill('#tnh-wipe-word', '刪除'); await page.click('#tnh-wipe'); await wait(100);
  check('刪除全部', ((await idx())?.sessions?.length ?? 0) === 0 && await page.isVisible('#tnh-empty'));
  await page.setInputFiles('#tnh-import', jsonAll); await page.waitForSelector('#tnh-import-summary');
  const sumText = await page.textContent('#tnh-import-summary');
  check('E11 匯入預覽的數字正確', sumText.includes('3 位球員、3 筆紀錄') && sumText.includes('0 筆已經在這台裝置上') && sumText.includes('0 筆資料有問題'), sumText);
  await page.click('#tnh-import-ok'); await wait(150);
  const after = await page.evaluate(() => window.__motionlab.state.tennisProgress.store.exportJSON({ includeDemo: true }));
  check('E11 匯入後與原本相同', JSON.stringify({ ...after, exportedAt: 0 }) === JSON.stringify({ ...before, exportedAt: 0 }));
  await page.setInputFiles('#tnh-import', jsonAll); await page.waitForSelector('#tnh-import-summary');
  check('再匯入一次：全部略過', (await page.textContent('#tnh-import-summary')).includes('3 筆已經在這台裝置上'));
  await page.click('#tnh-import-preview .btn.ghost');
  // 惡意或壞掉的檔案
  const badPath = out + '_bad.json'; fs.writeFileSync(badPath, '{"format":"motionlab-tennis-progress","v":99,"profiles":[],"sessions":[]}');
  await page.setInputFiles('#tnh-import', badPath); await wait(150);
  check('匯入較新版本的檔案：拒絕並說明', (await page.textContent('#tnh-notices')).includes('較新版本'));

  // E12：匯出 CSV
  await page.selectOption('#tnh-profile-select', { label: '小明' }); await wait(50);
  await page.selectOption('#tnh-scope', 'one');
  [dl] = await Promise.all([page.waitForEvent('download'), page.click('#tnh-export-csv')]);
  const csvPath = out + '_export.csv'; await dl.saveAs(csvPath);
  const buf = fs.readFileSync(csvPath);
  const csvText = buf.toString('utf8');
  const nStrokes = all.sessions.filter(s => s.profileId === all.profiles.find(p => p.name === '小明').id).reduce((a, s) => a + s.strokes.length, 0);
  check('E12 CSV 有 BOM、列數正確', buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf && csvText.split('\r\n').length === nStrokes + 1, `${csvText.split('\r\n').length} 列，${nStrokes} 拍`);
  check('E12 CSV：以 = 開頭的名稱前面有單引號', csvText.includes(`"'=第二天 <b>粗體</b>"`));
  await page.screenshot({ path: out + '_data.png', fullPage: true }); await overflow('資料管理');

  // E13：localStorage.setItem 丟空間不足 → 存一筆
  await page.evaluate(() => { const orig = Storage.prototype.setItem; window.__origSetItem = orig; Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('motionlab.tennis.progress.')) { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; } return orig.call(this, k, v); }; });
  await page.click('#btn-home');
  await inject({ headingDeg: 90, strokes: fhs(2) }, { fileName: 'full.mp4' });
  await page.waitForSelector('#view-tennis:not([hidden])'); await wait(200);
  const saveText = await page.textContent('#tn-save');
  const btns = await page.$$eval('#tn-save button', b => b.map(x => x.textContent));
  check('E13 空間不足：訊息與兩個按鈕', saveText.includes('儲存空間不足') && btns.includes('匯出全部（JSON）') && btns.includes('刪除最舊的 20 筆'), btns.join('／'));
  check('E13 頁面沒有壞', await page.isVisible('#tn-table') && errs.length === 0);
  await page.screenshot({ path: out + '_quota.png' }); await overflow('空間不足');
  await page.evaluate(() => { Storage.prototype.setItem = window.__origSetItem; });

  // E14：壞掉的索引
  await page.evaluate(() => localStorage.setItem('motionlab.tennis.progress.index', '{"v":1,"profiles":[oops'));
  await goto();
  await page.click('#tn-progress-body button');
  await page.waitForSelector('#view-tn-history:not([hidden])');
  check('E14 壞掉的索引：提示與下載按鈕', (await page.textContent('#tnh-notices')).includes('進度資料讀不出來') && await page.isVisible('#tnh-broken-dl'));
  check('E14 內容還在的紀錄已找回', ((await idx())?.sessions?.length ?? 0) === 3, String((await idx())?.sessions?.length));
  await page.click('#tnh-add'); await page.fill('#tnh-name-input', '新來的'); await page.click('#tnh-name-ok'); await wait(100);
  check('E14 可以繼續使用', (await idx()).profiles.some(p => p.name === '新來的'));
  await page.screenshot({ path: out + '_broken.png', fullPage: true }); await overflow('索引壞掉');

  // E15：v:99 的索引 → 唯讀
  await page.evaluate(() => localStorage.setItem('motionlab.tennis.progress.index', JSON.stringify({ v: 99, activeProfile: 'p1', autoSave: true, profiles: [{ id: 'p1', name: '未來的我' }], sessions: [], pairs: [] })));
  await goto();
  await page.click('#tn-progress-body button');
  await page.waitForSelector('#view-tn-history:not([hidden])');
  check('E15 唯讀提示', (await page.textContent('#tnh-notices')).includes('只能看'));
  check('E15 新增、刪除的按鈕停用', await page.isDisabled('#tnh-add') && await page.isDisabled('#tnh-del-profile') && await page.isDisabled('#tnh-wipe') && await page.isDisabled('#tnh-import'));
  check('E15 匯出仍可用', await page.isEnabled('#tnh-export-json'));
  await page.screenshot({ path: out + '_readonly.png', fullPage: true }); await overflow('唯讀');
  check('E15 較新的資料沒有被改動', (await idx()).v === 99);

  check('全程沒有頁面錯誤或主控台錯誤', errs.length === 0, errs.join(' | '));
  check('沒有對外的網路請求', external.length === 0, external.slice(0, 3).join(' '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 項通過`);
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
