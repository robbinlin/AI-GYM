// 羽球標記介面端對端測試（Playwright）。
// 用法：node tools/e2e_badminton.cjs [輸出資料夾]
//   需要先啟動靜態伺服器：node tools/serve.mjs 8772 .（或設定 URL 環境變數）
//   預設跑 400×860 與 1280×900 兩種大小；VIEWPORTS="1280x900" 可只跑一種。
// 涵蓋（規格 8 的 M2、M3）：示範資料與分析頁、篩選與回合清單、3D 重播（各視角不是空白、上一拍／下一拍、時間軸、
// 整個回合的球路、跟著影片、離開後釋放）、不用影片記雙打 6 回合與單打 4 回合（每回合比分與發球核對手算的預期）、
// 用短影片記擊球時間與點回合跳影片、改一拍／刪一拍／刪回合／復原、重新整理後還在、JSON 匯出再匯入、兩份 CSV 表頭、
// 鍵盤完成一拍、關掉 WebGL 時的 2D 後備、沒有主控台錯誤、沒有水平捲動、切到其他運動再切回來。
// 不寫死示範資料的統計數字（核心可能調整示範資料），只檢查結構、由規則推得出的數量與來回一致。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL0 = process.env.URL || 'http://localhost:8772/index.html';
const OUT = process.argv[2] || path.join(require('os').tmpdir(), 'e2e-badminton');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });

const NOISE = [/GL Driver Message/i, /GPU stall/i, /WebGL: INVALID_/i, /Automatic fallback to software WebGL/i, /fonts\.g(oogleapis|static)/i, /net::ERR_/i];
const GL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'];
let failures = 0, passes = 0;
const log = (...a) => console.log(...a);
// 換運動：選擇器收合時按鈕看不到，先按「更換運動」（平台選擇器，docs/PLATFORM.md 3.3）
async function pickSport(page, id) {
  const b = page.locator(`[data-sport-btn="${id}"]`);
  if (!(await b.isVisible())) await page.click('#sport-picker-toggle');
  await b.click();
}
function check(name, ok, detail = '') {
  if (ok) passes++; else failures++;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}

// 使用者給的欄位代碼（規格 5.3、5.4），寫死在這裡核對 CSV 表頭
const RALLY_HEAD = ['Set_Score', 'Rally_ID', 'Serve_Team', 'Server_Info', 'Total_Shots', 'Duration_Sec', 'Rally_Pattern', 'Transition_Cnt', 'Winner', 'End_Type', 'Error_Reason', 'Key_Player'];
const SHOT_HEAD = ['Rally_ID', 'Shot_No', 'Hitter', 'Start_Zone', 'End_Zone', 'Shot_Type', 'Direction', 'Initiative', 'Formation'];

// 手算的預期（規格 5.1）。雙打：A 先發、1 先接；得分方 我 我 對 對 我 對。
const DBL_EXPECT = [
  { set: '1_0-0', server: 'A_右', recv: '1_右', team: 'Us' },
  { set: '1_1-0', server: 'A_左', recv: '2_左', team: 'Us' },
  { set: '1_2-0', server: 'A_右', recv: '1_右', team: 'Us' },
  { set: '1_2-1', server: '2_左', recv: 'B_左', team: 'Opp' },
  { set: '1_2-2', server: '2_右', recv: 'A_右', team: 'Opp' },
  { set: '1_3-2', server: 'B_左', recv: '1_左', team: 'Us' },
];
// 第 6 回合接發方（對方）得分：兩隊都不換位；對方 3 分站左區，左區是 1（第 4 回合對方發球得分後 2 換到右區）；我方左區是 B。
const DBL_AFTER = { set: '1_3-3', server: '1_左', recv: 'B_左', team: 'Opp' };
// 單打：A 先發；得分方 我 對 對 我。
const SGL_EXPECT = [
  { set: '1_0-0', server: 'A_右', recv: '1_右', team: 'Us' },
  { set: '1_1-0', server: 'A_左', recv: '1_左', team: 'Us' },
  { set: '1_1-1', server: '1_左', recv: 'A_左', team: 'Opp' },
  { set: '1_1-2', server: '1_右', recv: 'A_右', team: 'Opp' },
];
const SGL_AFTER = { set: '1_2-2', server: 'A_右', recv: '1_右', team: 'Us' };

