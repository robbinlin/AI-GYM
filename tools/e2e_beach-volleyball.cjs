// 端對端：沙灘排球功能 A（記分表，不用影片）。docs/beach-volleyball/SPEC.md 8.3 的 A 部分（這一版做得到的項目）。
// 沙灘排球的 manifest 是 planned（見 docs/beach-volleyball/TEST_REPORT.md），這支測試用 page.route 把它暫時改成 beta
// （做法同 tools/e2e_platform.cjs），不改任何程式檔；另外確認沒改的時候它是隱藏的樁。
// 用法：URL=http://localhost:<埠>/index.html node tools/e2e_beach-volleyball.cjs [輸出資料夾]
//       VIEWPORTS="400x860,1280x900"（預設兩種都跑）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bv-'));
if (!process.env.URL) { console.error('請用 URL=http://localhost:<自己的埠>/index.html 指定伺服器'); process.exit(2); }
const URL0 = process.env.URL.replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };

async function betaPage(browser, W, H) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
  const page = await ctx.newPage();
  await page.route('**/js/sports/beach-volleyball/manifest.js', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()).replace("status: 'planned'", "status: 'beta'") });
  });
  return { ctx, page };
}

async function run(W, H) {
  const tag = `${W}×${H}`;
  console.log(`\n== ${tag} ==`);
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  // ---------- 沒改 manifest：隱藏的樁 ----------
  {
    const ctx = await browser.newContext({ viewport: { width: W, height: H } });
    const p = await ctx.newPage();
    const reqs = []; p.on('request', r => reqs.push(r.url()));
    await p.goto(`${URL0}?sport=beach-volleyball`);
    await p.waitForFunction(() => window.__motionlab?.state?.sport);
    const r = await p.evaluate(() => ({ sport: window.__motionlab.state.sport, btn: !!document.querySelector('[data-sport-btn="beach-volleyball"]') }));
    check(`${tag} planned：選擇器沒有沙灘排球、?sport= 不會切過去、入口沒有被載入`, r.sport !== 'beach-volleyball' && !r.btn && !reqs.some(u => u.includes('beach-volleyball-main.js')), JSON.stringify(r));
    await ctx.close();
  }
  const { ctx, page } = await betaPage(browser, W, H);
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errors.push('console: ' + m.text()); });
  const R = (fn, arg) => page.evaluate(fn, arg);
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  await page.goto(`${URL0}?sport=beach-volleyball`);
  await R(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('motionlab.beach-volleyball.')) localStorage.removeItem(k); });
  await page.goto(`${URL0}?sport=beach-volleyball`);
  await page.waitForSelector('#beach-volleyball-start', { timeout: 15000 });
  const home = await R(() => ({ sport: window.__motionlab.state.sport, file: !!document.querySelector('#file-input') && !document.querySelector('#file-input').closest('[hidden]') && document.querySelector('#file-input').offsetParent !== null, demo: !!document.querySelector('#btn-demo')?.offsetParent, beta: !!document.querySelector('[data-sport-btn="beach-volleyball"] .sp-beta'), css: !!document.querySelector('link[data-sport-css="beach-volleyball"]') }));
  check(`${tag} beta（測試中）：首頁有設定表單、示範按鈕；樣式有載入`, home.sport === 'beach-volleyball' && home.demo && home.beta && home.css, JSON.stringify(home));
  check(`${tag} 首頁沒有橫向溢出`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `bv_home_${W}.png`), fullPage: true });

  // ---------- 名稱帶標籤：當文字 ----------
  await page.fill('#beach-volleyball-us-name', '<img src=x onerror=alert(1)>藍');
  await page.click('#beach-volleyball-start');
  await page.waitForSelector('#view-beach-volleyball-score:not([hidden])');
  const xss = await R(() => ({ img: !!document.querySelector('#view-beach-volleyball-score img'), text: document.querySelector('#beach-volleyball-scoreline').textContent }));
  check(`${tag} 隊名帶標籤的字串不被當成 HTML`, !xss.img && xss.text.includes('<img'), JSON.stringify(xss));

  // ---------- 第 1 局前 16 分：一來一往，每一分前檢查比分、發球隊、發球者、哪一邊 ----------
  const status = () => R(() => { const s = document.querySelector('#beach-volleyball-status'); return { serve: s.dataset.serve, server: s.dataset.server, side: s.dataset.side, set: +s.dataset.set, pts: document.querySelector('#beach-volleyball-points').textContent, sw: !!document.querySelector('#beach-volleyball-switch-note') }; });
  async function point(team, end = null) {
    await page.click(`#beach-volleyball-win-${team}`);
    if (end) await page.click(`#beach-volleyball-endtypes [data-end="${end}"]`); else await page.click('#beach-volleyball-skip');
  }
  const ts0 = await R(() => ({ n: document.querySelector('#beach-volleyball-status').dataset.toSwitch, text: document.querySelector('#beach-volleyball-status').textContent }));
  check(`${tag} 狀態列「再 7 分換邊」`, ts0.n === '7' && ts0.text.includes('再 7 分換邊'), JSON.stringify(ts0));
  let okSeq = true, firstBad = '', switches = [];
  for (let k = 0; k < 16; k++) {
    const st = await status();
    const expServe = k === 0 || k % 2 === 1 ? 'Us' : 'Opp';
    const expServer = k === 0 ? 'A' : k % 2 === 1 ? (((k - 1) / 2) % 2 === 0 ? 'A' : 'B') : (((k - 2) / 2) % 2 === 0 ? '1' : '2');
    const expSide = k < 7 ? 'left' : k < 14 ? 'right' : 'left'; // 總分到 7、14 時立刻換邊
    const expPts = `${Math.ceil(k / 2)} : ${Math.floor(k / 2)}`;
    if (st.serve !== expServe || st.server !== expServer || st.side !== expSide || st.pts !== expPts) { if (okSeq) firstBad = `第 ${k + 1} 分前 ${JSON.stringify(st)} 應為 ${expServe}/${expServer}/${expSide}/${expPts}`; okSeq = false; }
    await point(k % 2 === 0 ? 'Us' : 'Opp');
    if ((await status()).sw) switches.push(k + 1);
  }
  check(`${tag} 第 1 局前 16 分：每一分的比分、發球隊、發球者、哪一邊都和手算相同`, okSeq, firstBad);
  check(`${tag} 換邊提示出現在總分 7、14`, JSON.stringify(switches) === '[7,14]', JSON.stringify(switches));

  // ---------- 結束方式的選項過濾 ----------
  const st16 = await status(); // 16 分後：8-8，Us 發球（Opp 剛輸？）
  await page.click(`#beach-volleyball-win-${st16.serve === 'Us' ? 'Opp' : 'Us'}`); // 接發隊得分
  const optsRecv = await R(() => [...document.querySelectorAll('#beach-volleyball-endtypes [data-end]')].map(b => b.dataset.end));
  await page.click('#beach-volleyball-cancel-pending');
  await page.click(`#beach-volleyball-win-${st16.serve}`); // 發球隊得分
  const optsServe = await R(() => [...document.querySelectorAll('#beach-volleyball-endtypes [data-end]')].map(b => b.dataset.end));
  await page.click('#beach-volleyball-cancel-pending');
  check(`${tag} 選項過濾：接發隊得分沒有「發球得分」、發球隊得分沒有「發球失誤」`, !optsRecv.includes('發球得分') && optsRecv.includes('發球失誤') && optsServe.includes('發球得分') && !optsServe.includes('發球失誤'), `${optsRecv} | ${optsServe}`);
  // 每種結束方式記一次
  const ends = ['發球得分', '攻擊得分', '攻擊失誤', '攔網得分', '對方失誤', '犯規', '其他'];
  for (const e of ends) { const s = await status(); await point(s.serve, e); }
  { const s = await status(); await point(s.serve === 'Us' ? 'Opp' : 'Us', '發球失誤'); }
  const rec = await R(() => [...document.querySelectorAll('#beach-volleyball-list .beach-volleyball-rally')].length);
  check(`${tag} 每種結束方式記一次：回合清單共 24 個`, rec === 24, String(rec));
  await page.screenshot({ path: path.join(OUT, `bv_score_${W}.png`), fullPage: true });
  check(`${tag} 記分畫面沒有橫向溢出`, (await overflow()) <= 0);
  check(`${tag} 畫面上沒有多出來的「null」「undefined」字樣`, await R(() => !/\b(null|undefined|NaN)\b/.test(document.querySelector('#view-beach-volleyball-score').textContent)));

  // ---------- 改、刪、插入、復原 ----------
  const before = await status();
  await page.click('#beach-volleyball-list li:first-child [data-act="delete"]');
  const afterDel = await status();
  await page.click('#beach-volleyball-undo');
  const afterUndo = await status();
  check(`${tag} 刪除最後一分會改比分，復原後完全相同`, afterDel.pts !== before.pts && JSON.stringify(afterUndo) === JSON.stringify(before), `${before.pts} → ${afterDel.pts} → ${afterUndo.pts}`);
  await page.click('#beach-volleyball-list li:last-child [data-act="insert"]');
  const afterIns = await R(() => document.querySelectorAll('#beach-volleyball-list .beach-volleyball-rally').length);
  await page.click('#beach-volleyball-list li:last-child [data-act="flip"]');
  await page.click('#beach-volleyball-undo'); await page.click('#beach-volleyball-undo');
  const afterUndo2 = await status();
  check(`${tag} 插入一分、對調得分方，兩次復原後回到原狀`, afterIns === 25 && JSON.stringify(afterUndo2) === JSON.stringify(before), `${afterIns} ${JSON.stringify(afterUndo2)}`);
  // 鍵盤
  await page.keyboard.press('ArrowLeft');
  const kb = await R(() => !!document.querySelector('#beach-volleyball-endtypes'));
  await page.click('#beach-volleyball-cancel-pending');
  check(`${tag} 鍵盤 ← 開始記我方得分`, kb);

  // ---------- 匯出 ----------
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#beach-volleyball-csv')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  check(`${tag} CSV：BOM 與表頭正確`, csv.startsWith('\uFEFF') && csv.slice(1).split('\r\n')[0].startsWith('Set,Score_Before,Rally_ID,Serve_Team,Server,Receiver,Winner,Sideout,End_Type'), csv.slice(0, 80));
  const [dj] = await Promise.all([page.waitForEvent('download'), page.click('#beach-volleyball-json')]);
  const json = fs.readFileSync(await dj.path(), 'utf8');

  // ---------- 重新整理後還在；JSON 來回相同；竄改過的檔案被拒絕 ----------
  await page.reload();
  await page.waitForSelector('#beach-volleyball-resume');
  await page.click('#beach-volleyball-resume');
  const resumed = await status();
  check(`${tag} 重新整理後「繼續上次的紀錄」：比分相同`, JSON.stringify(resumed) === JSON.stringify(before), JSON.stringify(resumed));
  const same = await R((j) => JSON.stringify(window.__motionlab.state['beach-volleyball']?.match) === JSON.stringify(JSON.parse(j)), json);
  check(`${tag} 匯出的 JSON 與目前的紀錄相同`, same);
  await page.click('#btn-home');
  await page.waitForSelector('#beach-volleyball-load', { state: 'attached' });
  const bad = JSON.parse(json); bad.rallies[0].winner = 'Nobody';
  await page.setInputFiles('#beach-volleyball-load', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bad)) });
  await page.waitForFunction(() => !document.querySelector('#home-error').hidden);
  const err = await R(() => document.querySelector('#home-error').textContent);
  check(`${tag} 竄改過的檔案被拒絕並說明`, /不能載入/.test(err), err);
  await page.setInputFiles('#beach-volleyball-load', { name: 'ok.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  await page.waitForSelector('#view-beach-volleyball-score:not([hidden])');
  check(`${tag} JSON 載入回來比分相同`, JSON.stringify(await status()) === JSON.stringify(before));

  // ---------- 開新的一場不會蓋掉上一場；第 2 局開始前改發球隊；第 3 局（決勝局每 5 分換邊） ----------
  await page.click('#btn-home');
  await page.waitForSelector('#beach-volleyball-start');
  await page.click('#beach-volleyball-start');
  await page.waitForSelector('#view-beach-volleyball-score:not([hidden])');
  await page.click('#beach-volleyball-win-Us'); await page.click('#beach-volleyball-skip'); // 新的一場記一分就會存
  await page.click('#btn-home');
  await page.waitForSelector('#beach-volleyball-saved');
  const savedN = await R(() => [...document.querySelectorAll('#beach-volleyball-saved [data-resume]')].map(b => b.textContent));
  // 前面載入同一份 JSON 時存成另一場（同一個 id 不蓋掉），所以是 3 場：新的 1 回合＋兩場 24 回合
  check(`${tag} 開新的一場、載入檔案都不會蓋掉舊的：裝置上 3 場，首頁只畫一次`, savedN.length === 3 && savedN[0].includes('1 個回合') && savedN.filter(t => t.includes('24 個回合')).length === 2 && (await R(() => document.querySelectorAll('.beach-volleyball-setup').length)) === 1, JSON.stringify(savedN));
  await page.click('#beach-volleyball-saved li:nth-child(2) [data-resume]');
  await page.waitForSelector('#view-beach-volleyball-score:not([hidden])');
  check(`${tag} 打開舊的那一場：比分相同`, JSON.stringify(await status()) === JSON.stringify(before));
  await page.click('#btn-home');
  await page.locator('#beach-volleyball-saved [data-resume]', { hasText: '1 個回合' }).click(); // 打開過的會排到最前面，所以用內容找
  await page.waitForSelector('#view-beach-volleyball-score:not([hidden])');
  for (let i = 0; i < 20; i++) await point('Us'); // 第 1 局 21-0
  const s2 = await status();
  await page.selectOption('#beach-volleyball-set-first', 'Us'); // 猜邊結果：第 2 局我方先發
  await page.selectOption('#beach-volleyball-set-us-first', 'B');
  const s2b = await status();
  check(`${tag} 第 2 局開始前：預設對方先發；改成我方、乙先發之後狀態列跟著變`, s2.set === 2 && s2.serve === 'Opp' && s2b.serve === 'Us' && s2b.server === 'B', `${JSON.stringify(s2)} ${JSON.stringify(s2b)}`);
  for (let i = 0; i < 21; i++) await point('Opp');
  const s3 = await status();
  let sw3 = [];
  for (let k = 0; k < 6; k++) { await point(k % 2 ? 'Opp' : 'Us'); if ((await status()).sw) sw3.push(k + 1); }
  check(`${tag} 第 3 局：由第 2 局先發的另一隊（對方）先發、比分 0:0、每 5 分換邊`, s3.set === 3 && s3.serve === 'Opp' && s3.pts === '0 : 0' && JSON.stringify(sw3) === '[5]', `${JSON.stringify(s3)} ${JSON.stringify(sw3)}`);

  // ---------- 一局決勝到 3 分：比賽結束後方向鍵不記；CSV 的公式注入防護 ----------
  await page.click('#btn-home');
  await page.waitForSelector('#beach-volleyball-start');
  await page.fill('#beach-volleyball-us-name', '=1+1');
  await page.selectOption('#beach-volleyball-best-of', '1');
  await page.fill('#beach-volleyball-final-points', '3');
  await page.click('#beach-volleyball-start');
  await page.waitForSelector('#view-beach-volleyball-score:not([hidden])');
  for (let i = 0; i < 3; i++) await point('Us');
  await page.keyboard.press('ArrowRight');
  const ov = await R(() => ({ over: !!document.querySelector('#beach-volleyball-over'), pending: !!document.querySelector('#beach-volleyball-endtypes'), n: document.querySelectorAll('#beach-volleyball-list .beach-volleyball-rally').length, status: document.querySelector('#beach-volleyball-status').textContent }));
  check(`${tag} 比賽結束後按方向鍵不會多記一分；狀態列寫比賽結束`, ov.over && !ov.pending && ov.n === 3 && /比賽結束/.test(ov.status), JSON.stringify(ov));
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#beach-volleyball-csv')]);
  const csv2 = fs.readFileSync(await dl2.path(), 'utf8');
  check(`${tag} CSV：以 = 開頭的隊名前面加 '（不會變成公式）`, csv2.includes(",'=1+1,") && !csv2.includes(',=1+1,'), csv2.split('\r\n')[1]);

  // ---------- 示範與統計 ----------
  await page.click('#btn-home');
  await page.waitForSelector('#btn-demo');
  await page.click('#btn-demo');
  await page.waitForSelector('#view-beach-volleyball-analysis:not([hidden])');
  const ana = await R(() => ({ note: !!document.querySelector('#beach-volleyball-demo-note'), sections: ['overview', 'sideout', 'break', 'target', 'attack', 'sides'].map(id => (document.querySelector(`#beach-volleyball-${id}`)?.textContent || '').length), rows: document.querySelectorAll('#beach-volleyball-attack tbody tr').length, summary: document.querySelector('#beach-volleyball-summary').textContent }));
  check(`${tag} 示範：標明模擬資料、統計每一區都有內容`, ana.note && ana.sections.every(n => n > 20) && ana.rows === 4 && /人工標記/.test(ana.summary), JSON.stringify(ana.sections));
  const rallyAll = await R(() => document.querySelector('#beach-volleyball-overview').textContent);
  await page.selectOption('#beach-volleyball-f-set', '1');
  const rallyS1 = await R(() => document.querySelector('#beach-volleyball-overview').textContent);
  check(`${tag} 篩選（第 1 局）會改變統計`, rallyAll !== rallyS1);
  await page.screenshot({ path: path.join(OUT, `bv_analysis_${W}.png`), fullPage: true });
  check(`${tag} 統計頁沒有橫向溢出`, (await overflow()) <= 0, String(await overflow()));

  // ---------- 裝置上有打不開的紀錄（較新版本）：說明，不刪、不蓋 ----------
  await R(() => { const ix = JSON.parse(localStorage.getItem('motionlab.beach-volleyball.matches') || '[]'); localStorage.setItem('motionlab.beach-volleyball.match.future1', JSON.stringify({ sport: 'beach-volleyball', version: 99 })); localStorage.setItem('motionlab.beach-volleyball.matches', JSON.stringify(['future1', ...ix])); });
  await page.click('#btn-home');
  await page.waitForSelector('#beach-volleyball-start');
  const badNote = await R(() => ({ note: document.querySelector('#beach-volleyball-bad-saved')?.textContent || '', kept: !!localStorage.getItem('motionlab.beach-volleyball.match.future1') }));
  check(`${tag} 打不開的紀錄（較新版本）：首頁說明、資料保留`, /打不開/.test(badNote.note) && badNote.kept, JSON.stringify(badNote));

  // ---------- 沒有 id 的紀錄：載入或從第一版的存檔搬過來時換新 id，不會不見 ----------
  const noId = JSON.parse(json); delete noId.id; noId.meta.title = '沒有編號的檔案';
  await page.setInputFiles('#beach-volleyball-load', { name: 'noid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(noId)) });
  await page.waitForSelector('#view-beach-volleyball-score:not([hidden])');
  const legacy = JSON.parse(json); legacy.id = 5; legacy.meta.title = '第一版的存檔';
  await R((t) => localStorage.setItem('motionlab.beach-volleyball.match.current', t), JSON.stringify(legacy));
  await page.reload();
  await page.waitForSelector('#beach-volleyball-saved');
  const ids = await R(() => ({ list: [...document.querySelectorAll('#beach-volleyball-saved [data-resume]')].map(b => b.textContent), legacyLeft: localStorage.getItem('motionlab.beach-volleyball.match.current'), index: JSON.parse(localStorage.getItem('motionlab.beach-volleyball.matches')) }));
  check(`${tag} 沒有 id 的檔案與第一版的存檔（id 是數字）都換新 id 列出來，舊格子搬好才刪`, ids.list.some(t => t.includes('沒有編號的檔案')) && ids.list.some(t => t.includes('第一版的存檔')) && ids.legacyLeft === null && ids.index.every(x => typeof x === 'string' && x), JSON.stringify(ids).slice(0, 300));

  // ---------- 切到別的運動再切回來（現在在首頁） ----------
  await R(() => window.__motionlab.setSport('lift'));
  await page.waitForFunction(() => window.__motionlab.state.sport === 'lift');
  await R(() => window.__motionlab.setSport('beach-volleyball'));
  await page.waitForSelector('#beach-volleyball-start');
  check(`${tag} 切到重量訓練再切回來，首頁正常`, await R(() => window.__motionlab.state.sport === 'beach-volleyball' && document.querySelector('#home-error').hidden));
  check(`${tag} 沒有主控台錯誤`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
  await browser.close();
}

(async () => {
  for (const [W, H] of VIEWPORTS) await run(W, H);
  console.log(`\n通過 ${pass}，失敗 ${fail}（截圖：${OUT}）`);
  process.exit(fail ? 1 : 0);
})();
