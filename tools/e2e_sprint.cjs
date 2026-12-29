// 端對端：短跑，v1 的 47 項（docs/sprint/SPEC.md 8.2）。v2 的項目在 e2e_sprint_v2.cjs。
// v2 之後的改動（docs/sprint/SPEC_V2.md 實作紀錄 P4）：模式與運動的名稱；CSV 先去掉 # 開頭的註解列；表格的數字讀 .est-v（每格現在是「數值 ± 誤差」）。判斷式不變。
// 整合時步長、步頻、速度在上線分級改成隱藏（± 的涵蓋率沒達到，gates.js）：三項示範的檢查改成照閘門表——該顯示的要有、隱藏的在圖與磚裡都不可以有數字。
// 第一輪審查之後（實作紀錄「第一輪審查的修正」）：上線分級的逐步表收在「還不顯示的項目」裡，點「—」之前先展開；沒有數字時不能存，所以「存到紀錄」改用測試入口的結果。判斷式不變。
// P1–P3 的模組還是【樁檔】時，用 e2e_sprint_v2_data.mjs 的替身。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_sprint.cjs [輸出資料夾]
//   VIEWPORTS="400x860,1280x900"（預設兩種都跑）
//   CLIP=<影片路徑>（選填）：另外用選檔流程跑一支真實影片（標記一律跳過），只印數字（影片與結果不進版本庫）；CLIP_SLOW、CLIP_MODEL
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-sprint-'));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const log = (s) => console.log(s);
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };
const ARGS = ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
const IGNORE = /XNNPACK|GL version|gl_context|OpenGL error checking/;


// manifest 是 planned（照規格 9.3 暫不開放）：測試時用 page.route 把它改成 beta，走完整的流程（不改任何程式檔）
async function asBeta(ctx) {
  const used = await (await import('./e2e_sprint_v2_data.mjs')).routeStubs(ctx);
  await ctx.route('**/js/sports/sprint/manifest.js', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()).replace("status: 'planned'", "status: 'beta'") });
  });
  return used;
}

