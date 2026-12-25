// 端對端：匹克球的比賽標記（docs/racket-variants/SPEC.md 6.4）。
// 用法：node tools/e2e_pickleball.cjs [輸出資料夾]   （先啟動 node tools/serve.mjs <port> .，並設定 URL=http://localhost:<port>/index.html）
//       VIEWPORTS="400x860,1280x900"
//       VIDEO=<影片檔>：可選；有給才跑「影片模式」那幾項（每種螢幕多幾項），沒給時總數少幾項、不算失敗（預設兩種都跑）
// 報分、發球者、發球區、接發者的預期值是手算的（和 tests/unit/pickleball-checks.mjs 的手算表相同）。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pickleball-'));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };

// 手算：發球方得分制雙打（報分、發球者、第幾發球員、發球區、接發者、之後換發球權）
const SIDEOUT = { seq: 'UUOOUOUUOOOUOO', rows: [
  ['0-0-2', 'A', 2, '右區', '1'], ['1-0-2', 'A', 2, '左區', '2'], ['2-0-2', 'A', 2, '右區', '1'], ['0-2-1', '1', 1, '右區', 'A'],
  ['1-2-1', '1', 1, '左區', 'B'], ['1-2-2', '2', 2, '右區', 'A'], ['2-2-2', '2', 2, '左區', 'B'], ['2-2-1', 'A', 1, '右區', '1'],
  ['3-2-1', 'A', 1, '左區', '2'], ['3-2-2', 'B', 2, '右區', '1'], ['2-3-1', '1', 1, '右區', 'B'], ['3-3-1', '1', 1, '左區', 'A'],
  ['3-3-2', '2', 2, '右區', 'B'], ['4-3-2', '2', 2, '左區', 'A']] };
