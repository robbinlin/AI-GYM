// 端對端：軟式網球的比賽標記（docs/racket-variants/SPEC.md 6.4）。
// 用法：node tools/e2e_soft-tennis.cjs [輸出資料夾]   （先啟動 node tools/serve.mjs <port> .，並設定 URL=http://localhost:<port>/index.html）
//       VIEWPORTS="400x860,1280x900"
//       VIDEO=<影片檔>：可選；有給才跑「影片模式」那幾項（每種螢幕多幾項），沒給時總數少幾項、不算失敗（預設兩種都跑）
// 報分、發球者、發球區、接發者的預期值是手算的（和 tests/unit/soft-tennis-checks.mjs 的手算表相同）。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-soft-tennis-'));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };

// 手算（和 tests/unit/soft-tennis-checks.mjs 的手算表相同）：[報分, 發球者, 發球區, 接發者]
const P = (p) => (p === 'A' || p === 'B' ? `我方 ${p}` : `對方 ${p}`);
const GAMES3 = { seq: 'UUOUOU' + 'OOOUUUOUOO' + 'UUUU', rows: [
  ['0-0', 'A', '右區', '1'], ['1-0', 'A', '左區', '2'], ['2-0', 'B', '右區', '1'], ['2-1', 'B', '左區', '2'], ['3-1', 'A', '右區', '1'], ['3-2', 'A', '左區', '2'],
  ['0-0', '1', '右區', 'A'], ['1-0', '1', '左區', 'B'], ['2-0', '2', '右區', 'A'], ['3-0', '2', '左區', 'B'], ['3-1', '1', '右區', 'A'], ['3-2', '1', '左區', 'B'],
  ['平分', '2', '右區', 'A'], ['發球方領先', '2', '左區', 'B'], ['平分', '1', '右區', 'A'], ['發球方領先', '1', '左區', 'B'],
  ['0-0', 'A', '右區', '1'], ['1-0', 'A', '左區', '2'], ['2-0', 'B', '右區', '1'], ['3-0', 'B', '左區', '2']] };