async function run(W, H) {
  const browser = await chromium.launch({ args: ARGS });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
  const standIns = await asBeta(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push('console: ' + m.text()); });
  const R = (fn, arg) => page.evaluate(fn, arg);
  const tag = `${W}×${H}`;
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  log(`\n== ${tag} ==`);
  await page.goto(`${URL0}?sport=sprint`);
  await R(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('motionlab.sprint.')) localStorage.removeItem(k); });
  await page.goto(`${URL0}?sport=sprint`);
  await page.waitForSelector('#sprint-settings', { timeout: 20000 });
  const home = await R(() => ({
    sport: window.__motionlab.state.sport, beta: !!document.querySelector('[data-sport-btn="sprint"] .sp-beta'),
    limits: document.querySelectorAll('#sprint-limits li').length, modes: [...document.querySelectorAll('#sprint-settings select[name="mode"] option')].map(o => o.value),
    dists: document.querySelectorAll('#sprint-dists input').length, guide: !!document.querySelector('#sprint-guide'), hist: !!document.querySelector('#sprint-history'), note: !!document.querySelector('#sprint-beta'),
  }));
  check(`${tag} 首頁：短跑（測試中）、六個限制、模式只有「途中跑」、標記距離、指引、紀錄`, home.sport === 'sprint' && home.beta && home.limits === 6 && home.modes.join() === 'fly' && home.dists === 2 && home.guide && home.hist && home.note, JSON.stringify(home));
  await page.selectOption('#sprint-settings select[name="nMarkers"]', '3');
  check(`${tag} 標記數改成 3 → 3 個距離欄位`, (await R(() => document.querySelectorAll('#sprint-dists input').length)) === 3);
  check(`${tag} 首頁沒有水平捲動`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `sprint_home_${W}.png`), fullPage: true });

  // ---------- 示範（上線分級：途中模式、沒有觸地時間） ----------
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.sprint?.res, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  const demo = await R(() => {
    const v = document.querySelector('#view-sprint-result'), r = window.__motionlab.state.sprint.res;
    return { ok: r.ok, visible: !v.hidden, tiles: v.querySelectorAll('#sprint-tiles .tile').length, bands: v.querySelectorAll('.sprint-band').length, rows: v.querySelectorAll('#sprint-steps tbody tr').length,
      dashes: v.querySelectorAll('#sprint-steps .sprint-dash').length, start: v.querySelector('#sprint-start').hidden, charts: v.querySelectorAll('#sprint-charts .sprint-chart svg').length,
      splits: v.querySelectorAll('[data-split]').length, tierNote: !!v.querySelector('#sprint-tier-note'), mode: r.mode, lenTile: v.querySelector('[data-tile="length"] .v').textContent, lenWhy: v.querySelector('[data-tile="length"] .n').textContent };
  });
  // 上線分級的閘門表：步長、步頻、速度各有一張圖；隱藏的就不可以有
  const on = await R(async () => { const g = (await import(new URL('js/sports/sprint/gates.js', location.href).href)).GATES.mediapipe; return Object.fromEntries(['length', 'freq', 'stepSpeed'].map(k => [k, g[k] !== 'hidden'])); });
  const nCharts = Object.values(on).filter(Boolean).length;
  check(`${tag} 示範：結果頁、摘要磚、6 次觸地的區段、5 步的逐步表、圖表、分段`, demo.ok && demo.visible && demo.tiles >= 5 && demo.bands === 6 && demo.rows === 5 && demo.charts === nCharts && demo.splits === 3, JSON.stringify(demo));
  check(`${tag} 上線分級：途中模式、起跑卡不顯示、觸地／騰空是「—」、有說明`, demo.mode === 'fly' && demo.start && demo.dashes >= 10 && demo.tierNote && (on['length'] ? /\d/.test(demo.lenTile) : demo.lenTile === '—' && !!demo.lenWhy), JSON.stringify(demo));
  await page.click('#sprint-hidden > summary');
  await page.click('#sprint-steps .sprint-dash');
  const why = await R(() => document.querySelector('#sprint-why').textContent);
  check(`${tag} 點「—」→ 說明原因`, /還沒有用真實高幀率影片驗證/.test(why), why);
  // 審查第 1、3、15 項：上線分級的結果頁在任何地方都拿不到觸地時間（手動修正卡沒有離地時刻、時間軸區段等寬）、沒有著地角度；步長／速度／分段有「只用合成資料驗證過」
  const gate = await R(() => {
    const v = document.querySelector('#view-sprint-result');
    const widths = [...v.querySelectorAll('.sprint-band')].map(b => b.style.width);
    return { edit: v.querySelector('#sprint-edit').textContent, offBtn: !!v.querySelector('[data-edit="off+"]'), widths: [...new Set(widths)], heads: [...v.querySelectorAll('#sprint-steps thead th')].map(t => t.textContent).join('|'),
      lenNote: v.querySelector('#sprint-length-note')?.textContent || '', splitNote: v.querySelector('#sprint-splits-note')?.textContent || '', lenTile: v.querySelector('[data-tile="length"] .n')?.textContent || '',
      speedChart: [...v.querySelectorAll('.sprint-chart-title')].map(e => e.textContent).find(t => t.includes('速度')) || '', res: JSON.stringify(window.__motionlab.state.sprint.res.contacts.map(c => c.tOff)) };
  });
  check(`${tag} 上線分級：手動修正卡沒有「離地」、時間軸區段等寬、結果裡沒有離地時刻`, !/離地/.test(gate.edit) && !gate.offBtn && gate.widths.length === 1 && /^\[(null,?)+\]$/.test(gate.res), JSON.stringify(gate));
  check(`${tag} 上線分級：逐步表沒有著地角度欄；步長、速度、分段都標「只用合成資料驗證過」`, !/小腿角|軀幹角/.test(gate.heads) && /只用合成資料驗證過/.test(gate.lenNote) && /只用合成資料驗證過/.test(gate.splitNote) && (on['length'] ? /只用合成資料驗證過/.test(gate.lenTile) : /還沒有用真實影片驗證過/.test(gate.lenTile)) && (on.stepSpeed ? /只用合成資料驗證過/.test(gate.speedChart) : gate.speedChart === ''), JSON.stringify(gate));
  check(`${tag} 結果頁沒有水平捲動（逐步表在自己的容器裡捲）`, (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: path.join(OUT, `sprint_demo_${W}.png`), fullPage: true });

  // 點時間軸的第 3 次觸地 → 回放跳到著地、手動修正 +1 格
  await page.click('[data-contact="2"]', { force: true });
  const sel = await R(() => ({ t: window.__motionlab.state.sprint.player.time, want: window.__motionlab.state.sprint.res.contacts[2].tTouch }));
  check(`${tag} 點第 3 次觸地 → 回放跳到著地（≤ 1 格）`, Math.abs(sel.t - sel.want) <= 1 / 240 + 1e-6, JSON.stringify(sel));
  const before = await R(() => window.__motionlab.state.sprint.res.steps.map(s => s.stepRaw));
  await page.click('[data-edit="touch+"]');
  await page.waitForTimeout(150);
  const after = await R(() => ({ steps: window.__motionlab.state.sprint.res.steps.map(s => s.stepRaw), edited: !!document.querySelector('#sprint-edited') }));
  check(`${tag} 第 3 次著地 +1 格 → 第 2、3 步重算、其他不變、「已手動修改」`, after.edited && Math.abs(after.steps[1] - before[1] - 1 / 240) < 1e-6 && Math.abs(after.steps[2] - before[2] + 1 / 240) < 1e-6 && after.steps[0] === before[0] && after.steps[3] === before[3], JSON.stringify({ before, after }));

  // CSV
  const dlP = page.waitForEvent('download', { timeout: 10000 }).catch(() => null);
  await page.click('#sprint-csv');
  const dl = await dlP;
  let csv = null;
  if (dl) { const p = path.join(OUT, `sprint_${W}.csv`); await dl.saveAs(p); csv = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r\n/).filter(l => !l.startsWith('#')); }
  const nSteps = await R(() => window.__motionlab.state.sprint.res.steps.length);
  check(`${tag} CSV：表頭＋每步一列＋分段 3 列（途中模式沒有起跑事件）`, csv && csv.length === 1 + nSteps + 3 && csv[0].startsWith('列,種類'), csv ? `${csv.length} 列` : '沒有下載');
  { const head = csv ? csv[0].split(',') : []; const rows = csv ? csv.slice(1).map(l => l.split(',')).filter(c => c[1] === '步') : [];
    check(`${tag} CSV（上線分級）：離地、觸地、騰空、著地角度欄都是空的`, rows.length > 0 && rows.every(c => ['離地_秒', '觸地_秒', '騰空_秒', '著地小腿角', '著地軀幹角'].every(k => c[head.indexOf(k)] === '')), csv ? csv[1] : ''); }

  // ---------- 測試入口：tier=full（起跑卡、觸地時間）、30 fps、標記的各種情況 ----------
  const synth = (o, meta) => R(async ([o, meta]) => {
    const m = await import(new URL('js/sports/sprint/synth.js', location.href).href);
    const d = m.synthSprint(o);
    const mk = meta.markers === 'none' ? null : meta.markers === 'two' ? [d.markers[0], d.markers[2]] : meta.markers === 'wrong' ? d.markers.map((p, i) => ({ ...p, m: i === 2 ? 4 : p.m })) : d.markers;
    const s = window.__motionlab.state.sprint.loadFrames(d.frames, { markers: mk, tier: meta.tier, mode: meta.mode ?? 'start', width: d.width, height: d.height, heightM: m.STATURE_M });
    await new Promise(r => setTimeout(r, 150));
    const v = document.querySelector('#view-sprint-result');
    const num = (td) => (td.querySelector('.est-v') || td).textContent;
    return { ...s, startCard: !v.querySelector('#sprint-start').hidden, contactCells: [...v.querySelectorAll('#sprint-steps tbody tr')].map(tr => num(tr.children[2])), lenCells: [...v.querySelectorAll('#sprint-steps tbody tr')].map(tr => num(tr.children[4])), problems: [...v.querySelectorAll('[data-problem]')].map(p => p.dataset.problem), why: (() => { const b = v.querySelector('#sprint-steps .sprint-dash'); return b ? b.dataset.why : null; })() };
  }, [o, meta]);
  const full = await synth({ fps: 240 }, { tier: 'full' });
  check(`${tag} tier=full、240 fps：起跑卡、觸地時間有數字、6 次觸地`, full.ok && full.startCard && full.contacts === 6 && full.contactCells.every(c => /^0\.\d{3}$/.test(c)), JSON.stringify(full));
  check(`${tag} tier=full 的結果頁沒有水平捲動`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `sprint_full_${W}.png`), fullPage: true });
  // 存到紀錄
  await page.click('#sprint-save');
  await page.goto(`${URL0}?sport=sprint`);
  await page.waitForSelector('#sprint-history');
  const hist = await R(() => document.querySelectorAll('#sprint-history li').length);
  check(`${tag} 存到紀錄 → 重新整理後還在`, hist === 1, String(hist));
  const low = await synth({ fps: 30 }, { tier: 'full' });
  check(`${tag} 30 fps：觸地時間欄是「—」，點了說明幀率`, low.ok && low.contactCells.every(c => c === '—') && /100 fps/.test(low.why || ''), JSON.stringify(low));
  const two = await synth({ fps: 240 }, { tier: 'full', markers: 'two' });
  check(`${tag} 2 個標記：有步長，資料品質寫「無法檢查鏡頭有沒有對正」`, two.ok && two.problems.includes('ground_two') && two.lenCells.every(c => /^\d\.\d\d$/.test(c)), JSON.stringify(two));
  const wrong = await synth({ fps: 240 }, { tier: 'full', markers: 'wrong' });
  check(`${tag} 填錯距離（3 點）：出現錯誤、沒有步長`, wrong.ok && wrong.problems.includes('ground_residual') && wrong.lenCells.every(c => c === '—'), JSON.stringify(wrong));
  const none = await synth({ fps: 240 }, { tier: 'full', markers: 'none' });
  check(`${tag} 跳過標記：沒有步長、有說明`, none.ok && none.problems.includes('no_markers') && none.lenCells.every(c => c === '—'), JSON.stringify(none));
  const few = await synth({ steps: 2 }, { tier: 'full' });
  check(`${tag} 只有 2 次著地 → 說明、不能存`, !few.ok && /只找到 2 次著地/.test(few.refused?.text || '') && (await R(() => document.querySelector('#sprint-save').disabled)), JSON.stringify(few));

  // ---------- 切走再切回來 ----------
  await page.goto(`${URL0}?sport=sprint`);
  await page.waitForSelector('#sprint-settings');
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.sprint?.hasPlayer, null, { timeout: 30000 });
  await page.click('#btn-home');
  await R(() => window.__motionlab.setSport('lift'));
  await page.waitForTimeout(300);
  const left = await R(() => ({ player: window.__motionlab.state.sprint.hasPlayer, canvases: document.querySelectorAll('#sprint-player canvas').length }));
  await R(() => window.__motionlab.setSport('sprint'));
  await page.waitForSelector('#sprint-settings');
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.sprint?.hasPlayer, null, { timeout: 30000 });
  check(`${tag} 切到重量訓練：回放已釋放；切回來再看示範正常`, !left.player && left.canvases === 0, JSON.stringify(left));
  if (standIns.size) log(`      （這些模組還是樁檔，用替身：${[...standIns].join('、')}）`);
  check(`${tag} 沒有 console 錯誤`, errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
}