const RALLY = { seq: 'UUOOUOUO', rows: [['0-0', 'A', '右區', '1'], ['1-0', 'B', '左區', '2'], ['2-0', 'A', '右區', '1'], ['1-2', '2', '左區', 'B'],
  ['2-2', '1', '右區', 'A'], ['3-2', 'B', '左區', '2'], ['3-3', '2', '左區', 'B'], ['4-3', 'A', '右區', '1']] };

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
  // 這個運動依上線門檻先隱藏（manifest status 'planned'）：測試時用 page.route 把 manifest 暫時改成 beta（不改任何程式檔），才能走完整流程
  await ctx.route('**/js/sports/pickleball/manifest.js', async (route) => {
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
  const S = () => R(() => window.__motionlab.state.pickleball);
  const text = (sel) => page.$eval(sel, e => e.textContent.trim()).catch(() => null);
  const visibleView = () => R(() => [...document.querySelectorAll('main > .view, main > section.view')].filter(v => !v.hidden).map(v => v.id));

  await page.goto(URL0);
  await R(() => localStorage.clear());
  await page.goto(URL0 + '?sport=pickleball');
  await page.waitForSelector('#pickleball-btn-novideo');
  check(`${tag} 首頁：選擇器上有匹克球、按鈕都在`, (await R(() => !!document.querySelector('[data-sport-btn="pickleball"]'))) && !!(await page.$('label[for="pickleball-json-input"]')) && (await text('label[for="file-input"]')) === '標記比賽（選影片）');
  check(`${tag} 首頁：揮拍分析標示尚未開放`, /揮拍分析還沒開放/.test(await text('.pickleball-swing-note') || ''));
  check(`${tag} 首頁不溢出`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `pb_home_${W}.png`), fullPage: true });

  // ---------- 示範 ----------
  await page.click('#btn-demo');
  await page.waitForSelector('#pickleball-scorebar');
  const st0 = await S();
  check(`${tag} 示範：載入模擬資料並標示`, st0.demo && st0.match.rallies.length > 30 && /模擬資料/.test(await text('#pickleball-scorebar')));
  await page.screenshot({ path: path.join(OUT, `pb_tag_demo_${W}.png`), fullPage: false });
  await page.click('#pickleball-to-analysis');
  await page.waitForSelector('.pickleball-sections .pickleball-sec');
  const secs = await R(() => [...document.querySelectorAll('.pickleball-sections .pickleball-sec')].map(s => ({ t: s.dataset.sec, n: s.textContent.length })));
  check(`${tag} 分析頁：每一區都有內容（${secs.length} 區）`, secs.length >= 10 && secs.every(s => s.n > 12), secs.filter(s => s.n <= 12).map(s => s.t).join(','));
  check(`${tag} 分析頁不溢出`, (await overflow()) <= 0, String(await overflow()));
  const before = await text('[data-sec="總覽"]');
  await page.selectOption('#pickleball-f-game', '1');
  const after = await text('[data-sec="總覽"]');
  check(`${tag} 篩選（第 1 局）改變數字`, before !== after);
  await page.selectOption('#pickleball-f-game', '');
  const ids = await page.$eval('[data-sec="發球輪"] .pickleball-num', b => b.dataset.ids.split(','));
  await page.click('[data-sec="發球輪"] .pickleball-num');
  const drill = await R(() => [...document.querySelectorAll('#pickleball-drill [data-drill]')].map(b => b.dataset.drill));
  check(`${tag} 點數字回到回合清單（${drill.length} 個）`, drill.length === ids.length && drill[0] === ids[0]);
  await page.click(`#pickleball-drill [data-drill="${drill[0]}"]`);
  check(`${tag} 點清單裡的回合回到標記畫面並選到它`, /正在修改/.test(await text('#pickleball-ed-title')) && (await text('#pickleball-ed-title')).startsWith(drill[0]));
  await page.click('#pickleball-to-analysis');
  await page.screenshot({ path: path.join(OUT, `pb_analysis_${W}.png`), fullPage: true });
  const dl = page.waitForEvent('download');
  await page.click('#pickleball-csv-rallies');
  const csvPath = path.join(OUT, `pb_rallies_${W}.csv`);
  await (await dl).saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, 'utf8');
  check(`${tag} 回合總表 CSV 表頭正確`, csv.startsWith('\uFEFFGame_No,Call,Rally_ID,Serve_Team,Server,Server_No,Serve_Court,Receiver,Total_Shots,Duration_Sec,Winner,Point_Scored,Side_Out,End_Type,Error_Reason,Key_Player,Score_After'));
  const dl2 = page.waitForEvent('download');
  await page.click('#pickleball-csv-shots');
  const shotPath = path.join(OUT, `pb_shots_${W}.csv`);
  await (await dl2).saveAs(shotPath);
  check(`${tag} 逐拍明細 CSV 表頭正確`, fs.readFileSync(shotPath, 'utf8').startsWith('\uFEFFRally_ID,Shot_No,Hitter,Start_Zone,End_Zone,Shot_Type,Contact,Hand,Direction,Initiative,Time_Sec'));
  await page.click('#btn-home');

  // ---------- 不用影片：發球方得分制雙打 14 回合（只記回合） ----------
  async function newMatch(opts) {
    await page.click('#pickleball-btn-novideo');
    await page.waitForSelector('#pickleball-setup-form');
    await page.fill('[name="title"]', opts.title);
    if (opts.usName) await page.fill('[name="usName"]', opts.usName);
    await page.selectOption('[name="discipline"]', opts.discipline || 'XD');
    await page.selectOption('[name="mode"]', opts.mode || 'rally');
    if (opts.scMode) await page.selectOption('#pickleball-sc_mode', opts.scMode);
    await page.click('#pickleball-btn-start');
    await page.waitForSelector('#pickleball-scorebar');
  }
  const sb = async () => ({ call: await text('#pickleball-call'), l0: await text('[data-sb="0"]'), l1: await text('[data-sb="1"]') });
  await newMatch({ title: '報分測試' });
  let bad = [];
  for (let i = 0; i < SIDEOUT.rows.length; i++) {
    const [call, server, no, court, recv] = SIDEOUT.rows[i];
    const s = await sb();
    const want0 = `發球：${server === 'A' || server === 'B' ? '我方' : '對方'} ${server}（第 ${no} 發球員）　${court}`;
    const want1 = `接發：${recv === 'A' || recv === 'B' ? '我方' : '對方'} ${recv}`;
    if (s.call !== `報分 ${call}` || s.l0 !== want0 || s.l1 !== want1) bad.push(`第 ${i + 1} 分：${JSON.stringify(s)}`);
    await page.click(SIDEOUT.seq[i] === 'U' ? '#pickleball-win-Us' : '#pickleball-win-Opp');
  }
  check(`${tag} 發球方得分制雙打 14 回合：畫面上的報分、發球者、發球區、接發者都和手算相同`, !bad.length, bad.slice(0, 3).join(' | '));
  const sideOuts = (await S()).match.rallies.length;
  check(`${tag} 14 回合都記下來`, sideOuts === 14);
  // 改、刪、插入、復原與重做
  await page.click('[data-rally="R003"] .pickleball-rally-main');
  await page.click('#pickleball-win-Us');
  check(`${tag} 改 R003 的得分方 → 之後的報分重算`, (await S()).match.rallies[2].winner === 'Us' && /2-0-2|3-0-2/.test(await text('[data-rally="R004"] .pickleball-r-call')));
  await page.click('#pickleball-undo');
  check(`${tag} 復原`, (await S()).match.rallies[2].winner === 'Opp' && (await text('[data-rally="R004"] .pickleball-r-call')) === '0-2-1');
  await page.click('#pickleball-redo');
  check(`${tag} 重做`, (await S()).match.rallies[2].winner === 'Us');
  await page.click('#pickleball-undo');
  await page.click('[data-rally="R005"] [data-act="insert"]');
  check(`${tag} 插入一回合`, (await S()).match.rallies.length === 15);
  await page.click('[data-rally="R005"] [data-act="del"]');
  check(`${tag} 刪除一回合`, (await S()).match.rallies.length === 14 && (await text('[data-rally="R014"] .pickleball-r-call')) === '4-3-2');
  check(`${tag} 標記畫面不溢出`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `pb_tag_${W}.png`), fullPage: false });
  // 重新整理後還在
  const mid = (await S()).match.id;
  await page.goto(URL0 + '?sport=pickleball');
  await page.waitForSelector(`#pickleball-saved [data-id="${mid}"]`);
  await page.click(`#pickleball-saved [data-id="${mid}"] [data-act="open"]`);
  await page.waitForSelector('#pickleball-scorebar');
  check(`${tag} 重新整理後紀錄還在（14 回合）`, (await S()).match.rallies.length === 14 && (await text('#pickleball-call')) === '報分 5-3-2');
  await page.click('#btn-home');

  // ---------- 每球得分制 8 回合 ----------
  await newMatch({ title: '每球得分制', discipline: 'MD', scMode: 'rally' });
  bad = [];
  for (let i = 0; i < RALLY.rows.length; i++) {
    const [call, server, court, recv] = RALLY.rows[i];
    const s = await sb();
    const want0 = `發球：${server === 'A' || server === 'B' ? '我方' : '對方'} ${server}　${court}`;
    if (s.call !== `報分 ${call}` || s.l0 !== want0 || s.l1 !== `接發：${recv === 'A' || recv === 'B' ? '我方' : '對方'} ${recv}`) bad.push(`第 ${i + 1} 分：${JSON.stringify(s)}`);
    await page.click(RALLY.seq[i] === 'U' ? '#pickleball-win-Us' : '#pickleball-win-Opp');
  }
  check(`${tag} 每球得分制 8 回合：畫面和手算相同`, !bad.length, bad.slice(0, 3).join(' | '));
  await page.click('#btn-home');

  // ---------- 一次按鍵＝一步復原；開局安排；手動指定發球者（review round 1） ----------
  await newMatch({ title: '手動指定' });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('u'); await page.keyboard.press('i');
  await page.click('#pickleball-undo');
  let ms = (await S()).match;
  check(`${tag} 一次按鍵＝一步復原，不留空的回合`, ms.rallies.length === 1 && ms.rallies.every(r => r.winner));
  await page.click('#pickleball-undo');
  await page.click('#pickleball-gamearr > summary');
  await page.click('#pickleball-gamearr [data-value="Opp"]');
  await page.click('#pickleball-gamearr [data-value="2"]');
  check(`${tag} 開局安排：對方先發、對方 2 站右區`, (await text('[data-sb="0"]')) === '發球：對方 2（第 2 發球員）　右區' && (await S()).match.games[0].serveTeam === 'Opp', await text('[data-sb="0"]'));
  await page.click('#pickleball-override > summary');
  await page.click('#pickleball-override [data-value="Us"]');
  await page.click('#pickleball-override [data-value="B"]');
  check(`${tag} 手動指定：我方 B 發球（局開始，站右區）`, (await text('[data-sb="0"]')) === '發球：我方 B（第 2 發球員）　右區' && (await text('[data-sb="1"]')) === '接發：對方 2' && (await S()).match.rallies[0].override?.server === 'B', `${await text('[data-sb="0"]')} / ${await text('[data-sb="1"]')}`);
  await page.click('#pickleball-win-Us');
  check(`${tag} 手動指定之後接著推`, (await text('[data-sb="0"]')) === '發球：我方 B（第 2 發球員）　左區', await text('[data-sb="0"]'));
  // 復原「結束這一分」之後游標留在那一分：下一次按得分方是接著記，不會另開一個（review round 2）
  await page.click('#pickleball-mark-start'); await page.click('#pickleball-win-Us'); await page.click('#pickleball-undo');
  const n1 = (await S()).match.rallies.length;
  check(`${tag} 復原結束的動作後游標留在那一分`, (await S()).cur === n1 - 1 && !(await S()).match.rallies[n1 - 1].winner);
  await page.click('#pickleball-win-Us');
  check(`${tag} 再按得分方不會多出一個未完成的分`, (await S()).match.rallies.length === n1 && (await S()).match.rallies.every(r => r.winner));
  await page.click('#btn-home');

  // ---------- 逐拍：一個 6 拍的回合（第 6 拍用鍵盤完成）＋三條一致性提示 ----------
  await newMatch({ title: '<img src=x onerror=window.__pwned=1>逐拍', usName: '<b>藍</b>', mode: 'shot' });
  const addShot = async () => { await page.click('#pickleball-add-shot'); };
  const pickType = (t) => page.click(`#pickleball-shot-ed [data-value="${t}"]`);
  // 第 1 拍：發球，起點我方 8，落點對方 2（廚房）→ 發球落在廚房的提示
  await addShot(); await pickType('高深發球'); await page.click('#pickleball-court [data-zone="Us-8"]'); await page.click('#pickleball-court [data-zone="Opp-2"]');
  let notes = await text('#pickleball-notes');
  check(`${tag} 提示：發球落在廚房`, /發球落在非截擊區/.test(notes || ''));
  await page.click('#pickleball-court [data-zone="Opp-8"]');
  // 第 2 拍：回發球記成截擊 → 兩跳規則提示
  await addShot(); await pickType('回發球（深）'); await page.click('#pickleball-shot-ed [data-value="截擊（不落地）"]');
  notes = await text('#pickleball-notes');
  check(`${tag} 提示：兩跳規則`, /兩跳規則/.test(notes || ''));
  await page.click('#pickleball-shot-ed [data-value="截擊（不落地）"]');   // 取消
  await addShot(); await pickType('第三拍小球');
  // 第 4 拍：在廚房內截擊 → 提示
  await addShot(); await pickType('截擊'); await page.click('#pickleball-shot-ed [data-value="截擊（不落地）"]'); await page.click('#pickleball-court [data-zone="Opp-2"]');
  notes = await text('#pickleball-notes');
  check(`${tag} 提示：非截擊區內截擊`, /非截擊區內截擊/.test(notes || ''));
  await addShot(); await pickType('丁克（網前小球）');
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
  check(`${tag} 名稱裡的標籤只當文字`, !(await R(() => window.__pwned)) && /<b>藍<\/b>/.test(await text('#pickleball-win-Us') || ''));
  // JSON 來回：匯出後再匯入，內容相同
  const dl3 = page.waitForEvent('download');
  await page.click('#pickleball-export-json');
  const jsonPath = path.join(OUT, `pb_match_${W}.json`);
  await (await dl3).saveAs(jsonPath);
  const exported = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  await page.click('#btn-home');
  await page.setInputFiles('#pickleball-json-input', jsonPath);
  await page.waitForSelector('#pickleball-scorebar');
  const imported = (await S()).match;
  check(`${tag} JSON 來回相同`, JSON.stringify(imported.rallies) === JSON.stringify(exported.rallies) && imported.meta.title === exported.meta.title);
  await page.click('#btn-home');

  // ---------- 竄改過的檔案被拒絕，留在首頁 ----------
  const base = exported;
  const bads = [
    ['壞 JSON', '{"sport":'], ['陣列', '[]'], ['別的運動', { ...base, sport: 'tennis' }], ['新版本', { ...base, version: 9 }],
    ['賽別', { ...base, meta: { ...base.meta, discipline: 'ZZ' } }], ['分數', { ...base, meta: { ...base.meta, scoring: { ...base.meta.scoring, points: 13 } } }],
    ['得分方', { ...base, rallies: [{ winner: 'X' }] }], ['落點', { ...base, rallies: [{ shots: [{ endZone: 0 }] }] }],
    ['球員', { ...base, rallies: [{ shots: [{ player: 'Z' }] }] }], ['技術', { ...base, rallies: [{ shots: [{ type: '殺球' }] }] }],
  ];
  let rejected = 0;
  for (const [name, obj] of bads) {
    const p = path.join(OUT, `bad_${W}.json`);
    fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj));
    await page.setInputFiles('#pickleball-json-input', p);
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
    await page.waitForSelector('#pickleball-setup-form');
    await page.click('#pickleball-btn-start');
    await page.waitForSelector('#pickleball-video-el');
    await page.evaluate(() => { const v = document.querySelector('#pickleball-video-el'); v.currentTime = 2.5; });
    await page.waitForTimeout(400);
    await page.click('#pickleball-mark-start');
    const t = (await S()).match.rallies[0].tStart;
    check(`${tag} 影片：回合開始記到影片時間`, Math.abs(t - 2.5) < 0.1, String(t));
    await page.click('#btn-home');
  }
  // ---------- 切換運動 ----------
  await R(() => window.__motionlab.setSport('tennis'));
  await page.waitForTimeout(300);
  await R(() => window.__motionlab.setSport('pickleball'));
  await page.waitForSelector('#pickleball-btn-novideo');
  check(`${tag} 切到網球再切回來正常`, (await R(() => window.__motionlab.state.sport)) === 'pickleball');
  check(`${tag} 沒有主控台錯誤`, !errors.length, errors.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  for (const [w, h] of VIEWPORTS) await run(w, h);
  console.log(`\n${pass} 通過，${fail} 失敗（截圖：${OUT}）`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