const FINAL8 = { seq: 'UOUOUOUO', rows: [['0-0', '1', '右區', 'A'], ['0-1', '1', '左區', 'B'], ['1-1', 'A', '右區', '1'], ['2-1', 'A', '左區', '2'], ['2-2', '2', '右區', 'A'], ['2-3', '2', '左區', 'B'], ['3-3', 'B', '右區', '1'], ['4-3', 'B', '左區', '2']] };

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
  // 這個運動依上線門檻先隱藏（manifest status 'planned'）：測試時用 page.route 把 manifest 暫時改成 beta（不改任何程式檔），才能走完整流程
  await ctx.route('**/js/sports/soft-tennis/manifest.js', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()).replace(/^(\s*)status: 'planned',/m, "$1status: 'beta',") });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  const R = (fn, a) => page.evaluate(fn, a);
  const tag = `${W}×${H}`;
  console.log(`\n== ${tag} ==`);
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  const S = () => R(() => window.__motionlab.state['soft-tennis']);
  const text = (sel) => page.$eval(sel, e => e.textContent.trim()).catch(() => null);
  const visibleView = () => R(() => [...document.querySelectorAll('main > .view, main > section.view')].filter(v => !v.hidden).map(v => v.id));

  await page.goto(URL0);
  await R(() => localStorage.clear());
  await page.goto(URL0 + '?sport=soft-tennis');
  await page.waitForSelector('#soft-tennis-btn-novideo');
  check(`${tag} 首頁：選擇器上有軟式網球、按鈕都在`, (await R(() => !!document.querySelector('[data-sport-btn="soft-tennis"]'))) && !!(await page.$('label[for="soft-tennis-json-input"]')) && (await text('label[for="file-input"]')) === '標記比賽（選影片）');
  check(`${tag} 首頁：揮拍分析標示尚未開放`, /揮拍分析還沒開放/.test(await text('.soft-tennis-swing-note') || ''));
  check(`${tag} 首頁不溢出`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `st_home_${W}.png`), fullPage: true });

  // ---------- 示範 ----------
  await page.click('#btn-demo');
  await page.waitForSelector('#soft-tennis-scorebar');
  const st0 = await S();
  check(`${tag} 示範：載入模擬資料並標示`, st0.demo && st0.match.rallies.length > 30 && /模擬資料/.test(await text('#soft-tennis-scorebar')));
  await page.screenshot({ path: path.join(OUT, `st_tag_demo_${W}.png`), fullPage: false });
  await page.click('#soft-tennis-to-analysis');
  await page.waitForSelector('.soft-tennis-sections .soft-tennis-sec');
  const secs = await R(() => [...document.querySelectorAll('.soft-tennis-sections .soft-tennis-sec')].map(s => ({ t: s.dataset.sec, n: s.textContent.length })));
  check(`${tag} 分析頁：每一區都有內容（${secs.length} 區）`, secs.length >= 10 && secs.every(s => s.n > 12), secs.filter(s => s.n <= 12).map(s => s.t).join(','));
  check(`${tag} 分析頁不溢出`, (await overflow()) <= 0, String(await overflow()));
  const before = await text('[data-sec="總覽"]');
  await page.selectOption('#soft-tennis-f-game', '1');
  const after = await text('[data-sec="總覽"]');
  check(`${tag} 篩選（第 1 局）改變數字`, before !== after);
  await page.selectOption('#soft-tennis-f-game', '');
  const ids = await page.$eval('[data-sec="發球（我方）"] .soft-tennis-num', b => b.dataset.ids.split(','));
  await page.click('[data-sec="發球（我方）"] .soft-tennis-num');
  const drill = await R(() => [...document.querySelectorAll('#soft-tennis-drill [data-drill]')].map(b => b.dataset.drill));
  check(`${tag} 點數字回到回合清單（${drill.length} 個）`, drill.length === ids.length && drill[0] === ids[0]);
  await page.click(`#soft-tennis-drill [data-drill="${drill[0]}"]`);
  check(`${tag} 點清單裡的回合回到標記畫面並選到它`, /正在修改/.test(await text('#soft-tennis-ed-title')) && (await text('#soft-tennis-ed-title')).startsWith(drill[0]));
  await page.click('#soft-tennis-to-analysis');
  await page.screenshot({ path: path.join(OUT, `st_analysis_${W}.png`), fullPage: true });
  const dl = page.waitForEvent('download');
  await page.click('#soft-tennis-csv-rallies');
  const csvPath = path.join(OUT, `st_rallies_${W}.csv`);
  await (await dl).saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, 'utf8');
  check(`${tag} 回合總表 CSV 表頭正確`, csv.startsWith('\uFEFFGame_No,Game_Score,Games_Score,Rally_ID,Serve_Team,Server,Serve_Court,Serve_No,Receiver,Total_Shots,Duration_Sec,Winner,End_Type,Error_Reason,Key_Player,Final_Game'));
  const dl2 = page.waitForEvent('download');
  await page.click('#soft-tennis-csv-shots');
  const shotPath = path.join(OUT, `st_shots_${W}.csv`);
  await (await dl2).saveAs(shotPath);
  check(`${tag} 逐拍明細 CSV 表頭正確`, fs.readFileSync(shotPath, 'utf8').startsWith('\uFEFFRally_ID,Shot_No,Hitter,Role,Start_Zone,End_Zone,Shot_Type,Hand,Direction,Initiative,Time_Sec'));
  await page.click('#btn-home');

  // ---------- 不用影片：發球方得分制雙打 14 回合（只記回合） ----------
  async function newMatch(opts) {
    await page.click('#soft-tennis-btn-novideo');
    await page.waitForSelector('#soft-tennis-setup-form');
    await page.fill('[name="title"]', opts.title);
    if (opts.usName) await page.fill('[name="usName"]', opts.usName);
    await page.selectOption('[name="discipline"]', opts.discipline || 'XD');
    await page.selectOption('[name="mode"]', opts.mode || 'rally');
    if (opts.scMode) await page.selectOption('#soft-tennis-sc_mode', opts.scMode);
    await page.click('#soft-tennis-btn-start');
    await page.waitForSelector('#soft-tennis-scorebar');
  }
  const sb = async () => ({ call: await text('#soft-tennis-call'), l0: await text('[data-sb="0"]'), l1: await text('[data-sb="1"]') });
  await newMatch({ title: '報分測試' });
  let bad = [];
  for (let i = 0; i < GAMES3.rows.length; i++) {
    const [call, server, court, recv] = GAMES3.rows[i];
    const s = await sb();
    if (s.call !== `報分 ${call}` || s.l0 !== `發球：${P(server)}　${court}` || s.l1 !== `接發：${P(recv)}`) bad.push(`第 ${i + 1} 分：${JSON.stringify(s)}`);
    await page.click(GAMES3.seq[i] === 'U' ? '#soft-tennis-win-Us' : '#soft-tennis-win-Opp');
  }
  check(`${tag} 雙打兩局＋一個平分的局（20 分）：畫面上的報分、發球者、發球區、接發者都和手算相同`, !bad.length, bad.slice(0, 3).join(' | '));
  check(`${tag} 20 分都記下來`, (await S()).match.rallies.length === 20);
  // 改、刪、插入、復原與重做
  await page.click('[data-rally="R003"] .soft-tennis-rally-main');
  await page.click('#soft-tennis-win-Us');
  check(`${tag} 改 R003 的得分方 → 之後的比分重算`, (await S()).match.rallies[2].winner === 'Us' && (await text('[data-rally="R004"] .soft-tennis-r-call')) === '3-0');
  await page.click('#soft-tennis-undo');
  check(`${tag} 復原`, (await S()).match.rallies[2].winner === 'Opp' && (await text('[data-rally="R004"] .soft-tennis-r-call')) === '2-1');
  await page.click('#soft-tennis-redo');
  check(`${tag} 重做`, (await S()).match.rallies[2].winner === 'Us');
  await page.click('#soft-tennis-undo');
  await page.click('[data-rally="R005"] [data-act="insert"]');
  check(`${tag} 插入一分`, (await S()).match.rallies.length === 21);
  await page.click('[data-rally="R005"] [data-act="del"]');
  check(`${tag} 刪除一分`, (await S()).match.rallies.length === 20 && (await text('[data-rally="R020"] .soft-tennis-r-call')) === '3-0');
  check(`${tag} 標記畫面不溢出`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `st_tag_${W}.png`), fullPage: false });
  // 重新整理後還在
  const mid = (await S()).match.id;
  await page.goto(URL0 + '?sport=soft-tennis');
  await page.waitForSelector(`#soft-tennis-saved [data-id="${mid}"]`);
  await page.click(`#soft-tennis-saved [data-id="${mid}"] [data-act="open"]`);
  await page.waitForSelector('#soft-tennis-scorebar');
  check(`${tag} 重新整理後紀錄還在（20 分）`, (await S()).match.rallies.length === 20 && (await text('#soft-tennis-call')) === '報分 0-0' && /第 4 局/.test(await text('#soft-tennis-scorebar')));
  await page.click('#btn-home');

  // ---------- 從局數 3-3 開始的決勝局前 8 分 ----------
  await page.click('#soft-tennis-btn-novideo');
  await page.waitForSelector('#soft-tennis-setup-form');
  await page.fill('[name="title"]', '決勝局');
  await page.selectOption('[name="mode"]', 'rally');
  await page.selectOption('#soft-tennis-g_serve', 'Opp');
  await page.click('.soft-tennis-midstart > summary');
  await page.fill('#soft-tennis-ss_game', '7'); await page.fill('#soft-tennis-ss_gu', '3'); await page.fill('#soft-tennis-ss_go', '3');
  await page.click('#soft-tennis-btn-start');
  await page.waitForSelector('#soft-tennis-scorebar');
  bad = [];
  for (let i = 0; i < FINAL8.rows.length; i++) {
    const [call, server, court, recv] = FINAL8.rows[i];
    const s = await sb();
    if (s.call !== `報分 ${call}` || s.l0 !== `發球：${P(server)}　${court}` || s.l1 !== `接發：${P(recv)}`) bad.push(`第 ${i + 1} 分：${JSON.stringify(s)}`);
    await page.click(FINAL8.seq[i] === 'U' ? '#soft-tennis-win-Us' : '#soft-tennis-win-Opp');
  }
  check(`${tag} 決勝局（局數 3-3 開始）前 8 分：畫面和手算相同（四人各 2 分循環）`, !bad.length, bad.slice(0, 3).join(' | '));
  check(`${tag} 決勝局標示`, /決勝局/.test(await text('#soft-tennis-scorebar') || ''));
  await page.click('#btn-home');

  // ---------- 一次按鍵＝一步復原；開局安排；手動指定發球者（review round 1） ----------
  await newMatch({ title: '手動指定' });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('u'); await page.keyboard.press('i');
  await page.click('#soft-tennis-undo');
  let ms = (await S()).match;
  check(`${tag} 一次按鍵＝一步復原，不留空的分`, ms.rallies.length === 1 && ms.rallies.every(r => r.winner));
  await page.click('#soft-tennis-undo');
  await page.click('#soft-tennis-gamearr > summary');
  await page.click('#soft-tennis-gamearr [data-value="Opp"]');
  check(`${tag} 開局安排：這一局對方先發`, (await text('[data-sb="0"]')) === '發球：對方 1　右區' && (await text('[data-sb="1"]')) === '接發：我方 A', await text('[data-sb="0"]'));
  await page.click('#soft-tennis-override > summary');
  await page.click('#soft-tennis-override [data-value="2"]');
  check(`${tag} 手動指定：對方 2 發球`, (await text('[data-sb="0"]')) === '發球：對方 2　右區' && (await S()).match.rallies[0].override?.server === '2', await text('[data-sb="0"]'));
  await page.click('#soft-tennis-win-Opp');
  check(`${tag} 手動指定之後接著推（同一組兩分同一人發）`, (await text('[data-sb="0"]')) === '發球：對方 2　左區', await text('[data-sb="0"]'));
  // 復原「結束這一分」之後游標留在那一分：下一次按得分方是接著記，不會另開一個（review round 2）
  await page.click('#soft-tennis-mark-start'); await page.click('#soft-tennis-win-Us'); await page.click('#soft-tennis-undo');
  const n1 = (await S()).match.rallies.length;
  check(`${tag} 復原結束的動作後游標留在那一分`, (await S()).cur === n1 - 1 && !(await S()).match.rallies[n1 - 1].winner);
  await page.click('#soft-tennis-win-Us');
  check(`${tag} 再按得分方不會多出一個未完成的分`, (await S()).match.rallies.length === n1 && (await S()).match.rallies.every(r => r.winner));
  await page.click('#btn-home');

  // ---------- 逐拍：一個 6 拍的回合（第 6 拍用鍵盤完成）＋三條一致性提示 ----------
  await newMatch({ title: '<img src=x onerror=window.__pwned=1>逐拍', usName: '<b>藍</b>', mode: 'shot' });
  const addShot = async () => { await page.click('#soft-tennis-add-shot'); };
  const pickType = (t) => page.click(`#soft-tennis-shot-ed [data-value="${t}"]`);
  await addShot(); await pickType('上手平擊'); await page.click('#soft-tennis-court [data-zone="Us-8"]');
  await addShot(); await pickType('接發球');
  await addShot(); await pickType('正拍抽球');
  await addShot(); await pickType('反拍抽球');
  await addShot(); await pickType('攔截（前衛搶截）'); await page.click('#soft-tennis-court [data-zone="Us-2"]');
  check(`${tag} 逐拍：前衛位置的擊球在逐拍明細裡是「前衛」`, (await R(async () => { const m = await import('./js/sports/soft-tennis/derive.js'); const st = window.__motionlab.state['soft-tennis']; return m.deriveMatch(st.match)[0].shots[4].role; })) === '前衛');
  await page.click('.soft-tennis-end [data-value="1"]');
  check(`${tag} 記這一分是一發`, (await S()).match.rallies[0].serveNo === 1);
  // 第 6 拍用鍵盤：Enter 記一拍、5 落點、F 正手、U 我方得分
  await page.focus('body');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Enter');
  await page.keyboard.press('5');
  await page.keyboard.press('f');
  let r1 = (await S()).match.rallies[0];
  check(`${tag} 鍵盤完成第 6 拍（落點 5、正手）`, r1.shots.length === 6 && r1.shots[5].endZone === 5 && r1.shots[5].hand === 'FH', JSON.stringify(r1.shots[5]));
  await page.keyboard.press('u');
  r1 = (await S()).match.rallies[0];
  check(`${tag} 鍵盤 U 結束回合（我方得分）`, r1.winner === 'Us' && (await S()).cur == null);
  await page.keyboard.press('Control+z');
  check(`${tag} Ctrl+Z 復原`, (await S()).match.rallies[0].winner == null);
  await page.keyboard.press('Control+Shift+z');
  check(`${tag} Ctrl+Shift+Z 重做`, (await S()).match.rallies[0].winner === 'Us');
  check(`${tag} 名稱裡的標籤只當文字`, !(await R(() => window.__pwned)) && /<b>藍<\/b>/.test(await text('#soft-tennis-win-Us') || ''));
  // JSON 來回：匯出後再匯入，內容相同
  const dl3 = page.waitForEvent('download');
  await page.click('#soft-tennis-export-json');
  const jsonPath = path.join(OUT, `st_match_${W}.json`);
  await (await dl3).saveAs(jsonPath);
  const exported = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  await page.click('#btn-home');
  await page.setInputFiles('#soft-tennis-json-input', jsonPath);
  await page.waitForSelector('#soft-tennis-scorebar');
  const imported = (await S()).match;
  check(`${tag} JSON 來回相同`, JSON.stringify(imported.rallies) === JSON.stringify(exported.rallies) && imported.meta.title === exported.meta.title);
  await page.click('#btn-home');

  // ---------- 竄改過的檔案被拒絕，留在首頁 ----------
  const base = exported;
  const bads = [
    ['壞 JSON', '{"sport":'], ['陣列', '[]'], ['別的運動', { ...base, sport: 'tennis' }], ['新版本', { ...base, version: 9 }],
    ['賽別', { ...base, meta: { ...base.meta, discipline: 'ZZ' } }], ['局數制', { ...base, meta: { ...base.meta, scoring: { ...base.meta.scoring, games: 4 } } }],
    ['得分方', { ...base, rallies: [{ winner: 'X' }] }], ['落點', { ...base, rallies: [{ shots: [{ endZone: 0 }] }] }],
    ['球員', { ...base, rallies: [{ shots: [{ player: 'Z' }] }] }], ['發球次數', { ...base, rallies: [{ serveNo: 5 }] }],
  ];
  let rejected = 0;
  for (const [name, obj] of bads) {
    const p = path.join(OUT, `bad_${W}.json`);
    fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj));
    await page.setInputFiles('#soft-tennis-json-input', p);
    await page.waitForTimeout(150);
    const err = await R(() => { const e = document.querySelector('#home-error'); return e && !e.hidden ? e.textContent : ''; });
    const home = (await visibleView()).includes('view-home');
    if (err && /不能載入/.test(err) && home) rejected++; else console.log('   沒被拒絕：', name, err);
  }
  check(`${tag} 10 種竄改過的檔案都被拒絕並留在首頁`, rejected === bads.length, `${rejected}/${bads.length}`);
  // ---------- 不是影片的檔案 ----------
  await page.setInputFiles('#file-input', { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await page.waitForTimeout(200);
  check(`${tag} 選到不是影片的檔案：留在首頁並說明`, /不是影片/.test(await text('#home-error') || ''));
  // ---------- 用影片 ----------
  if (process.env.VIDEO && fs.existsSync(process.env.VIDEO)) {
    await page.setInputFiles('#file-input', process.env.VIDEO);
    await page.waitForSelector('#soft-tennis-setup-form');
    await page.click('#soft-tennis-btn-start');
    await page.waitForSelector('#soft-tennis-video-el');
    await page.evaluate(() => { const v = document.querySelector('#soft-tennis-video-el'); v.currentTime = 2.5; });
    await page.waitForTimeout(400);
    await page.click('#soft-tennis-mark-start');
    const t = (await S()).match.rallies[0].tStart;
    check(`${tag} 影片：回合開始記到影片時間`, Math.abs(t - 2.5) < 0.1, String(t));
    await page.click('#btn-home');
  }
  // ---------- 切換運動 ----------
  await R(() => window.__motionlab.setSport('tennis'));
  await page.waitForTimeout(300);
  await R(() => window.__motionlab.setSport('soft-tennis'));
  await page.waitForSelector('#soft-tennis-btn-novideo');
  check(`${tag} 切到網球再切回來正常`, (await R(() => window.__motionlab.state.sport)) === 'soft-tennis');
  check(`${tag} 沒有主控台錯誤`, !errors.length, errors.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  for (const [w, h] of VIEWPORTS) await run(w, h);
  console.log(`\n${pass} 通過，${fail} 失敗（截圖：${OUT}）`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
