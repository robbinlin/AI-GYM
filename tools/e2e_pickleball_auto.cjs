// 端對端：匹克球自動分析雙打影片（docs/SPORTS_SCIENCE_SPEC.md C、D.4 驗收第 3、4 點）。
// 用法：node tools/e2e_pickleball_auto.cjs [輸出資料夾]   （先啟動 node tools/serve.mjs <port> .，並設定 URL=http://localhost:<port>/index.html）
//       VIEWPORTS="400x860,1280x900"；需要 ffmpeg。
//       REAL=<影片檔> REAL_CALIB=<校正點 JSON> REAL_T0= REAL_T1=：另外用真實影片跑一次完整的觀測（偵測器＋姿勢，很慢），只報告數字，不算通過或失敗。
// 這個運動依上線門檻先隱藏（manifest 'planned'），自動分析的入口也關著（auto-gates.js 的 AUTO_ENTRY）：
//   1. 不改任何東西：運動選擇器看不到匹克球、?sport=pickleball 的既有行為不變；
//   2. 只把 manifest 改成 beta（page.route）：標記照常、自動分析的入口不出現；
//   3. 兩個都改（page.route，只在瀏覽器裡）：走完 校正（合成的球場影片：點一個點、整組點、點反了自動對調）→ 分析（模擬觀察：
//      羽球的模擬器產生觀測，經測試入口送進核心）→ 結果（3D 重播、統計）→ 併入標記 → 標記的分析頁「自動分析（位置）」→ 回到結果。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pickleball-auto-'));
const URL0 = (process.env.URL || 'http://localhost:8951/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
const GL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'];
const NOISE = /XNNPACK|GL Driver|GPU stall|WebGL: INVALID_|Automatic fallback to software WebGL|GL version|gl_context|OpenGL|net::ERR_/;
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };

async function patchBeta(ctx) {
  await ctx.route('**/js/sports/pickleball/manifest.js', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()).replace(/^(\s*)status: 'planned',/m, "$1status: 'beta',") });
  });
}
async function patchAuto(ctx) {
  await ctx.route('**/js/sports/pickleball/auto-gates.js', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()).replace(/^export const AUTO_ENTRY = false;/m, 'export const AUTO_ENTRY = true;') });
  });
}
function watch(page) {
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !NOISE.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  return errors;
}

/** 合成的匹克球場影片（1280×720，模擬相機 'high'，4 秒）：背景在瀏覽器裡畫（投影用核心），ffmpeg 轉成 MP4。回傳 { file, points }。 */
async function makeVideo(browser) {
  const page = await browser.newPage();
  await page.goto(URL0);
  const scene = await page.evaluate(async () => {
    const sim = await import('./js/sports/badminton/auto/sim.js');
    const A = await import('./js/sports/pickleball/auto-analyze.js');
    const C = await import('./js/sports/pickleball/court.js');
    const { project } = await import('./js/sports/volleyball/calib.js');
    const cam = sim.simCamera('high');
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
    const g = c.getContext('2d');
    g.fillStyle = '#3d6b4f'; g.fillRect(0, 0, 1280, 720);
    const P = (x, y) => project(cam, [x, y, 0]);
    g.fillStyle = '#2c4c86'; g.beginPath();
    for (const [x, y] of [[-C.HALF_W, -C.HALF_LEN], [C.HALF_W, -C.HALF_LEN], [C.HALF_W, C.HALF_LEN], [-C.HALF_W, C.HALF_LEN]]) { const q = P(x, y); g.lineTo(q[0], q[1]); }
    g.fill();
    for (const s of A.AUTO.projectLines(cam, 4)) { g.strokeStyle = s.kind === 'net' ? '#dddddd' : '#f4f4f4'; g.lineWidth = 3; g.beginPath(); g.moveTo(...s.a); g.lineTo(...s.b); g.stroke(); }
    const points = C.landmarks().map(l => { const q = project(cam, l.p); return q && q[0] >= 0 && q[0] <= 1280 && q[1] >= 0 && q[1] <= 720 ? { id: l.id, u: +q[0].toFixed(1), v: +q[1].toFixed(1) } : null; }).filter(Boolean);
    return { png: c.toDataURL('image/png'), points };
  });
  await page.close();
  const bg = path.join(OUT, 'pba-bg.png');
  fs.writeFileSync(bg, Buffer.from(scene.png.split(',')[1], 'base64'));
  const file = path.join(OUT, 'pba-court.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-loop', '1', '-framerate', '25', '-i', bg, '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  return { file, points: scene.points };
}

async function hiddenChecks(browser, W, H) {
  const tag = `${W}×${H}`;
  for (const [label, beta] of [['不改任何東西', false], ['只把運動改成 beta', true]]) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H } });
    if (beta) await patchBeta(ctx);
    const page = await ctx.newPage();
    const errors = watch(page);
    await page.goto(URL0 + '?sport=pickleball');
    await page.waitForTimeout(1200);
    const sel = await page.evaluate(() => !!document.querySelector('[data-sport-btn="pickleball"]'));
    if (!beta) check(`${tag} 隱藏（${label}）：運動選擇器看不到匹克球`, !sel);
    else {
      await page.waitForSelector('#pickleball-btn-novideo');
      await page.waitForTimeout(800);
      check(`${tag} 隱藏（${label}）：標記照常，自動分析的入口不出現`, sel && !(await page.$('#pickleball-auto-entry')) && !(await page.$('#pickleball-auto-input')));
      check(`${tag} 隱藏（${label}）：沒有登記自動分析的畫面`, !(await page.$('#view-pickleball-auto')));
    }
    check(`${tag} 隱藏（${label}）：沒有主控台錯誤`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
}