async function noModel() {
  const browser = await chromium.launch({ args: ARGS });
  const bctx = await browser.newContext({ viewport: { width: 400, height: 860 } });
  await asBeta(bctx);
  const page = await bctx.newPage();
  await page.route(/pose_landmarker_.*\.task/, r => r.fulfill({ status: 404, body: '' }));
  await page.goto(`${URL0}?sport=sprint`);
  await page.waitForFunction(() => window.__motionlab?.state?.poseReady === false, null, { timeout: 20000 }).catch(() => {});
  await page.evaluate(() => window.__motionlab.setSport('lift'));
  await page.evaluate(() => window.__motionlab.setSport('sprint'));
  await page.waitForSelector('#sprint-settings');
  const r = await page.evaluate(() => ({ note: document.querySelector('#sprint-nomodel')?.textContent || '', box: !document.querySelector('#model-box').hidden }));
  check('沒有姿勢模型：首頁說明短跑需要模型、看得到「姿勢模型」卡片', /沒有內建姿勢模型/.test(r.note) && r.box, JSON.stringify(r));
  await browser.close();
}

// 選填：真實影片（標記跳過，只印數字）
async function clip(file) {
  const browser = await chromium.launch({ args: ARGS });
  const bctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await asBeta(bctx);
  const page = await bctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${URL0}?sport=sprint`);
  await page.waitForSelector('#sprint-settings');
  if (process.env.CLIP_SLOW) await page.selectOption('#sprint-settings select[name="slow"]', process.env.CLIP_SLOW);
  if (process.env.CLIP_MODEL) await page.selectOption('#sprint-settings select[name="model"]', process.env.CLIP_MODEL);
  await page.setInputFiles('#file-input', file);
  await page.waitForSelector('#sprint-skip', { timeout: 60000 });
  await page.click('#sprint-skip');
  await page.waitForFunction(() => window.__motionlab.state.sprint?.res || document.querySelector('#home-error:not([hidden])'), null, { timeout: 900000 });
  const r = await page.evaluate(() => {
    const res = window.__motionlab.state.sprint?.res;
    if (!res) return { error: document.querySelector('#home-error').textContent };
    return { ok: res.ok, refused: res.refused, fps: res.quality?.fpsEff, posePct: res.quality?.posePct, H: res.quality?.H, view: res.view && { level: res.view.level, yaw: res.view.yawDeg }, camera: res.quality?.camera && { moving: res.quality.camera.moving, range: res.quality.camera.rangePx }, problems: res.quality?.problems?.map(p => p.id), contacts: res.contacts?.map(c => +c.tTouch.toFixed(3)), freq: res.summary?.freqMean };
  });
  log('CLIP ' + path.basename(file) + ' ' + JSON.stringify(r));
  await page.screenshot({ path: path.join(OUT, `sprint_clip_${path.basename(file)}.png`), fullPage: true });
  check(`真實影片 ${path.basename(file)}：跑完沒有頁面錯誤`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

(async () => {
  if (process.env.CLIP) { for (const f of process.env.CLIP.split(',')) await clip(f); }
  else {
    for (const [W, H] of VIEWPORTS) await run(W, H);
    await noModel();
  }
  log(`\n${pass} passed, ${fail} failed  (screenshots: ${OUT})`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