function makeVideo() {
  const f = path.join(OUT, 'bm-test.mp4');
  if (!fs.existsSync(f)) {
    try { require('child_process').execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30', '-t', '20', '-pix_fmt', 'yuv420p', f]); } catch { return null; }
  }
  return fs.existsSync(f) ? f : null;
}

async function run(W, H) {
  const browser = await chromium.launch({ args: GL_ARGS });
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, acceptDownloads: true, hasTouch: W < 1000 });
  const page = await context.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' && !NOISE.some(r => r.test(m.text()))) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(`pageerror: ${e.message} ${(e.stack || '').split('\n')[1] || ''}`));
  page.on('dialog', d => d.accept());
  const tag = `${W}x${H}`;
  const shot = (n, full = false) => page.screenshot({ path: path.join(OUT, `${tag}-${n}.png`), fullPage: full });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const R = (fn, arg) => page.evaluate(fn, arg);
  const S = () => 'window.__motionlab.state.badminton';
  const fp = () => R(() => { const m = window.__motionlab.state.badminton.match; const o = JSON.parse(JSON.stringify(m)); delete o.updatedAt; return JSON.stringify(o); });
  const score = () => R(() => { const d = document.querySelector('#bm-scorebar').dataset; return { set: d.setScore, server: d.server, recv: d.receiver, team: d.serveTeam }; });
  const noOverflow = async (where) => {
    const o = await overflow(); check(`${where}：沒有水平捲動`, o <= 0, `${o} px`);
    // 順便確認畫面上沒有漏掉的 null／undefined／NaN
    const junk = await R(() => { const t = document.querySelector('main').innerText; const m = t.match(/.{0,12}\b(null|undefined|NaN)\b.{0,12}/i); return m ? m[0] : ''; });
    check(`${where}：畫面上沒有 null／undefined／NaN`, !junk, junk);
  };
  log(`\n== ${tag} ==`);

  // ---------- 首頁 ----------
  await page.goto(`${URL0}?sport=badminton`);
  await R(() => localStorage.clear());
  await page.goto(`${URL0}?sport=badminton`);
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  const home = await R(() => ({
    pressed: document.querySelector('[data-sport-btn="badminton"]').getAttribute('aria-pressed') === 'true',
    btns: ['label[for="bm-video-input"]', '#bm-btn-novideo', 'label[for="bm-import"]', '#btn-demo'].every(s => { const e = document.querySelector(s); return e && !e.hidden && e.offsetParent; }),
    sharedHidden: document.querySelector('label[for="file-input"]').hidden,
  }));
  check('首頁：羽球已選取，四個按鈕都在', home.pressed && home.btns && home.sharedHidden, JSON.stringify(home));
  await noOverflow('首頁');
  await shot('home', true);

  // ---------- 示範與分析頁 ----------
  await page.click('#btn-demo');
  await page.waitForSelector('#view-bm-analysis:not([hidden])');
  await page.waitForTimeout(500);
  const an = await R(() => {
    const t = document.querySelector('#bm-analysis-host').textContent;
    const s = window.__motionlab.state.badminton;
    return { demo: s.demo, sim: t.includes('模擬資料'), manual: t.includes('人工標記'), rallies: s.match.rallies.length, shots: s.match.rallies.reduce((a, r) => a + r.shots.length, 0), heads: [...document.querySelectorAll('#bm-analysis-host .bm-sec h2')].map(e => e.textContent), text: t };
  });
  check('示範：載入模擬比賽（有回合、每回合有逐拍）', an.demo && an.rallies >= 40 && an.shots > an.rallies * 2, `${an.rallies} 回合、${an.shots} 拍`);
  check('示範：分析頁標示「模擬資料」與「人工標記」', an.sim && an.manual);
  const need = ['總覽', '回合長度', '教練問題', '球種與方向', '落點分布', '球員與節奏', '匯出'];
  check('分析頁：各區塊都在', need.every(x => an.heads.includes(x)), an.heads.join('、'));
  const items = ['各局', '回合數', '平均拍數', '平均回合時長', '我方得分', '我方失分', '拍數', '我方發球局勝率', '我方接發局勝率', '發球者與站位', '接發者與站位', '關鍵分勝率', '非受迫失誤率', '多拍', '失分原因', '關鍵責任人', '重殺直接得分率', '助攻率', '的球種', '球路方向', '擊球的落點', '前後場比例', '被針對', '失去主動權', '攻守轉換'];
  const missing = items.filter(x => !an.text.includes(x) && !(x === '各局' && an.text.includes('第 1 局')));
  check('分析頁：6.1–6.3 的每一項都在畫面上', missing.length === 0, missing.join('、'));
  const heat = await R(() => document.querySelectorAll('.bm-heat-cell').length);
  check('分析頁：兩個九宮格落點圖', heat === 18, String(heat));
  check('分析頁：長條圖有畫出來', await R(() => document.querySelectorAll('#bm-analysis-host .chart svg').length) >= 3);
  // 修正 1：羽球的 .us／.opp／.dim 只在羽球畫面裡生效（共用圖表也用 dim）
  const dimOut = await R(() => { const d = document.createElement('div'); d.className = 'dim'; document.body.append(d); const c = getComputedStyle(d).color, b = getComputedStyle(document.body).color; d.remove(); return c === b; });
  check('CSS：通用類別名稱不影響羽球以外的元素', dimOut);
  // 修正 5：右上角按鈕在羽球叫「回首頁」
  check('標題列：羽球的按鈕叫「回首頁」', await R(() => document.querySelector('#btn-home').textContent.trim() === '回首頁'));
  // 修正 8：責任人表裡「對方主動得分」不像一位球員
  const kpRow = await R(() => { const st = window.__motionlab.state.badminton.ui.analysis.state.st; const has = !!st.keyPlayers && '對方主動得分' in st.keyPlayers; const t = document.querySelector('#bm-sec-coach').textContent; return { has, ok: !has || t.includes('（對方主動得分，不計責任）') }; });
  check('責任人表：對方主動得分標成「不計責任」', kpRow.ok, JSON.stringify(kpRow));
  // 修正 9：示範資料的球路直線不少於斜線（只檢查關係，不寫死數字）
  const dirs = await R(() => { const d = window.__motionlab.state.badminton.ui.analysis.state.st.direction; return ['Us', 'Opp'].map(t => d[t].counts); });
  check('示範資料：兩隊的直線都不少於斜線', dirs.every(c => c['直線'] >= c['斜線']), JSON.stringify(dirs));
  // 修正 6：跳到區塊
  await page.click('.bm-jump [data-jump="landing"]');
  await page.waitForTimeout(150);
  const jump = await R(() => { const r = document.querySelector('#bm-sec-landing').getBoundingClientRect(), j = document.querySelector('.bm-jump').getBoundingClientRect(); return { top: Math.round(r.top), jumpTop: Math.round(j.top), jumpBottom: Math.round(j.bottom), sticky: getComputedStyle(document.querySelector('.bm-jump')).position }; });
  check('分析頁：「跳到」列會捲到該區塊，且固定在上方不蓋住內容', jump.top >= jump.jumpBottom - 2 && jump.top < 260 && jump.jumpTop <= 1 && jump.sticky === 'sticky', JSON.stringify(jump));
  await R(() => window.scrollTo(0, 0));
  await noOverflow('分析頁');
  await shot('analysis', true);
  await page.locator('#bm-analysis-host .bm-sec >> nth=2').screenshot({ path: path.join(OUT, `${tag}-analysis-coach.png`) });

  // 篩選
  const all = await R(() => window.__motionlab.state.badminton.ui.analysis.state.st.rallyIds.length);
  await page.click('[data-filter="game-1"]');
  const g1 = await R(async () => {
    const { scoreTimeline } = await import('./js/sports/badminton/rules.js');
    const s = window.__motionlab.state.badminton, tl = scoreTimeline(s.match), ids = s.ui.analysis.state.st.rallyIds;
    return { n: ids.length, ok: ids.every(id => tl.find(e => e.id === id).game === 1), txt: document.querySelector('#bm-filter-count').textContent };
  });
  check('篩選：只看第 1 局', g1.ok && g1.n > 0 && g1.n < all && g1.txt.includes(String(g1.n)), JSON.stringify(g1));
  await page.click('[data-filter="key-only"]');
  const kp = await R(async () => {
    const { scoreTimeline } = await import('./js/sports/badminton/rules.js');
    const s = window.__motionlab.state.badminton, tl = scoreTimeline(s.match), ids = s.ui.analysis.state.st.rallyIds;
    return { n: ids.length, ok: ids.every(id => { const e = tl.find(x => x.id === id); return e.isKeyPoint && e.game === 1; }), small: document.querySelectorAll('#bm-analysis-host .bm-small').length };
  });
  check('篩選：第 1 局＋只看關鍵分', kp.ok && kp.n < g1.n, JSON.stringify(kp));
  check('樣本少：分母小時有標示', kp.small > 0, `${kp.small} 處`);
  await page.click('[data-filter="serve-us"]');
  const sv = await R(async () => {
    const { scoreTimeline } = await import('./js/sports/badminton/rules.js');
    const s = window.__motionlab.state.badminton, tl = scoreTimeline(s.match), ids = s.ui.analysis.state.st.rallyIds;
    return ids.every(id => tl.find(x => x.id === id).serveTeam === 'Us');
  });
  check('篩選：只看我方發球局', sv);
  for (const f of ['game-all', 'key-all', 'serve-all']) await page.click(`[data-filter="${f}"]`);
  check('篩選：回到全部', await R(() => window.__motionlab.state.badminton.ui.analysis.state.st.rallyIds.length) === all);

  // 點數字 → 回合清單 → 點回合 → 標記畫面
  await page.click('#bm-analysis-host .bm-coach .bm-num >> nth=0');
  await page.waitForSelector('#bm-drill:not([hidden])');
  const dr = await R(() => ({ rows: document.querySelectorAll('#bm-drill .bm-drill-list li').length, ids: window.__motionlab.state.badminton.ui.analysis.state.drill.ids.length, sub: document.querySelector('#bm-drill .sub').textContent }));
  check('點數字：列出對應的回合清單', dr.rows > 0 && dr.rows === dr.ids, JSON.stringify(dr));
  await shot('analysis-drill');
  const firstId = await R(() => document.querySelector('#bm-drill .bm-drill-list li').dataset.id);
  await page.click('#bm-drill .bm-drill-row >> nth=0');
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  const cur = await R(() => { const s = window.__motionlab.state.badminton; return s.match.rallies[s.ui.tag.state.cursor]?.id; });
  check('回合清單：點回合會到標記畫面的那一回合', cur === firstId, `${cur} vs ${firstId}`);
  await noOverflow('標記畫面（示範）');
  // 修正 3：比賽已分勝負：比分列顯示最後結果，不顯示下一局與下一球的發球，也不能再開新回合
  await page.click('#bm-done-edit');
  const fin = await R(() => { const sb = document.querySelector('#bm-scorebar'); return { set: sb.dataset.setScore, text: sb.textContent, hit: document.querySelector('#bm-hit').disabled }; });
  check('比賽結束：比分列顯示最後結果、不顯示下一球的發球', fin.set === 'final' && /比賽結束/.test(fin.text) && /局數 2-0|局數 0-2/.test(fin.text) && !/發球|接發/.test(fin.text), fin.text);
  check('比賽結束：不能再開新回合', fin.hit);
  await page.keyboard.press('h');
  check('比賽結束：鍵盤 H 也不會開新回合', await R(() => window.__motionlab.state.badminton.match.rallies.every(r => r.winner)));
  await shot('tag-demo', true);

  // ---------- 3D 重播 ----------
  const ri = await R(() => window.__motionlab.state.badminton.match.rallies.findIndex(r => r.shots.length >= 6));
  await R((i) => window.__motionlab.state.badminton.ui.openReplay(i), ri);
  await page.waitForSelector('#view-bm-replay:not([hidden])');
  await page.waitForTimeout(400);
  const rp0 = await R(() => { const r = window.__motionlab.state.badminton.ui.replay.state; return { kind: r.viewer?.info().kind, ok: r.rp?.ok, n: r.rp?.shots.length, cap: document.querySelector('#bm-rp-caption').textContent, sim: document.querySelector('#bm-rp-eyebrow').textContent.includes('模擬資料') }; });
  check('3D 重播：示範回合可以重播', rp0.ok && rp0.n >= 6, JSON.stringify(rp0));
  check('3D 重播：固定說明是依標記重建的示意重播', /依標記重建的示意重播/.test(rp0.cap) && /區域中心/.test(rp0.cap) && rp0.sim);
  const hasGL = rp0.kind === '3d';
  if (!check('3D 重播：有 WebGL 時用 3D', hasGL, rp0.kind)) log('NOTE  這次沒有 WebGL，3D 視角檢查略過');
  if (hasGL) {
    const pdb = await R(() => { const c = document.querySelector('#bm-3d canvas'); const g = c.getContext('webgl2') || c.getContext('webgl'); return g?.getContextAttributes()?.preserveDrawingBuffer; });
    check('3D：一般使用不開 preserveDrawingBuffer', pdb === false, String(pdb));
    await R(() => { const r = window.__motionlab.state.badminton.ui.replay; r.setT(r.state.rp.shots[2].t0 + 0.2); });
    const hashes = {};
    for (const p of ['us', 'side', 'top', 'opp']) {
      await page.click(`#bm-rp-presets [data-preset="${p}"]`);
      await page.waitForTimeout(250);
      const r = await R(async () => {
        const v = window.__motionlab.state.badminton.ui.replay.state.viewer;
        const img = new Image(); img.src = v.snapshot(); await img.decode();
        const k = document.createElement('canvas'); k.width = 96; k.height = 64; const g = k.getContext('2d'); g.drawImage(img, 0, 0, 96, 64);
        const d = g.getImageData(0, 0, 96, 64).data; let s = 0, s2 = 0, n = 0, hsh = 0;
        for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; s += l; s2 += l * l; n++; hsh = (hsh * 31 + (l >> 4)) >>> 0; }
        const m = s / n; return { std: Math.sqrt(Math.max(0, s2 / n - m * m)), hsh, preset: v.info().preset };
      });
      hashes[p] = r.hsh;
      check(`3D 視角「${p}」：畫面不是空白`, r.std > 6 && r.preset === p, `std ${r.std.toFixed(1)}`);
      await page.locator('.bm-rp-card').screenshot({ path: path.join(OUT, `${tag}-3d-${p}.png`) });
    }
    check('3D：各視角的畫面彼此不同', new Set(Object.values(hashes)).size === 4, JSON.stringify(hashes));
    // 修正 7：鏡頭依畫布比例擺，側面與俯視時球場佔畫布寬度 70% 以上
    for (const p of ['side', 'top', 'us', 'opp']) {
      await page.click(`#bm-rp-presets [data-preset="${p}"]`);
      const fill = await R(() => {
        const v = window.__motionlab.state.badminton.ui.replay.state.viewer, w = document.querySelector('#bm-3d').clientWidth;
        const xs = [[-3.05, -6.7], [3.05, -6.7], [-3.05, 6.7], [3.05, 6.7]].map(([x, y]) => v.projectToCanvas(x, y, 0)[0]);
        return (Math.max(...xs) - Math.min(...xs)) / w;
      });
      check(`3D 視角「${p}」：球場寬度佔畫布 70% 以上`, fill >= 0.7 && fill <= 1.0, `${(fill * 100).toFixed(0)}%`);
    }
    // 拖曳 → 自由旋轉
    const box = await page.locator('#bm-3d').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 10, { steps: 5 }); await page.mouse.up();
    check('3D：拖曳會變成自由旋轉', await R(() => window.__motionlab.state.badminton.ui.replay.state.viewer.info().preset) === 'orbit');
    await page.click('#bm-rp-presets [data-preset="us"]');
  }
  // 播放、上一拍／下一拍、時間軸、整個回合的球路
  await R(() => window.__motionlab.state.badminton.ui.replay.setT(0));
  await page.click('#bm-rp-play');
  await page.waitForTimeout(700);
  const tPlay = await R(() => window.__motionlab.state.badminton.ui.replay.state.t);
  await page.click('#bm-rp-play');
  check('重播：按播放時間會前進', tPlay > 0.05, `t=${tPlay.toFixed(2)}`);
  const step = await R(() => { const r = window.__motionlab.state.badminton.ui.replay; r.setT(0); document.querySelector('#bm-rp-next').click(); const a = r.state.t; document.querySelector('#bm-rp-next').click(); const b = r.state.t; document.querySelector('#bm-rp-prev').click(); const c = r.state.t; const s = r.state.rp.shots; return { a, b, c, s1: s[1].t0, s2: s[2].t0, label: document.querySelector('#bm-rp-label').textContent }; });
  check('重播：下一拍／上一拍跳到擊球時刻', Math.abs(step.a - step.s1) < 1e-6 && Math.abs(step.b - step.s2) < 1e-6 && Math.abs(step.c - step.s1) < 1e-6 && /第 2 拍/.test(step.label), JSON.stringify(step));
  await page.locator('#bm-rp-seek').evaluate((e) => { e.value = String(+e.max / 2); e.dispatchEvent(new Event('input', { bubbles: true })); });
  const tSeek = await R(() => { const r = window.__motionlab.state.badminton.ui.replay.state; return { t: r.t, d: r.rp.duration }; });
  check('重播：時間軸可以拖', Math.abs(tSeek.t - tSeek.d / 2) < 0.02, JSON.stringify(tSeek));
  await page.click('#bm-rp-all');
  const paths = await R(() => window.__motionlab.state.badminton.ui.replay.state.viewer.info());
  check('重播：顯示整個回合的球路', paths.pathsVisible === paths.paths && paths.paths > 0, JSON.stringify(paths));
  await page.click('#bm-rp-all');
  await R(() => { const r = window.__motionlab.state.badminton.ui.replay; r.setT(r.state.rp.shots[1].t0 + 0.1); });
  await noOverflow('3D 重播');
  await shot('replay', true);
  await page.click('#bm-rp-back');
  await page.waitForTimeout(200);
  const left = await R(() => ({ canvases: document.querySelectorAll('#bm-3d canvas').length, viewer: !!window.__motionlab.state.badminton.ui.replay.state.viewer, view: window.__motionlab.state.badminton.view }));
  check('重播：離開後釋放 3D 資源、回到上一頁', left.canvases === 0 && !left.viewer && left.view === 'bmtag', JSON.stringify(left));

  // ---------- 不用影片：雙打 6 回合 ----------
  await page.click('#btn-home');
  await page.click('#bm-btn-novideo');
  await page.waitForSelector('#view-bm-setup:not([hidden])');
  await page.fill('#bm-setup-host input[name="title"]', '測試女雙');
  await page.fill('#bm-setup-host input[name="usA"]', '甲');
  await page.fill('#bm-setup-host input[name="usB"]', '乙');
  await noOverflow('設定');
  await shot('setup', true);
  await page.click('#bm-setup-save');
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  let taps = 0;
  const tap = async (sel) => { await page.click(sel); taps++; };
  /** 記一回合：n 拍、每拍點球種與落點，最後一拍用 last（區域數字、'OUT' 或 'NET'），之後存檔。winner：要改得分方時給。 */
  async function rally(n, last, winner = null) {
    for (let k = 0; k < n; k++) {
      await tap('#bm-hit');
      await tap('.bm-types .bm-choice >> nth=0');
      const z = k === n - 1 ? last : 5;
      if (z === 'OUT' || z === 'NET') await tap(`.bm-court-special [data-zone="${z}"]`);
      else await tap(`.bm-cell.recv[data-zone="${z}"]`);
    }
    if (!(await page.isVisible('#bm-save-rally'))) await tap('#bm-end');
    if (winner) await page.click(`.bm-end [data-field="winner"] [data-value="${winner}"]`);
    await tap('#bm-save-rally');
  }
  const got = [];
  got.push(await score());
  const taps0 = taps;
  await rally(8, 'NET');
  // 修正 2：見下面第 4 回合（結束回合時，手機下方固定的按鈕列要收起來）
  const tapsR1 = taps - taps0;
  const r1 = await R(() => { const r = window.__motionlab.state.badminton.match.rallies[0]; return { n: r.shots.length, winner: r.winner, p: r.shots.map(s => s.player).join(''), start2: r.shots[1].startZone }; });
  check('雙打 R001：8 拍、出網判給我方、擊球者自動帶出', r1.n === 8 && r1.winner === 'Us' && r1.p.startsWith('A1') && r1.start2 === 5, JSON.stringify(r1));
  got.push(await score()); await rally(3, 2);           // R2 我方發球、第 3 拍我方打進 → 我方得分
  got.push(await score()); await rally(2, 4);           // R3 對方接發打進 → 對方得分
  got.push(await score());
  // 第 4 回合打到一半拍一張圖（回合進行中）
  // 下一個要點的地方要在看得到的範圍裡（沒有被比分列或下方的按鈕列擋住），不用自己捲
  const inView = (sel) => R((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect(), top = document.querySelector('#bm-scorebar').getBoundingClientRect().bottom;
    const bar = document.querySelector('.bm-ctl-btns'), bottom = getComputedStyle(bar).position === 'fixed' ? bar.getBoundingClientRect().top : innerHeight;
    return r.top >= top - 1 && r.top < bottom && (r.bottom <= bottom + 1 || r.height > bottom - top);
  }, sel);
  await tap('#bm-hit');
  const v1 = await inView('.bm-types');
  await tap('.bm-types .bm-choice >> nth=0');
  const v2 = await inView('.bm-court-wrap');
  check('流程：按擊球後球種、點球種後球場圖自動出現在畫面上', v1 && v2, JSON.stringify({ v1, v2 }));
  await shot('tag-mid-rally', W >= 1000);
  await tap('.bm-cell.recv[data-zone="5"]');
  // 選做 10：發球落點不在對角的接發區（對方左區發球，落在中欄）：提醒但不擋
  check('發球落點不在對角接發區時有提醒（不擋存檔）', await page.isVisible('#bm-serve-hint'));
  await tap('#bm-hit'); await tap('.bm-types .bm-choice >> nth=1'); await tap('.bm-cell.recv[data-zone="5"]');
  await tap('#bm-hit'); await tap('.bm-types .bm-choice >> nth=2'); await tap('.bm-cell.recv[data-zone="8"]');
  await tap('#bm-end');
  await shot('tag-end-dialog', W >= 1000);
  const barOpen = await R(() => getComputedStyle(document.querySelector('.bm-ctl-btns')).display);
  await tap('#bm-save-rally');
  const barAfter = await R(() => getComputedStyle(document.querySelector('.bm-ctl-btns')).display);
  if (W < 1000) check('手機：結束回合時下方按鈕列收起來、存檔後恢復', barOpen === 'none' && barAfter !== 'none', `${barOpen} → ${barAfter}`);                          // R4 對方發球、第 3 拍對方打進 → 對方得分
  got.push(await score()); await rally(5, 'NET');       // R5 對方發球、第 5 拍對方掛網 → 我方得分
  got.push(await score()); await rally(3, 6, 'Opp');    // R6 手動把得分方改成對方
  const after = await score();
  const rows = await R(async () => { const { rallyRows } = await import('./js/sports/badminton/export.js'); return rallyRows(window.__motionlab.state.badminton.match).map(r => ({ set: r.Set_Score, server: r.Server_Info, recv: r.Receiver, team: r.Serve_Team, w: r.Winner })); });
  DBL_EXPECT.forEach((e, i) => {
    const g = got[i], r = rows[i] || {};
    check(`雙打 R00${i + 1}：比分與發球資訊（畫面與資料）`, g.set === e.set && g.server === e.server && g.recv === e.recv && g.team === e.team && r.set === e.set && r.server === e.server && r.recv === e.recv && r.team === e.team, `畫面 ${JSON.stringify(g)}；資料 ${JSON.stringify(r)}；預期 ${JSON.stringify(e)}`);
  });
  check('雙打：第 6 回合後的下一回合', after.set === DBL_AFTER.set && after.server === DBL_AFTER.server && after.recv === DBL_AFTER.recv, JSON.stringify(after));
  check('雙打：得分方依序是 我 我 對 對 我 對', rows.map(r => r.w).join(',') === 'Us,Us,Opp,Opp,Us,Opp', rows.map(r => r.w).join(','));
  log(`INFO  一拍＝擊球＋球種＋落點 3 下；8 拍的回合共 ${tapsR1} 下（含存檔）`);
  check('速度：8 拍的回合 25 下以內完成（每拍 3 下＋存檔）', tapsR1 <= 25, `${tapsR1} 下`);
  await noOverflow('標記畫面');
  await page.locator('.bm-list-card').screenshot({ path: path.join(OUT, `${tag}-rally-list.png`) });

  // ---------- 改一拍、刪一拍、刪回合、復原 ----------
  const fp0 = await fp();
  await page.click('.bm-rally[data-id="R001"] .bm-rally-main');
  await page.click('.bm-shot-chip[data-k="2"]');
  const typeBefore = await R(() => window.__motionlab.state.badminton.match.rallies[0].shots[2].type);
  await page.click('.bm-types .bm-choice >> nth=3');
  const typeAfter = await R(() => window.__motionlab.state.badminton.match.rallies[0].shots[2].type);
  check('修改：改第 3 拍的球種', typeAfter && typeAfter !== typeBefore, `${typeBefore} → ${typeAfter}`);
  await page.click('#bm-shot-del');
  check('修改：刪一拍', await R(() => window.__motionlab.state.badminton.match.rallies[0].shots.length) === 7);
  await page.click('.bm-rally[data-id="R002"] .bm-rally-main');
  await page.click('.bm-rally[data-id="R002"] [data-act="delete"]');
  const afterDel = await R(async () => { const { rallyRows } = await import('./js/sports/badminton/export.js'); const m = window.__motionlab.state.badminton.match; return { n: m.rallies.length, ids: m.rallies.map(r => r.id).join(','), set2: rallyRows(m)[1].Set_Score }; });
  check('修改：刪一回合，編號與比分重算', afterDel.n === 5 && afterDel.ids === 'R001,R002,R003,R004,R005' && afterDel.set2 === '1_1-0', JSON.stringify(afterDel));
  await page.click('#bm-undo');
  await page.locator('body').press('Control+z');
  await page.click('#bm-undo');
  check('復原：三步之後和修改前完全相同', (await fp()) === fp0);
  await page.click('#bm-done-edit').catch(() => {});

  // ---------- 鍵盤完成一拍 ----------
  await page.locator('body').click({ position: { x: 2, y: 2 } }).catch(() => {});
  await page.keyboard.press('h');
  await page.keyboard.press('q');
  await page.keyboard.press('5');
  await page.keyboard.press('Enter');
  const kb = await R(() => { const m = window.__motionlab.state.badminton.match, r = m.rallies.at(-1); return { n: m.rallies.length, shots: r.shots.map(s => `${s.type}|${s.endZone}`) }; });
  check('鍵盤：H、Q、5、Enter 記完一拍並開始下一拍', kb.n === 7 && kb.shots[0] === '發短|5' && kb.shots.length === 2, JSON.stringify(kb));
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  check('鍵盤：Ctrl+Z 復原到記這一拍之前', (await fp()) === fp0);
  check('快捷鍵表在畫面上', await R(() => document.querySelectorAll('#bm-keys-table tr').length >= 10));

  // ---------- 重新整理後還在 ----------
  const before = await fp();
  const mid = await R(() => window.__motionlab.state.badminton.match.id);
  await page.reload();
  await page.waitForSelector(`#bm-saved li[data-id="${mid}"]`);
  check('重新整理：比賽列表有這場', await R((id) => document.querySelector(`#bm-saved li[data-id="${id}"]`).textContent.includes('測試女雙'), mid));
  await page.click(`#bm-saved li[data-id="${mid}"] [data-act="continue"]`);
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  check('重新整理：紀錄和之前完全相同', (await fp()) === before);

  // ---------- 匯出：JSON、兩份 CSV；再匯入 ----------
  await page.click('#view-bm-tag [data-go="bmanalysis"]');
  await page.waitForSelector('#view-bm-analysis:not([hidden])');
  const dl = async (sel) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click(sel)]); const p = path.join(OUT, `${tag}-${d.suggestedFilename()}`); await d.saveAs(p); return fs.readFileSync(p, 'utf8'); };
  const jsonText = await dl('#bm-exp-json');
  const rc = await dl('#bm-exp-rallies');
  const sc = await dl('#bm-exp-shots');
  const rh = rc.replace(/^\uFEFF/, '').split(/\r?\n/)[0].split(',');
  const sh = sc.replace(/^\uFEFF/, '').split(/\r?\n/)[0].split(',');
  check('CSV：回合總表的表頭（前 12 欄＝使用者的欄位代碼）', rc.startsWith('\uFEFF') && RALLY_HEAD.every((h, i) => rh[i] === h), rh.slice(0, 12).join(','));
  check('CSV：逐拍明細表的表頭', sc.startsWith('\uFEFF') && SHOT_HEAD.every((h, i) => sh[i] === h), sh.join(','));
  check('CSV：列數（6 回合、拍數總和）', rc.trim().split(/\r?\n/).length === 7 && sc.trim().split(/\r?\n/).length === 1 + (8 + 3 + 2 + 3 + 5 + 3), `${rc.trim().split(/\r?\n/).length} / ${sc.trim().split(/\r?\n/).length}`);
  await page.click('#bm-exp-summary');
  check('文字摘要：註明人工標記', await R(() => /人工標記/.test(document.querySelector('#bm-export-text').value)));
  const jsonFile = path.join(OUT, `${tag}-roundtrip.json`);
  fs.writeFileSync(jsonFile, jsonText);
  await page.click('#btn-home');
  await page.setInputFiles('#bm-import', jsonFile);
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  check('匯入：匯出的 JSON 再匯入，內容完全相同', (await fp()) === before);
  const badFile = path.join(OUT, 'bad.json');
  fs.writeFileSync(badFile, JSON.stringify({ version: 99, meta: {} }));
  await page.click('#btn-home');
  await page.setInputFiles('#bm-import', badFile);
  await page.waitForSelector('#home-error:not([hidden])');
  check('匯入：較新版本的檔案被拒絕並說明', await R(() => /較新的版本/.test(document.querySelector('#home-error').textContent)));
  // 修正 4：不是 JSON → 一句中文；驗證錯誤最多 3 項、每個值最多 40 字、其餘說「另有 N 項」
  fs.writeFileSync(badFile, '{"version":1,"rallies":[1 2]}');
  await page.click('#btn-home').catch(() => {});
  await page.setInputFiles('#bm-import', badFile);
  await page.waitForFunction(() => /有效的 JSON/.test(document.querySelector('#home-error').textContent));
  check('匯入：不是有效的 JSON 時只說一句中文', await R(() => document.querySelector('#home-error').textContent === '這個檔案不是有效的 JSON 紀錄檔。'));
  const longVal = 'X'.repeat(500);
  fs.writeFileSync(badFile, JSON.stringify({ version: 1, meta: { discipline: 'WD' }, rallies: Array.from({ length: 6 }, () => ({ winner: longVal })) }));
  await page.setInputFiles('#bm-import', badFile);
  await page.waitForFunction(() => /另有/.test(document.querySelector('#home-error').textContent));
  const ie = await R(() => document.querySelector('#home-error').textContent);
  check('匯入：驗證錯誤最多列 3 項、值截短、說明其餘幾項', /另有 3 項/.test(ie) && !/X{41}/.test(ie) && ie.split('；').length <= 4, ie.slice(0, 160));

  // ---------- 單打：只記回合 4 回合 ----------
  await page.click('#bm-btn-novideo');
  await page.waitForSelector('#view-bm-setup:not([hidden])');
  await page.selectOption('#bm-setup-host select[name="discipline"]', 'WS');
  await page.check('#bm-setup-host input[name="mode"][value="rally"]');
  await page.fill('#bm-setup-host input[name="title"]', '測試女單');
  await page.click('#bm-setup-save');
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  const sg = [];
  for (const w of ['Us', 'Opp', 'Opp', 'Us']) {
    sg.push(await score());
    await page.click(`.bm-quick-win [data-value="${w}"]`);
    if (sg.length === 2) await shot('tag-rally-mode', W >= 1000);
    await page.click('#bm-save-rally');
  }
  const sAfter = await score();
  SGL_EXPECT.forEach((e, i) => check(`單打 R00${i + 1}：比分與發球資訊`, sg[i].set === e.set && sg[i].server === e.server && sg[i].recv === e.recv && sg[i].team === e.team, `${JSON.stringify(sg[i])} 預期 ${JSON.stringify(e)}`));
  check('單打：第 4 回合後的下一回合', sAfter.set === SGL_AFTER.set && sAfter.server === SGL_AFTER.server, JSON.stringify(sAfter));
  check('單打：只記回合一分只要 2 下（得分方＋存檔）', await R(() => window.__motionlab.state.badminton.match.rallies.every(r => r.shots.length === 0 && r.winner)));
  await noOverflow('只記回合');
  // 存不了（空間不足）：明確告訴使用者並建議匯出 JSON
  await R(() => { const o = Storage.prototype.setItem; window.__bmSet = o; Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('motionlab.badminton.match')) throw new DOMException('full', 'QuotaExceededError'); return o.call(this, k, v); }; });
  await page.click('.bm-quick-win [data-value="Us"]');
  const q = await R(() => { const e = document.querySelector('#bm-save-error'); return e && !e.hidden ? e.textContent : ''; });
  check('存不了：明確告訴使用者並建議匯出 JSON', /空間不足/.test(q) && /匯出 JSON/.test(q), q);
  await R(() => { Storage.prototype.setItem = window.__bmSet; });
  await page.click('#bm-end-undo');
  check('存不了：恢復後再存一次，提示消失', await R(() => !document.querySelector('#bm-save-error')));

  // ---------- 影片：擊球時間、點回合跳影片、和 3D 同步 ----------
  const vid = makeVideo();
  if (!vid) log('NOTE  沒有 ffmpeg：略過影片檢查');
  else {
    await page.click('#btn-home');
    await page.setInputFiles('#bm-video-input', vid);
    await page.waitForSelector('#view-bm-setup:not([hidden])');
    check('影片：設定頁顯示影片名稱', await R(() => document.querySelector('#bm-setup-sub').textContent.includes('bm-test.mp4')));
    await page.click('#bm-setup-save');
    await page.waitForSelector('#bm-video-card:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#bm-video').readyState >= 2 && window.__motionlab.state.badminton.match.meta.video?.duration > 0, null, { timeout: 20000 });
    const seekTo = (t) => R(async (t) => { const v = document.querySelector('#bm-video'); v.currentTime = t; await new Promise(r => v.addEventListener('seeked', r, { once: true })); }, t);
    const times = [3.0, 4.0, 5.2];
    for (const [k, t] of times.entries()) { await seekTo(t); await page.click('#bm-hit'); await page.click('.bm-types .bm-choice >> nth=0'); await page.click(`.bm-cell.recv[data-zone="${k === 2 ? 7 : 5}"]`); }
    await seekTo(6.0); await page.click('#bm-end'); await page.click('#bm-save-rally');
    for (const t of [9.0, 10.0]) { await seekTo(t); await page.click('#bm-hit'); await page.click('.bm-types .bm-choice >> nth=0'); }
    await page.click('.bm-court-special [data-zone="OUT"]'); await page.click('#bm-save-rally');
    const vr = await R(() => window.__motionlab.state.badminton.match.rallies.map(r => ({ t: r.shots.map(s => s.t), s: r.tStart, e: r.tEnd })));
    check('影片：擊球時間有記到', vr.length === 2 && vr[0].t.every((t, i) => Math.abs(t - times[i]) < 0.05) && Math.abs(vr[1].t[0] - 9) < 0.05 && Math.abs(vr[0].e - 6) < 0.05, JSON.stringify(vr));
    check('影片：時間軸上標出回合', await R(() => document.querySelectorAll('#bm-vmarks i').length) === 2);
    await seekTo(15);
    await page.click('.bm-rally[data-id="R001"] .bm-rally-main');
    await page.waitForTimeout(300);
    const vt = await R(() => document.querySelector('#bm-video').currentTime);
    check('影片：點回合會跳到那一回合開始', Math.abs(vt - vr[0].s) < 0.1, `${vt.toFixed(2)} vs ${vr[0].s}`);
    await shot('tag-video', W >= 1000);
    await page.click('.bm-rally[data-id="R001"] [data-act="replay"]');
    await page.waitForSelector('#view-bm-replay:not([hidden])');
    check('影片同步：可以選「跟著影片」', await page.isVisible('#bm-rp-follow'));
    await page.check('#bm-rp-follow');
    await page.click('#bm-rp-shots .chip[data-no="2"]');
    await page.waitForTimeout(300);
    const sy = await R(() => ({ v: document.querySelector('#bm-replay-video').currentTime, t: window.__motionlab.state.badminton.ui.replay.state.t }));
    check('影片同步：點某一拍，影片和 3D 一起跳到那一拍', Math.abs(sy.v - 4.0) < 0.1 && Math.abs(sy.t - 1.0) < 0.02, JSON.stringify(sy));
    await page.click('#bm-rp-play');
    await page.waitForTimeout(900);
    const sy2 = await R(() => ({ v: document.querySelector('#bm-replay-video').currentTime, t: window.__motionlab.state.badminton.ui.replay.state.t }));
    await page.click('#bm-rp-play');
    check('影片同步：播放時 3D 跟著影片時間', sy2.v > 4.05 && Math.abs(sy2.t - (sy2.v - 3.0)) < 0.15, JSON.stringify(sy2));
    await shot('replay-video', true);
    await page.click('#bm-rp-back');
    // 重新整理後：紀錄還在，提示重新選影片
    const vmid = await R(() => window.__motionlab.state.badminton.match.id);
    await page.reload();
    await page.click(`#bm-saved li[data-id="${vmid}"] [data-act="continue"]`);
    await page.waitForSelector('#view-bm-tag:not([hidden])');
    check('影片：重新整理後紀錄還在、請使用者重新選同一支影片', await page.isVisible('#bm-reattach') && await R(() => document.querySelector('#bm-reattach-msg').textContent.includes('bm-test.mp4') && window.__motionlab.state.badminton.match.rallies.length === 2));
    await page.setInputFiles('#bm-video-reattach', vid);
    await page.waitForSelector('#bm-video-card:not([hidden])');
    check('影片：重新選影片後可以播放', await page.isVisible('#bm-video'));
  }

  // ---------- 離開再回來、切運動 ----------
  await page.click('#btn-home');
  await pickSport(page, 'volleyball');
  await page.waitForTimeout(200);
  check('切到其他運動：標題列按鈕恢復原來的字', await R(() => document.querySelector('#btn-home').textContent.trim() === '分析另一支影片'));
  check('切到其他運動：羽球的元素都隱藏', await R(() => [...document.querySelectorAll('[data-sport="badminton"]')].every(e => e.hidden) && !document.querySelector('label[for="file-input"]').hidden));
  await pickSport(page, 'badminton');
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  check('切回羽球：比賽列表還在', await R(() => document.querySelectorAll('#bm-saved li').length) >= 2);
  await page.click('#btn-demo');
  await page.waitForSelector('#view-bm-analysis:not([hidden])');
  check('再次進入：示範正常', await R(() => window.__motionlab.state.badminton.demo && document.querySelectorAll('#bm-analysis-host .bm-sec').length >= 6));
  await R(() => window.__motionlab.state.badminton.ui.openReplay(0));
  await page.click('#btn-home');
  check('回首頁：3D 資源已釋放', await R(() => document.querySelectorAll('#bm-3d canvas').length === 0 && !window.__motionlab.state.badminton.ui.replay.state.viewer));
  check('沒有主控台錯誤或未處理的例外', errors.length === 0, errors.slice(0, 5).join(' | '));
  await context.close();

  // ---------- 關掉 WebGL：2D 後備 ----------
  const ctx2 = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000 });
  await ctx2.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (t, ...a) { return /webgl/i.test(t) ? null : orig.call(this, t, ...a); };
  });
  const p2 = await ctx2.newPage();
  const err2 = [];
  p2.on('pageerror', e => err2.push(e.message));
  p2.on('console', m => { if (m.type() === 'error' && !NOISE.some(r => r.test(m.text()))) err2.push(m.text()); });
  await p2.goto(`${URL0}?sport=badminton`);
  await p2.click('#btn-demo');
  await p2.waitForSelector('#view-bm-analysis:not([hidden])');
  const ri2 = await p2.evaluate(() => window.__motionlab.state.badminton.match.rallies.findIndex(r => r.shots.length >= 5));
  await p2.evaluate((i) => window.__motionlab.state.badminton.ui.openReplay(i), ri2);
  await p2.waitForSelector('#view-bm-replay:not([hidden])');
  const k2 = await p2.evaluate(() => ({ kind: window.__motionlab.state.badminton.ui.replay.state.viewer.info().kind, note: !document.querySelector('#bm-rp-2d-note').hidden }));
  check('沒有 WebGL：改用 2D 俯視動畫並說明', k2.kind === '2d' && k2.note, JSON.stringify(k2));
  await p2.click('#bm-rp-play');
  await p2.waitForTimeout(700);
  const k3 = await p2.evaluate(async () => {
    const r = window.__motionlab.state.badminton.ui.replay.state;
    const img = new Image(); img.src = r.viewer.snapshot(); await img.decode();
    const c = document.createElement('canvas'); c.width = 64; c.height = 64; const g = c.getContext('2d'); g.drawImage(img, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data; let s = 0, s2 = 0, n = 0; for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; s += l; s2 += l * l; n++; }
    return { t: r.t, std: Math.sqrt(s2 / n - (s / n) ** 2) };
  });
  check('沒有 WebGL：2D 動畫能播、畫面不是空白', k3.t > 0.05 && k3.std > 6, JSON.stringify(k3));
  await p2.screenshot({ path: path.join(OUT, `${tag}-replay-2d.png`), fullPage: true });
  const o2 = await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('沒有 WebGL：沒有水平捲動', o2 <= 0, `${o2} px`);
  check('沒有 WebGL：沒有主控台錯誤', err2.length === 0, err2.slice(0, 3).join(' | '));
  await ctx2.close();
  await browser.close();
}

(async () => {
  const t0 = Date.now();
  for (const [W, H] of VIEWPORTS) await run(W, H);
  log(`\n${failures ? `${failures} 項失敗、${passes} 項通過` : `全部通過（${passes} 項）`}（${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