async function run(browser, W, H, video) {
  const tag = `${W}×${H}`;
  console.log(`\n== ${tag} ==`);
  await hiddenChecks(browser, W, H);
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000 });
  await patchBeta(ctx); await patchAuto(ctx);
  const page = await ctx.newPage();
  const errors = watch(page);
  const R = (fn, a) => page.evaluate(fn, a);
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  const text = (sel) => page.$eval(sel, e => e.textContent).catch(() => '');
  await page.goto(URL0);
  await R(() => localStorage.clear());
  await page.goto(URL0 + '?sport=pickleball');
  await page.waitForSelector('#pickleball-auto-entry', { timeout: 15000 });
  check(`${tag} 首頁：自動分析的入口（只有兩個開關都打開時）`, /固定機位/.test(await text('#pickleball-auto-entry')) && /不判斷誰擊球/.test(await text('#pickleball-auto-entry')));
  check(`${tag} 首頁不溢出`, (await overflow()) <= 0);

  // ---------- 校正（合成的球場影片） ----------
  await page.setInputFiles('#pickleball-auto-input', video.file);
  await page.waitForSelector('#pickleball-auto-seg-next', { timeout: 20000 });
  check(`${tag} 選片段：預設整段`, /分析 0:00\.0–0:0[34]/.test(await text('#pickleball-auto-seg-msg')), await text('#pickleball-auto-seg-msg'));
  await page.click('#pickleball-auto-seg-next');
  await page.waitForSelector('#pickleball-calib-canvas', { timeout: 20000 });
  check(`${tag} 校正：還沒點時說明還需要幾個點`, /還需要 4 個地面點/.test(await text('#pickleball-calib-verdict')));
  // 點一個點：選「近端底線・左角」，在畫面上那個位置點一下
  const p0 = video.points.find(p => p.id === 'cornerN-') || video.points[0];
  await page.click(`[data-lm="${p0.id}"]`);
  const box = await page.$eval('#pickleball-calib-canvas', c => { const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  await page.mouse.click(box.x + p0.u / 1280 * box.w, box.y + p0.v / 720 * box.h);
  const st1 = await R(() => window.__motionlab.state.pickleball.auto.test.calibUI.getState().points);
  const got = st1.find(p => p.id === p0.id);
  check(`${tag} 校正：點一下就放好那個地標（誤差 < 3 px）`, got && Math.hypot(got.u - p0.u, got.v - p0.v) < 3, JSON.stringify(got));
  check(`${tag} 校正：放好之後自動換到下一個地標`, await R((id) => document.querySelector('[data-lm][aria-pressed="true"]')?.dataset.lm !== id, p0.id));
  await R((pts) => window.__motionlab.state.pickleball.auto.test.calibUI.setPoints(pts), video.points);
  const lvl = await page.$eval('#pickleball-calib-verdict', e => e.dataset.level);
  check(`${tag} 校正：整組點 → 對得很準`, lvl === 'good', `${lvl} ${await text('#pickleball-calib-verdict')}`);
  check(`${tag} 校正：可以開始分析`, !(await page.$eval('#pickleball-auto-calib-go', b => b.disabled)));
  // 點反了：左右對調
  const flipped = video.points.map(p => ({ ...p, id: p.id.replace(/[+-]$/, (m) => (m === '+' ? '-' : '+')) }));
  await R((pts) => window.__motionlab.state.pickleball.auto.test.calibUI.setPoints(pts), flipped);
  check(`${tag} 校正：點標反了（左右）→ 自動對調並說明`, /反了.*自動改成/.test(await text('#pickleball-calib-relabel')) && (await page.$eval('#pickleball-calib-verdict', e => e.dataset.level)) === 'good');
  const fixed = await R(() => window.__motionlab.state.pickleball.auto.test.calibUI.getState().points);
  check(`${tag} 校正：對調之後的點和原本的地標相同`, video.points.every(p => fixed.some(q => q.id === p.id && Math.abs(q.u - p.u) < 0.01)));
  // 近遠對調
  const swapped = video.points.map(p => ({ ...p, id: p.id.startsWith('post') ? p.id : p.id.replace(/([NF])([+-]?)$/, (_, e, s) => (e === 'N' ? 'F' : 'N') + s) }));
  await R((pts) => window.__motionlab.state.pickleball.auto.test.calibUI.setPoints(pts), swapped);
  check(`${tag} 校正：點標反了（近遠）→ 自動對調並說明`, /反了/.test(await text('#pickleball-calib-relabel')) && (await page.$eval('#pickleball-calib-verdict', e => e.dataset.level)) === 'good');
  check(`${tag} 校正畫面不溢出`, (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: path.join(OUT, `pba_calib_${W}.png`), fullPage: true });

  // ---------- 分析（模擬觀察） ----------
  await R(async () => {
    const sim = await import('./js/sports/badminton/auto/sim.js');
    const o = sim.simulateObservations({ seed: 5, rallies: 6, camera: 'high', discipline: 'MD', nearTeam: 'Us' });
    window.__pbSimTruth = o.truth.rallies.length;
    window.__motionlab.state.pickleball.auto.test.inject({ frames: o.frames, width: 1280, height: 720, fps: o.fps, audio: o.audio, nearTeam: 'Us' });
  });
  await page.waitForSelector('#pickleball-auto-results', { timeout: 30000 });
  await page.waitForTimeout(500);
  const resText = await text('#pickleball-auto-results');
  check(`${tag} 結果：固定的「自動結果是估計」說明與「模擬資料」標示`, /自動結果是估計/.test(resText) && /不畫球/.test(resText) && /模擬資料/.test(resText));
  check(`${tag} 結果：四位球員各一張卡`, (await page.$$eval('#pickleball-auto-players [data-player]', r => r.length)) === 4);
  const nEst = await page.$$eval('#pickleball-auto-results .est-estimate', r => r.length);
  check(`${tag} 結果：數字帶「估計」標籤與 ±（${nEst} 格）`, nEst >= 8 && (await page.$$eval('#pickleball-auto-results .est-estimate .est-pm', r => r.length)) >= 4);
  check(`${tag} 結果：兩隊合計（進入非截擊區、移動距離都有估計與 ±）`, (await page.$$eval('#pickleball-auto-teams [data-team-total]', r => r.length)) === 2 && (await page.$$eval('#pickleball-auto-teams .est-pm', r => r.length)) >= 2);
  check(`${tag} 結果：說明甲乙是誰、兩條軌跡可能對調`, /片段開始時站在那一隊左邊/.test(await text('#pickleball-auto-identity')) && /可能對調/.test(await text('#pickleball-auto-identity')));
  const swapInfo = await R(() => { const v = window.__motionlab.state.pickleball.auto.test.view.metrics; return Object.fromEntries(['Us', 'Opp'].map(t => [t, v.teams[t].split])); });
  const hiddenOk = await page.evaluate((sw) => ['Us', 'Opp'].every(t => sw[t] || [...document.querySelectorAll(`#pickleball-auto-players [data-player^="${t}"]`)].every(c => /只看兩人合計/.test(c.textContent))), swapInfo);
  check(`${tag} 結果：有身分互換風險的隊，個人的次數與距離不分開列`, hiddenOk, JSON.stringify(swapInfo));
  check(`${tag} 結果：距離的 ± 說明含模型誤差`, /模型誤差/.test(resText));
  check(`${tag} 結果：沒有 NaN、undefined、Infinity`, !/NaN|undefined|Infinity/.test(resText));
  check(`${tag} 結果：沒有任何違規判定的字眼`, !/違規|犯規/.test(resText));
  check(`${tag} 結果：搭檔間距（兩隊）、速度區間、回合`, (await page.$$eval('#pickleball-auto-partners [data-team]', r => r.length)) === 2 && !!(await page.$('#pickleball-auto-zones')) && (await page.$$eval('#pickleball-auto-rallies li', r => r.length)) >= 1);
  check(`${tag} 結果：自動切分的回合標「建議」`, (await page.$$eval('#pickleball-auto-rallies li', r => r.every(li => /建議/.test(li.textContent)))));
  const info0 = await R(() => window.__motionlab.state.pickleball.auto.test.view.viewer?.info?.() || null);
  check(`${tag} 3D 重播：四位球員`, info0 && info0.players === 4, JSON.stringify(info0));
  // 拖時間軸：3D 跟著換時間；球一律不畫
  const span = await page.$eval('#pickleball-auto-time', e => [+e.min, +e.max]);
  let ballSeen = false;
  for (const f of [0.2, 0.45, 0.7, 0.9]) {
    await page.$eval('#pickleball-auto-time', (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input')); }, span[0] + (span[1] - span[0]) * f);
    const inf = await R(() => window.__motionlab.state.pickleball.auto.test.view.viewer.info());
    if (inf.ball) ballSeen = true;
  }
  const info1 = await R(() => window.__motionlab.state.pickleball.auto.test.view.viewer.info());
  check(`${tag} 3D 重播：拖時間軸會跟著換時間`, Math.abs(info1.t - (span[0] + (span[1] - span[0]) * 0.9)) < 0.1, JSON.stringify(info1));
  check(`${tag} 3D 重播：從頭到尾沒有畫球`, !ballSeen);
  await page.click('#pickleball-auto-results [data-preset="side"]');
  check(`${tag} 3D 重播：換視角`, (await R(() => window.__motionlab.state.pickleball.auto.test.view.viewer.info().preset)) === 'side' || info0.kind !== '3d');
  await page.click('#pickleball-auto-play'); await page.waitForTimeout(600); await page.click('#pickleball-auto-play');
  const info2 = await R(() => window.__motionlab.state.pickleball.auto.test.view.viewer.info());
  check(`${tag} 3D 重播：沒有影片時用自己的時鐘播放`, info2.t !== info1.t, `${info1.t} → ${info2.t}`);
  check(`${tag} 結果：沒有人工標記的落點時，說明為什麼沒有球`, /球沒有被偵測/.test(resText) && !(await page.$('#pickleball-auto-arcs')));
  // 公式的展開
  await page.click('#pickleball-auto-teams .est-detail summary');
  check(`${tag} 結果：點「公式」看得到算法與 ±`, /± 是誤差傳遞算出來的/.test(await text('#pickleball-auto-teams .est-detail[open]')));
  check(`${tag} 結果畫面不溢出`, (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: path.join(OUT, `pba_results_${W}.png`), fullPage: true });
  const nRallies = await page.$$eval('#pickleball-auto-rallies li', r => r.length);

  // ---------- 併入標記 ----------
  await page.click('#pickleball-auto-merge');
  await page.waitForSelector('#pickleball-scorebar', { timeout: 10000 });
  const tagState = await R(() => window.__motionlab.state.pickleball.match);
  check(`${tag} 併入：打開標記畫面、${nRallies} 個回合都在、沒有得分方、備註寫明是自動的`, tagState.rallies.length === nRallies && tagState.rallies.every(r => r.winner == null && /自動切分/.test(r.note)) && tagState.rallies.every(r => Number.isFinite(r.tStart) && Number.isFinite(r.tEnd)));
  check(`${tag} 併入：存到裝置上的標記紀錄`, await R((id) => Object.keys(localStorage).some(k => k.startsWith('motionlab.pickleball.matches.') && localStorage.getItem(k).includes(id)), tagState.id));
  // 標一回合的得分方，再到分析頁
  await page.click('#pickleball-list [data-rally] .pickleball-rally-main');
  await page.click('#pickleball-win-Us');
  await page.click('#pickleball-to-analysis');
  await page.waitForSelector('[data-sec="自動分析（位置）"]', { timeout: 10000 });
  const secText = await text('[data-sec="自動分析（位置）"]');
  check(`${tag} 標記的分析頁：多一區「自動分析（位置）」（用標記的回合時間）`, /有時間的回合/.test(secText) && /到網前：標記的與位置的/.test(secText));
  check(`${tag} 標記的分析頁：沒有起點格時說明還不能比`, /還沒有可以比的回合/.test(secText));
  check(`${tag} 標記的分析頁：自動補上的回合時間是估計（± 0.5 秒），不是量測`, /自動切分補上的/.test(secText) && /含自動切分/.test(secText) && !/人工標記）/.test(secText)
    && (await page.$$eval('[data-sec="自動分析（位置）"] .est-estimate .est-pm', r => r.length)) >= 3 && (await page.$$eval('[data-sec="自動分析（位置）"] .est-measure', r => r.length)) === 0);
  check(`${tag} 標記的分析頁：既有的區塊都還在（≥ 11 區）`, (await page.$$eval('.pickleball-sections .pickleball-sec', s => s.length)) >= 11);
  check(`${tag} 標記的分析頁：自動那一區沒有違規判定的字眼`, !/違規|犯規/.test(secText));
  check(`${tag} 分析頁不溢出`, (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: path.join(OUT, `pba_tagged_${W}.png`), fullPage: true });
  // 在裝置上的標記紀錄裡，替第一個回合加一拍人工填的落點（5 區），看 3D 的示意弧線與落點圈
  await R((id) => {
    const k = Object.keys(localStorage).find(x => x.startsWith('motionlab.pickleball.matches.r.') && localStorage.getItem(x).includes(id));
    const rec = JSON.parse(localStorage.getItem(k));
    const r0 = rec.match.rallies[0];
    r0.shots.push({ no: 1, t: r0.tStart + 0.3, team: null, player: null, startZone: null, endZone: 5, type: null, hand: null, direction: null, initiative: null, contact: null });
    localStorage.setItem(k, JSON.stringify(rec));
  }, tagState.id);
  await page.click('#pickleball-auto-open');
  await page.waitForSelector('#pickleball-auto-results', { timeout: 10000 });
  check(`${tag} 從分析頁回到 3D 重播與完整數字`, /自動分析/.test(await text('#pickleball-auto-results h2')));
  const arcs = await page.$('#pickleball-auto-arcs');
  const ends0 = await R(() => window.__motionlab.state.pickleball.auto.test.view.replay.shots.map(s => s.end));
  const vi0 = await R(() => window.__motionlab.state.pickleball.auto.test.view.viewer.info());
  check(`${tag} 3D：人工填的落點有示意弧線的勾選，預設不畫弧線也不畫落點圈`, !!arcs && !(await page.$eval('#pickleball-auto-arcs', e => e.checked)) && ends0.length === 1 && ends0.every(e => e === null) && vi0.pathsVisible === 0, JSON.stringify({ ends0, vi0 }));
  check(`${tag} 3D：勾選的說明寫「示意」，弧線與落點圈都是示意`, /示意/.test(await text('#pickleball-auto-arcs-label')) && /落點圈/.test(await text('#pickleball-auto-arcs-label')));
  await page.click('#pickleball-auto-arcs');
  const ends1 = await R(() => window.__motionlab.state.pickleball.auto.test.view.replay.shots.map(s => s.end));
  const vi1 = await R(() => window.__motionlab.state.pickleball.auto.test.view.viewer.info());
  check(`${tag} 3D：勾選之後才畫示意弧線與落點圈；仍然沒有球`, ends1.every(e => e === 'in') && vi1.pathsVisible === 1 && !vi1.ball, JSON.stringify({ ends1, vi1 }));

  // ---------- 首頁列出存起來的自動分析；重新整理後還在 ----------
  await page.click('#pickleball-auto-close');
  await page.reload();
  await page.waitForSelector('#pickleball-auto-saved [data-auto-open]', { timeout: 15000 });
  check(`${tag} 首頁：列出存起來的自動分析（已併入標記）`, /已併入標記/.test(await text('#pickleball-auto-saved')));
  await page.click('#pickleball-auto-saved [data-auto-open]');
  await page.waitForSelector('#pickleball-auto-results');
  check(`${tag} 重新整理後打開存起來的自動分析：數字還在`, (await page.$$eval('#pickleball-auto-players [data-player]', r => r.length)) === 4);
  check(`${tag} 沒有主控台錯誤`, errors.length === 0, errors.slice(0, 5).join(' | '));
  await ctx.close();
}

/** 真實影片的完整觀測（偵測器＋姿勢）：只報告，不算通過或失敗。 */
async function realRun(browser) {
  const clip = process.env.REAL, calib = JSON.parse(fs.readFileSync(process.env.REAL_CALIB, 'utf8'));
  const t0 = +(process.env.REAL_T0 || 0), t1 = +(process.env.REAL_T1 || 30);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await patchBeta(ctx); await patchAuto(ctx);
  const page = await ctx.newPage();
  const errors = watch(page);
  page.on('console', m => { if (/^\[pba\]/.test(m.text())) console.log(m.text()); });
  await page.goto(URL0 + '?sport=pickleball');
  await page.waitForSelector('#pickleball-auto-input', { timeout: 15000 });
  await page.setInputFiles('#pickleball-auto-input', clip);
  await page.waitForSelector('#pickleball-auto-seg-next', { timeout: 60000 });
  await page.fill('#pickleball-auto-t0', String(t0)); await page.fill('#pickleball-auto-t1', String(t1));
  await page.$eval('#pickleball-auto-t1', e => e.dispatchEvent(new Event('input')));
  await page.click('#pickleball-auto-seg-next');
  await page.waitForSelector('#pickleball-calib-canvas', { timeout: 60000 });
  await page.evaluate((c) => { const ui = window.__motionlab.state.pickleball.auto.test.calibUI; ui.setPoints(c.points); if (c.nearTeam) ui.setNearTeam(c.nearTeam); }, calib);
  const verdict = await page.$eval('#pickleball-calib-verdict', e => e.textContent);
  console.log(`REAL 校正：${verdict}`);
  await page.screenshot({ path: path.join(OUT, 'pba_real_calib.png') });
  const tStart = Date.now();
  await page.click('#pickleball-auto-calib-go');
  await page.waitForSelector('#pickleball-auto-results', { timeout: 3_600_000 });
  console.log(`REAL 分析時間：${((Date.now() - tStart) / 1000).toFixed(0)} 秒（片段 ${t1 - t0} 秒）`);
  const sum = await page.evaluate(() => {
    const v = window.__motionlab.state.pickleball.auto.test.view;
    const st = window.__motionlab.state.pickleball.auto.test.state;
    const pp = v.metrics.perPlayer;
    const f = (e) => (e && e.show ? `${e.value.toFixed(2)} ± ${(e.err ?? 0).toFixed(2)}` : `（${e?.reason}）`);
    return {
      rallies: st.record?.rallies.map(r => [r.tStart, r.tEnd]), warnings: st.record?.warnings, audio: st.record?.audio,
      players: Object.fromEntries(Object.entries(pp).map(([k, p]) => [k, { samples: p.samples, far: p.far, pos: p.position.value, kitchen: f(p.kitchen), dwell: f(p.dwell), toNet: f(p.toNet), dist: f(p.dist), low: p.why }])),
      partners: Object.fromEntries(Object.entries(v.metrics.partners).map(([k, p]) => [k, p ? { lat: f(p.lateral), dep: f(p.depth), together: f(p.together) } : null])),
      workRest: { meanRally: f(v.metrics.workRest.meanRally), meanRest: f(v.metrics.workRest.meanRest) },
    };
  });
  console.log('REAL 結果：', JSON.stringify(sum, null, 1));
  fs.writeFileSync(path.join(OUT, 'pba_real_summary.json'), JSON.stringify(sum, null, 1));
  await page.screenshot({ path: path.join(OUT, 'pba_real_results.png'), fullPage: true });
  console.log(`REAL 主控台錯誤：${errors.length ? errors.join(' | ') : '沒有'}`);
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch({ args: GL_ARGS });
  try {
    if (process.env.REAL) { await realRun(browser); return; }
    const video = await makeVideo(browser);
    for (const [W, H] of VIEWPORTS) await run(browser, W, H, video);
  } catch (e) { console.error(e); fail++; } finally { await browser.close(); }
  if (!process.env.REAL) {
    console.log(`\n${pass} 通過、${fail} 失敗（截圖：${OUT}）`);
    process.exit(fail ? 1 : 0);
  }
})();
