// 網球「我的進度」與「前後對照」的端對端測試（規格 11.2）：E1–E19，另外檢查第一次儲存、自動儲存、原地更新，
// 以及規格 9.2 的五種畫面來源（記憶體、保留影片、重新選檔、動作片段、都沒有）與 IndexedDB 不能用的情況。
// 用法：URL=http://localhost:8765/index.html node tools/e2e_tennis_progress.cjs <輸出前綴> [寬] [高]
//   URL 可以帶或不帶 index.html、?sport=…（會去掉查詢字串再自己加）；「對外的請求」以 URL 的來源（協定＋主機＋埠）判斷，
//   所以用 127.0.0.1 或別的埠也可以。
// 測試影片：有 ffmpeg 時在輸出前綴旁邊產生一支 12 秒的合成測試畫面（不是真人影片）；沒有 ffmpeg 就略過要影片檔的項目。
// 全程不能有頁面錯誤或主控台錯誤，任何畫面都不能有水平溢出。截圖寫到輸出前綴（請指定版本庫以外的暫存資料夾）。
const { chromium } = require('playwright');
const fs = require('fs');
const { execFileSync } = require('child_process');
(async () => {
  const [out = '/tmp/tnp', w = '400', hgt = '860'] = process.argv.slice(2);
  const base = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
  const origin = new URL(base).origin;
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errs = [], external = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  page.on('request', r => { const u = r.url(); if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:') && !/fonts\.(googleapis|gstatic)\.com/.test(u)) external.push(u); });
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
  // 示範資料在背景還會存練習重點、對照組與動作片段：等它做完
  await page.waitForFunction(() => { const ix = JSON.parse(localStorage.getItem('motionlab.tennis.progress.index') || 'null'); return ix && ix.pairs.length === 1 && ix.sessions.filter(s => s.demo).every(s => s.hasClip); }, null, { timeout: 15000 }).catch(() => {});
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

  // ================= 前後對照（M3）、時間線（M4）、之後再回來的對照（M5） =================
  const clear = async () => { await page.goto(base + '?sport=tennis'); await page.evaluate(() => new Promise((res) => { localStorage.clear(); const r = indexedDB.deleteDatabase('motionlab-tennis'); r.onsuccess = r.onerror = r.onblocked = () => res(); })); await goto(); };
  const panes = () => page.$$eval('.tnc-pane', ps => ps.map(p => ({ side: p.dataset.side, frame: p.dataset.frame == null ? null : +p.dataset.frame, k: p.dataset.k == null ? null : +p.dataset.k, value: p.querySelector('.tnc-value')?.textContent || '', phase: p.querySelector('.tnc-phase')?.textContent || '', src: p.querySelector('.tnc-src')?.dataset.src || '', tag: p.querySelector('.tnc-tag')?.textContent || '', pick: !!p.querySelector('[data-pick]') })));
  const glCount = () => page.$$eval('canvas.tv-canvas', c => c.length);
  await clear();
  // E2：用示範資料試試看 → 示範球員、2 筆紀錄、練習重點、1 個對照組；時間線有 2 個點與括線
  await page.click('#tn-progress-demo');
  await page.waitForSelector('#view-tn-history:not([hidden])');
  await page.waitForFunction(() => { const ix = JSON.parse(localStorage.getItem('motionlab.tennis.progress.index') || 'null'); return ix && ix.sessions.length === 2 && ix.sessions.every(s => s.hasClip); }, null, { timeout: 15000 }).catch(() => {});
  await wait(400);
  ix = await idx();
  check('E2 示範：示範球員、2 筆紀錄、練習重點、1 個對照組', ix.profiles.some(p => p.demo && p.focus?.metric === 'turn' && p.focus?.type === 'forehand' && p.focus?.baseline) && ix.sessions.length === 2 && ix.pairs.length === 1 && ix.pairs[0].verdict === 'better', JSON.stringify(ix.pairs));
  check('E2 練習重點卡寫「引拍轉肩（正拍）」', (await page.textContent('#tnh-focus-text')).includes('引拍轉肩（正拍）'));
  check('E2 時間線有 2 個點與括線', (await page.$$eval('.tl-chart[data-metric="turn"] .tl-pt', e => e.length)) === 2 && !!(await page.$('.tl-chart[data-metric="turn"] .tl-pair')) && !!(await page.$('.tl-chart[data-metric="turn"] path.tl-pt.base')));
  check('E2 時間線：練習重點的期間有底色與名稱', !!(await page.$('.tl-chart[data-metric="turn"] .tl-focus')) && (await page.textContent('.tl-chart[data-metric="turn"] svg')).includes('重點：引拍轉肩'));
  check('時間線：一張圖一個縱軸、SVG 元素 ≤ 1500', await page.$$eval('.tl-svg', ss => ss.every(s => s.querySelectorAll('*').length <= 1500)));
  check('動作片段存進 IndexedDB', ix.sessions.every(s => s.hasClip));
  // 滑過一個點：提示框；表格看：數字和索引裡的一樣
  await page.hover('.tl-chart[data-metric="turn"] .tl-key >> nth=1');
  const tipText = await page.textContent('.tl-chart[data-metric="turn"] .tl-tip');
  check('時間線：滑過一點出現提示（中位數、日期、拍數）', await page.isVisible('.tl-chart[data-metric="turn"] .tl-tip') && tipText.includes('中位數') && tipText.includes('有效'), tipText);
  const tl = await page.$eval('.tl-chart[data-metric="turn"]', (c) => ({ cap: c.querySelector('figcaption').textContent, legend: c.querySelector('.tn-legend')?.textContent || '', svgRole: c.querySelector('svg').getAttribute('role'), goal: c.querySelectorAll('.tl-goal').length, issue: c.querySelectorAll('.tl-ref.tl-issue').length, labels: [...c.querySelectorAll('.tl-goal-label, .tl-issue-label')].map(t => t.textContent), tipLive: c.querySelector('.tl-tip').getAttribute('role') || c.querySelector('.tl-tip').getAttribute('aria-live'), tipHidden: c.querySelector('.tl-tip').getAttribute('aria-hidden'), selLive: c.querySelector('.tl-sel').getAttribute('aria-live'), keys: c.querySelectorAll('svg [role="button"][tabindex="0"]').length }));
  check('時間線：目標（實線）與問題門檻（虛線）都畫出來並標名稱，標題與圖例寫同樣的兩條線', tl.goal === 1 && tl.issue === 1 && tl.labels.some(t => t.startsWith('目標 60')) && tl.labels.some(t => t.startsWith('問題門檻 35')) && tl.cap.includes('目標 ≥ 60°') && tl.cap.includes('問題門檻 < 35°') && tl.legend.includes('目標') && tl.legend.includes('問題門檻'), JSON.stringify(tl));
  check('時間線：圖是 role=group（裡面的點與括線是可以 Tab 的按鈕）；滑過的提示不是即時朗讀區，選取區才是', tl.svgRole === 'group' && tl.keys >= 3 && !tl.tipLive && tl.tipHidden === 'true' && tl.selLive === 'polite', JSON.stringify(tl));
  await page.click('.tl-chart[data-metric="turn"] [data-act="table"]');
  const th = await page.$$eval('.tl-chart[data-metric="turn"] .tl-table thead th', ts => ts.map(t => t.textContent));
  check('時間線的表格：「未達標（目標）」與「超過問題門檻」兩欄，名稱和圖上的線一樣', th.some(t => t.startsWith('未達標（目標 ≥ 60°')) && th.some(t => t.startsWith('超過問題門檻（< 35°')) && !th.includes('當時超標'), th.join('|'));
  const tableMed = await page.$$eval('.tl-chart[data-metric="turn"] .tl-table tbody tr', rs => rs.map(r => r.children[2].textContent));
  const want = ix.sessions.slice().sort((a, b) => a.at.localeCompare(b.at)).map(s => `${Math.round(s.trend.forehand.turn[0])}°`);
  check('M4 圖與表格的數字一致（表格＝索引裡的 trend）', JSON.stringify(tableMed) === JSON.stringify(want), `${tableMed} vs ${want}`);
  await page.screenshot({ path: out + '_timeline.png', fullPage: true }); await overflow('時間線');
  // E3：開對照組 →「進步」；兩格都停在量測的那一格；兩格各有數值
  await page.click('#tnh-pairs [data-pair]');
  await page.waitForSelector('#view-tn-compare:not([hidden])');
  await page.waitForSelector('.tnc-pane[data-frame]');
  let pp = await panes();
  check('E3 結論卡寫「進步」', (await page.textContent('#tnc-verdict-label')) === '進步');
  check('E3 兩格都停在量測的那一格、各有數值', pp.length === 2 && pp.every(p => p.k === 0 && /\d/.test(p.value) && p.phase.startsWith('量測的那一格')), JSON.stringify(pp));
  check('9.2 來源 1：記憶體（同一次開啟期間，示範的合成資料）', pp.every(p => p.src === 'memory'), pp.map(p => p.src).join());
  const card = await page.$eval('#tnc-verdict', (c) => ({ text: c.textContent, legend: c.querySelector('.tn-legend')?.textContent || '', goal: c.querySelectorAll('svg line.ref-goal').length, issue: c.querySelectorAll('svg line.ref-issue').length, tiers: [...c.querySelectorAll('svg rect[data-tier]')].map(r => r.dataset.tier), aria: [...c.querySelectorAll('svg')].map(s => s.getAttribute('aria-label')) }));
  check('結論卡：圖例寫明三種顏色與兩條線；目標與問題門檻各畫一條', card.legend.includes('達標') && card.legend.includes('未達標') && card.legend.includes('超過問題門檻') && card.legend.includes('目標 ≥ 60°') && card.legend.includes('問題門檻 < 35°') && card.goal === 2 && card.issue === 2, JSON.stringify(card).slice(0, 300));
  check('結論卡：數字與顏色用同一個定義（未達標＝離目標還有差距；其中超過問題門檻另外算）', /未達標 4／4 拍 → \d／5 拍/.test(card.text) && card.text.includes('其中超過問題門檻') && card.text.includes('「目標」是想達到的值') && card.tiers.length === 9 && card.aria.every(a => a.includes('實線是目標') && a.includes('虛線是問題門檻')), card.text.slice(0, 200));
  await page.screenshot({ path: out + '_compare.png', fullPage: true }); await overflow('前後對照');
  // E4：下一格 3 次、上一格 1 次 → 兩邊各 +2
  const f0 = pp.map(p => p.frame);
  for (let i = 0; i < 3; i++) await page.click('#tnc-next');
  await page.click('#tnc-prev');
  pp = await panes();
  check('E4 兩邊的格數各 +2，顯示「停格點 +2 格」', pp[0].frame === f0[0] + 2 && pp[1].frame === f0[1] + 2 && (await page.textContent('#tnc-k-read')) === '停格點 +2 格', `${f0} → ${pp.map(p => p.frame)}`);
  // E5：擊球、引拍到底、收拍最高點：兩邊的階段標示一致
  let e5 = true;
  for (const a of ['hit', 'back', 'finish']) { await page.click(`[data-anchor="${a}"]`); pp = await panes(); if (pp[0].phase.split('・')[0] !== pp[1].phase.split('・')[0] || pp.some(p => p.k !== 0)) e5 = false; }
  check('E5 切換停格點：兩邊的階段標示一致', e5, JSON.stringify(pp.map(p => p.phase)));
  await page.click('[data-anchor="metric"]');
  // E6：兩邊各改選另一拍 → 格內數值改變；結論卡不變
  const v0 = (await panes()).map(p => p.value), verdict0 = await page.textContent('#tnc-verdict');
  for (const side of ['A', 'B']) await page.click(`.tnc-pane[data-side="${side}"] .chip:not(.on):not([disabled]) >> nth=0`);
  const v1 = (await panes()).map(p => p.value);
  check('E6 改選另一拍：格內數值改變、結論卡不變', v1[0] !== v0[0] && v1[1] !== v0[1] && (await page.textContent('#tnc-verdict')) === verdict0, `${v0} → ${v1}`);
  // E7：3D 骨架、疊上矯正版
  await page.click('[data-mode="3d"]'); await page.waitForFunction(() => document.querySelectorAll('canvas.tv-canvas').length >= 1, null, { timeout: 15000 }).catch(() => {});
  await page.click('#tnc-next'); await wait(300);
  const gl3 = await glCount();
  check('E7 3D 模式：WebGL 畫布 ≤ 2（結果頁的已釋放）', gl3 >= 1 && gl3 <= 2, String(gl3));
  await page.check('#tnc-overlay'); await wait(200);
  await page.evaluate(() => document.querySelector('#tnc-panes').scrollIntoView({ block: 'start' })); await wait(200);
  await page.screenshot({ path: out + '_compare3d.png' });
  await page.click('[data-mode="video"]'); await wait(100);
  check('E7 切回影片：3D 視窗已釋放', (await glCount()) === 0);
  await page.screenshot({ path: out + '_compare_overlay.png' });
  // E17：鍵盤
  const unlabeled = await page.$$eval('#view-tn-compare button, #view-tn-compare [role="button"]', bs => bs.filter(b => !(b.textContent.trim() || b.getAttribute('aria-label'))).length);
  check('E17 所有按鈕都有文字或 aria-label', unlabeled === 0, String(unlabeled));
  await page.focus('#tnc-anchor .btn'); let seen = [];
  for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); seen.push(await page.evaluate(() => { const a = document.activeElement; const cs = getComputedStyle(a); return { id: a.id || a.dataset.anchor || a.dataset.mode || a.textContent.trim().slice(0, 6), inView: !!a.closest('#view-tn-compare'), vis: cs.outlineStyle !== 'none' || cs.boxShadow !== 'none' }; })); }
  seen = seen.filter(x => x.inView);
  check('E17 Tab 走過控制列，焦點看得見', seen.some(x => x.id === 'tnc-prev') && seen.some(x => x.id === 'tnc-next') && seen.some(x => x.id === 'tnc-k') && seen.every(x => x.vis), seen.map(x => x.id + (x.vis ? '' : '(看不見)')).join(' '));
  await page.click('#tnc-title'); const kf0 = (await panes())[0].frame;
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft');
  check('E17 左右鍵逐格', (await panes())[0].frame === kf0 + 1);
  check('E17 示範的對照組已在進度裡', await page.isVisible('#tnc-pair-saved'));

  // E16：重新整理後開對照組 → 兩格都是「只有骨架」（動作片段）；選檔按鈕存在
  await goto(); await page.click('#tn-progress-open'); await page.waitForSelector('#view-tn-history:not([hidden])');
  await page.click('#tnh-pairs [data-pair]'); await page.waitForSelector('.tnc-pane[data-frame]');
  pp = await panes();
  check('E16 重新整理後：兩格都只有骨架（動作片段）、有選檔按鈕', pp.every(p => p.src === 'clip' && p.pick && p.tag.includes('只顯示骨架')), JSON.stringify(pp.map(p => [p.src, p.pick, p.tag])));
  check('9.2 來源 4：動作片段', pp.every(p => p.src === 'clip'));
  await page.screenshot({ path: out + '_compare_clip.png', fullPage: true });

  // 測試影片（合成畫面，不是真人影片）
  let vid = null;
  try { vid = out + '_synth.webm'; execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=30:duration=12', '-c:v', 'libvpx', '-b:v', '300k', vid]); } catch { vid = null; }
  const vsize = vid ? fs.statSync(vid).size : 0;
  if (vid) {
    // 重新選檔：示範紀錄沒有檔案大小 → 「這不像是原本那支」→ 還是用它
    await page.setInputFiles('#tnc-file-A', vid);
    await page.waitForSelector('.tnc-pane[data-side="A"] [data-act="use-anyway"]');
    check('9.2 重選的影片不符：提示與「還是用它」「重選」', (await page.textContent('.tnc-pane[data-side="A"] .tnc-status')).includes('這不像是原本那支影片'));
    await page.click('[data-act="use-anyway"]'); await wait(400);
    pp = await panes();
    check('還是用它：標「影片可能不是原本那支」', pp[0].src === 'file' && pp[0].tag.includes('可能不是原本那支'));
  }
  check('沒有對外的網路請求（到這裡）', external.length === 0);

  // E9 與同一次開啟期間的對照：注入一筆右手的紀錄 → 設練習重點 → 再拍一段（注入左手）→ 拒絕
  await clear();
  const src1 = { name: 'synth.webm', size: vsize || 1, duration: 12, width: 720, height: 1280, fps: 30, slow: 1 };
  await inject({ headingDeg: 90, strokes: [28, 31, 25].map(turn => ({ kind: 'forehand', turn })) }, { fileName: 'synth.webm', source: src1 });
  await page.waitForSelector('#tn-save-yes'); await page.click('#tn-save-yes'); await wait(150);
  await page.waitForSelector('#tn-focus-set');
  check('M3 結果頁：練習重點列（還沒選）', (await page.textContent('#tn-focus')).includes('選一個練習重點'));
  await page.selectOption('#tn-focus-select', { label: '引拍轉肩（正拍）' });
  await page.click('#tn-focus-set'); await page.waitForSelector('#tn-again-btn');
  check('M3 設好練習重點：這次是基準', (await page.textContent('#tn-focus-text')).includes('這次是基準'));
  await page.screenshot({ path: out + '_focus.png' }); await overflow('練習重點列');
  await page.click('#tn-again-btn'); await page.waitForSelector('#tn-again');
  check('M3 再拍一段：拍攝提醒；保留影片預設不勾', (await page.textContent('#tn-again')).includes('從和上次一樣的位置拍') && !(await page.$('#tn-again-keep')));
  await inject({ hand: 'L', headingDeg: 90, strokes: [60, 62, 58].map(turn => ({ kind: 'forehand', turn })) }, { compare: true, hand: 'L', fileName: 'left.webm' });
  await page.waitForSelector('#tn-compare-msg');
  check('E9 左手的紀錄：慣用手不同的拒絕訊息，不進對照畫面', (await page.textContent('#tn-compare-msg')).includes('慣用手不同') && await page.isVisible('#view-tennis') && await page.isHidden('#view-tn-compare'));
  // 回到基準那筆再拍一段（右手、轉肩變好）→ 進入對照畫面，記憶體來源，自動存成對照組
  await page.click('#tn-history-btn'); await page.waitForSelector('#view-tn-history:not([hidden])');
  ix = await idx();
  check('E9 被拒絕的那筆仍照常存（自動儲存）', ix.sessions.length === 2);
  await inject({ headingDeg: 90, strokes: [28, 31, 25].map(turn => ({ kind: 'forehand', turn })) }, { fileName: 'synth.webm', source: src1 });
  await page.waitForSelector('#tn-focus-text');
  // 這筆不是基準：顯示「看前後對照」；改成直接用測試掛鉤把基準換成這筆、再拍一段
  await page.click('#tn-focus-change'); await page.click('#tn-focus-set'); await page.waitForSelector('#tn-again-btn');
  await page.click('#tn-again-btn');
  await inject({ headingDeg: 90, strokes: [58, 63, 61].map(turn => ({ kind: 'forehand', turn })) }, { compare: true, fileName: 'after.webm', source: { ...src1, name: 'after.webm' } });
  await page.waitForSelector('#view-tn-compare:not([hidden])'); await page.waitForSelector('.tnc-pane[data-frame]');
  pp = await panes();
  check('M3 再拍一段 → 直接進入對照畫面，結論「進步」', (await page.textContent('#tnc-verdict-label')) === '進步');
  check('M3 同一次開啟期間：兩格來源都是記憶體', pp.every(p => p.src === 'memory'), pp.map(p => p.src).join());
  await page.waitForSelector('#tnc-pair-saved');
  ix = await idx();
  check('M3 自動存成對照組；兩筆都有動作片段', ix.pairs.length === 1 && ix.sessions.filter(s => s.hasClip).length >= 2, JSON.stringify(ix.sessions.map(s => s.hasClip)));
  const nv = await page.evaluate(async () => (await import('./js/app/tennis-compare.js')).getTennisCompare().state.panes.filter(p => p.video).length);
  check('M3 對照畫面：影片 ≤ 2 支、影片模式沒有 WebGL', nv <= 2 && (await glCount()) === 0, `video ${nv}、WebGL ${await glCount()}`);
  // 重新整理 → 打開對照組（動作片段）→ 選原本的影片（大小、長度都對）→ 影片＋骨架 → 勾選保留影片
  if (vid) {
    await goto(); await page.click('#tn-progress-open'); await page.waitForSelector('#view-tn-history:not([hidden])');
    await page.click('#tnh-pairs [data-pair]'); await page.waitForSelector('.tnc-pane[data-frame]');
    await page.setInputFiles('#tnc-file-A', vid); await page.waitForFunction(() => document.querySelector('.tnc-pane[data-side="A"] .tnc-src')?.dataset.src === 'file', null, { timeout: 15000 }).catch(() => {});
    pp = await panes();
    check('9.2 來源 3：重新選檔（大小與長度相同）→ 影片＋骨架', pp[0].src === 'file' && !pp[0].tag, JSON.stringify(pp[0]));
    await wait(500);
    await page.screenshot({ path: out + '_compare_video.png', fullPage: true });
    check('保留影片：預設不勾、寫明只存在這台裝置', !(await page.isChecked('[data-keep="A"]')) && (await page.textContent('.tnc-pane[data-side="A"] .tn-keep')).includes('只存在這台裝置'));
    await page.check('[data-keep="A"]'); await page.waitForFunction(() => document.querySelector('.tnc-pane[data-side="A"] .tnc-src')?.dataset.src === 'kept', null, { timeout: 15000 }).catch(() => {});
    ix = await idx();
    check('保留影片：存進 IndexedDB、索引標記「有保留影片」', ix.sessions.some(s => s.hasVideo));
    await goto(); await page.click('#tn-progress-open'); await page.waitForSelector('#view-tn-history:not([hidden])');
    check('資料管理：保留影片的儲存空間', (await page.textContent('#tnh-media')).includes('保留影片 1／4 支'), await page.textContent('#tnh-media'));
    await page.click('#tnh-pairs [data-pair]'); await page.waitForSelector('.tnc-pane[data-frame]'); await wait(300);
    pp = await panes();
    check('9.2 來源 2：保留影片（重新整理後）→ 影片＋骨架', pp[0].src === 'kept' && pp[1].src === 'clip', pp.map(p => p.src).join());
    // 動作片段被清掉、影片還在：不能當成沒有，照樣顯示保留的影片（沒有骨架）
    await page.evaluate(async () => { const t = window.__motionlab.state.tennisProgress; const id = (await import('./js/app/tennis-compare.js')).getTennisCompare().state.panes[0].session.id; await t.media.deleteClip(id); });
    await goto(); await page.click('#tn-progress-open'); await page.waitForSelector('#view-tn-history:not([hidden])');
    await page.click('#tnh-pairs [data-pair]'); await page.waitForSelector('#view-tn-compare:not([hidden])'); await page.waitForSelector('.tnc-src'); await wait(300);
    const ko = await page.evaluate(() => ({ src: document.querySelector('.tnc-pane[data-side="A"] .tnc-src')?.dataset.src, video: !!document.querySelector('.tnc-pane[data-side="A"] video.tnc-keptonly[controls]') }));
    check('動作片段沒了、保留影片還在：照樣顯示影片（沒有骨架）', ko.src === 'keptOnly' && ko.video, JSON.stringify(ko));
    await page.screenshot({ path: out + '_compare_keptonly.png', fullPage: true }); await overflow('只有保留影片');
    await page.click('#view-tn-compare [data-act="drop-video"]'); await wait(300);
    ix = await idx();
    check('刪除保留的影片', !ix.sessions.some(s => s.hasVideo));
  }
  // IndexedDB 對帳：索引上的標記和實際不符（例如進度資料壞掉重建）→ 打開「我的進度」時校正，每一列都有刪除按鈕；不屬於任何紀錄的影片另外列出、可以刪
  {
    const sid = await page.evaluate(async () => {
      const t = window.__motionlab.state.tennisProgress, id = t.store.sessionsOf(t.store.index.activeProfile)[0].id;
      await t.media.putVideo(id, new Blob(['not really a video'], { type: 'video/mp4' }));
      await t.media.putVideo('zzorphan1', new Blob(['orphan'], { type: 'video/mp4' }));
      return id;
    });
    check('對帳前：索引不知道有影片', !(await idx()).sessions.find(s => s.id === sid).hasVideo);
    await goto(); await page.click('#tn-progress-open'); await page.waitForSelector('#view-tn-history:not([hidden])');
    await page.waitForSelector(`.tnh-row[data-id="${sid}"] [data-act="drop-video"]`, { timeout: 5000 }).catch(() => {});
    check('對帳：IndexedDB 裡有影片的紀錄，索引標記改成「有保留影片」、那一列有刪除按鈕', (await idx()).sessions.find(s => s.id === sid).hasVideo && !!(await page.$(`.tnh-row[data-id="${sid}"] [data-act="drop-video"]`)));
    await page.waitForSelector('#tnh-orphans [data-act="drop-orphan"]', { timeout: 5000 }).catch(() => {});
    check('不屬於任何紀錄的影片：列出來、可以各自刪除', !!(await page.$('#tnh-orphans [data-act="drop-orphan"]')) && (await page.textContent('#tnh-orphans')).includes('不屬於任何紀錄'));
    await page.evaluate(() => document.querySelector('#tnh-orphans').scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: out + '_orphans.png' }); await overflow('不屬於任何紀錄的影片');
    await page.click('#tnh-orphans [data-act="drop-orphan"]'); await wait(400);
    check('刪除不屬於任何紀錄的影片', !(await page.$('#tnh-orphans [data-act="drop-orphan"]')) && (await page.evaluate(async () => (await window.__motionlab.state.tennisProgress.media.videoList()).list.length)) === 1);
    await page.click(`.tnh-row[data-id="${sid}"] [data-act="drop-video"]`); await page.click('[data-confirm="ok"]'); await wait(400);
    check('對帳後的那一列：刪除保留的影片', !(await idx()).sessions.find(s => s.id === sid).hasVideo && (await page.evaluate(async () => (await window.__motionlab.state.tennisProgress.media.videoList()).list.length)) === 0);
  }
  // 9.2 來源 5：沒有動作片段（兩筆都沒有片段的紀錄）→ 只有數字
  await page.click('#btn-home');
  await inject({ headingDeg: 90, strokes: [40, 42, 41].map(knee => ({ kind: 'forehand', knee: 150 })) }, { fileName: 'n1.webm' });
  await page.waitForSelector('#tn-focus-text');
  await page.click('#btn-home');
  await inject({ headingDeg: 90, strokes: [1, 2, 3].map(() => ({ kind: 'forehand', knee: 125 })) }, { fileName: 'n2.webm' });
  await page.waitForSelector('#tn-focus-text');
  await goto(); await page.click('#tn-progress-open'); await page.waitForSelector('#view-tn-history:not([hidden])');
  await page.click('.tnh-row:nth-child(1) [data-act="compare"]');
  await page.selectOption('#tnh-cmp-other', { index: 0 }); await page.selectOption('#tnh-cmp-metric', { label: '引拍時膝蓋（正拍）' });
  await page.click('#tnh-cmp-go'); await page.waitForSelector('#view-tn-compare:not([hidden])'); await page.waitForSelector('#tnc-nomotion, .tnc-pane');
  check('9.2 來源 5：沒有動作片段 → 只有結論卡，說明只能比數字', !!(await page.$('#tnc-nomotion')) && (await page.textContent('#tnc-nomotion')).includes('只能比數字') && await page.isHidden('#tnc-controls'));
  check('沒有動作的對照：結論照常（膝蓋 150° → 125°：進步）', (await page.textContent('#tnc-verdict-label')).includes('進步'), await page.textContent('#tnc-verdict-label'));

  // IndexedDB 不能用：示範照常；重新整理後對照畫面只有數字並說明原因；沒有頁面錯誤
  {
    const ctx2 = await browser.newContext({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
    await ctx2.addInitScript(() => { try { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); } catch { /* 忽略 */ } });
    const p2 = await ctx2.newPage(); const e2 = [];
    p2.on('pageerror', e => e2.push(e.message)); p2.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) e2.push(m.text()); });
    await p2.goto(base + '?sport=tennis'); await p2.waitForSelector('#tn-progress-demo');
    await p2.click('#tn-progress-demo'); await p2.waitForSelector('#tnh-pairs [data-pair]', { timeout: 15000 });
    check('IndexedDB 不能用：資料管理說明', (await p2.textContent('#tnh-media')).includes('IndexedDB 不能用'));
    await p2.click('#tnh-pairs [data-pair]'); await p2.waitForSelector('.tnc-pane[data-frame]');
    await p2.reload(); await p2.waitForSelector('#tn-progress-open'); await p2.click('#tn-progress-open');
    await p2.click('#tnh-pairs [data-pair]'); await p2.waitForSelector('#tnc-nomotion');
    check('IndexedDB 不能用：重新整理後只有數字並說明原因', (await p2.textContent('#tnc-nomotion')).includes('IndexedDB'));
    check('IndexedDB 不能用：沒有頁面錯誤', e2.length === 0, e2.join(' | '));
    await ctx2.close();
  }
  // E18：prefers-reduced-motion → 不自動播放
  {
    const ctx3 = await browser.newContext({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const p3 = await ctx3.newPage();
    await p3.goto(base + '?sport=tennis'); await p3.waitForSelector('#btn-demo');
    await p3.click('#btn-demo'); await p3.waitForSelector('#view-tennis:not([hidden])'); await p3.waitForTimeout(400);
    check('E18 減少動態：結果頁不自動播放', await p3.evaluate(() => !window.__motionlab.state.tennis.playing));
    await p3.click('#btn-home'); await p3.click('#tn-progress-demo'); await p3.waitForSelector('#tnh-pairs [data-pair]', { timeout: 15000 });
    await p3.click('#tnh-pairs [data-pair]'); await p3.waitForSelector('.tnc-pane[data-frame]'); await p3.waitForTimeout(400);
    check('E18 減少動態：對照畫面不自動播放', await p3.evaluate(() => !window.__motionlab.state.tennis?.playing && (document.querySelector('#tnc-play')?.textContent || '').includes('同步播放')));
    await ctx3.close();
  }
  // E19：切到其他運動再切回；深蹲、排球、羽球各開一次示範
  for (const [sport, sel] of [['lift', '#view-result:not([hidden]), #view-jump:not([hidden])'], ['volleyball', '#view-vb:not([hidden])'], ['badminton', '.view:not([hidden]):not(#view-home)']]) {
    await page.goto(base + '?sport=' + sport); await page.waitForSelector('#btn-demo');
    await page.click('#btn-demo');
    const ok = await page.waitForSelector(sel, { timeout: 30000 }).then(() => true, () => false);
    check(`E19 ${sport} 的示範正常`, ok);
  }
  await goto(); await page.click('#tn-progress-open'); await page.waitForSelector('#view-tn-history:not([hidden])');
  check('E19 切回網球：進度照常', (await page.$$eval('.tnh-row', r => r.length)) >= 2);

  check('全程沒有頁面錯誤或主控台錯誤', errs.length === 0, errs.join(' | '));
  check('沒有對外的網路請求', external.length === 0, external.slice(0, 3).join(' '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 項通過`);
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
