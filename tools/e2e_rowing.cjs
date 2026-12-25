// 端對端：划船機（docs/rowing/SPEC.md 8.2）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_rowing.cjs [輸出資料夾]
//   VIEWPORTS="400x860,1280x900"（預設兩種都跑）
//   CLIP=<影片路徑>（選填）：另外用選檔流程跑一支真實影片，只印數字（影片與結果不進版本庫）；CLIP_SLOW=倍率
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rowing-'));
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
  await ctx.route('**/js/sports/rowing/manifest.js', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()).replace("status: 'planned'", "status: 'beta'") });
  });
}

async function run(W, H) {
  const browser = await chromium.launch({ args: ARGS });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
  await asBeta(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push('console: ' + m.text()); });
  const R = (fn, arg) => page.evaluate(fn, arg);
  const tag = `${W}×${H}`;
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  log(`\n== ${tag} ==`);

  await page.goto(`${URL0}?sport=rowing`);
  await R(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('motionlab.rowing.')) localStorage.removeItem(k); });
  await page.goto(`${URL0}?sport=rowing`);
  await page.waitForSelector('#rowing-settings', { timeout: 20000 });
  const home = await R(() => ({
    sport: window.__motionlab.state.sport, beta: !!document.querySelector('[data-sport-btn="rowing"] .sp-beta'),
    h1: document.querySelector('#view-home h1[data-sport="rowing"]')?.textContent, guide: !!document.querySelector('#rowing-guide'),
    hist: document.querySelector('#rowing-history')?.textContent, betaNote: !!document.querySelector('#rowing-beta'),
    file: !document.querySelector('label[for="file-input"]').hidden, demo: !document.querySelector('#btn-demo').hidden,
  }));
  check(`${tag} 首頁：划船機（測試中）、設定表單、拍攝指引、紀錄、測試版說明、共用選檔與示範`, home.sport === 'rowing' && home.beta && /槳頻/.test(home.h1) && home.guide && /還沒有紀錄/.test(home.hist) && home.betaNote && home.file && home.demo, JSON.stringify(home));
  check(`${tag} 首頁沒有水平捲動`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `rowing_home_${W}.png`), fullPage: true });

  // ---------- 示範 ----------
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.rowing?.res?.ok, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  const demo = await R(() => {
    const v = document.querySelector('#view-rowing-result');
    return {
      visible: !v.hidden, tiles: v.querySelectorAll('#rowing-tiles .tile').length, count: v.querySelector('[data-tile="count"] .v')?.textContent,
      marksC: v.querySelectorAll('[data-mark="catch"]').length, marksF: v.querySelectorAll('[data-mark="finish"]').length,
      angles: v.querySelectorAll('#rowing-angles tbody tr').length, charts: v.querySelectorAll('#rowing-charts .rowing-chart svg').length,
      rows: v.querySelectorAll('#rowing-strokes tbody tr').length, seqHidden: v.querySelector('#rowing-seq').hidden, obsHidden: v.querySelector('#rowing-obs').hidden,
      tierNote: !!v.querySelector('#rowing-tier-note'), demoNote: /模擬資料/.test(v.querySelector('#rowing-notices').textContent), player: !!v.querySelector('#rowing-player canvas'),
      quality: v.querySelector('#rowing-quality').textContent,
    };
  });
  check(`${tag} 示範：結果頁、5 塊摘要磚、20 槳`, demo.visible && demo.tiles === 5 && demo.count?.startsWith('20') && demo.rows === 20, JSON.stringify(demo));
  check(`${tag} 示範：時間軸 20 個入水點與 20 個結束點標記、回放`, demo.marksC === 20 && demo.marksF === 20 && demo.player);
  check(`${tag} 示範：角度表 7 列、逐槳圖表 ≥ 3 張`, demo.angles === 7 && demo.charts >= 3, `${demo.angles}/${demo.charts}`);
  check(`${tag} 上線分級「只給數字」：順序圖與觀察卡片不顯示、有說明；標明模擬資料`, demo.seqHidden && demo.obsHidden && demo.tierNote && demo.demoNote);
  // 審查第 15 項：角度的「參考值」字樣（角度卡、說明、逐槳表的欄名、逐槳圖表的標題）
  const cap = await R(() => { const v = document.querySelector('#view-rowing-result'); return { sub: v.querySelector('#rowing-angles .card-head .sub')?.textContent, tier: v.querySelector('#rowing-tier-note')?.textContent, heads: [...v.querySelectorAll('#rowing-strokes thead th')].map(t => t.textContent).join('|'), chart: [...v.querySelectorAll('.rowing-chart-title')].map(e => e.textContent).join('|'), angleNote: v.querySelector('#rowing-angles .fine')?.textContent }; });
  check(`${tag} 角度都標「參考值」：角度卡、逐槳表的軀幹欄、圖表標題；說明「誤差可能超過 8°」`, cap.sub === '參考值' && /誤差可能超過 8°/.test(cap.tier) && /入水軀幹（參考值）/.test(cap.heads) && /結束軀幹（參考值）/.test(cap.heads) && /軀幹角（參考值）/.test(cap.chart) && /誤差可能超過 8°/.test(cap.angleNote), JSON.stringify(cap));
  check(`${tag} 結果頁沒有水平捲動`, (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: path.join(OUT, `rowing_demo_${W}.png`), fullPage: true });

  // 點時間軸的入水點 → 影片跳到該時刻（誤差 ≤ 1 格）
  const want = await R(() => window.__motionlab.state.rowing.res.strokes[2].tCatch);
  await page.click('[data-mark="catch"][data-stroke="3"]', { force: true });
  await page.waitForTimeout(150);
  const got = await R(() => window.__motionlab.state.rowing.player.time);
  check(`${tag} 點第 3 槳的入水點 ▲ → 回放跳到 ${want.toFixed(3)} 秒（誤差 ≤ 1 格）`, Math.abs(got - want) <= 1 / 30 + 1e-6, got.toFixed(3));
  await page.click('[data-jump-kind="finish"]');
  await page.click('#rowing-next');
  await page.waitForTimeout(100);
  const fin = await R(() => ({ t: window.__motionlab.state.rowing.player.time, want: window.__motionlab.state.rowing.res.strokes[3].tFinish, info: document.querySelector('.rowing-jump-info').textContent }));
  check(`${tag} 「只看結束點」＋「下一槳」→ 第 4 槳的結束點`, Math.abs(fin.t - fin.want) <= 1 / 30 + 1e-6 && /第 4 槳的結束點/.test(fin.info), JSON.stringify(fin));

  // 刪除一槳
  await page.click('[data-del="5"]');
  await page.waitForTimeout(200);
  const del = await R(() => ({ count: window.__motionlab.state.rowing.res.summary.count, edited: !!document.querySelector('#rowing-edited'), marks: document.querySelectorAll('[data-mark="catch"]').length, tile: document.querySelector('[data-tile="count"] .v').textContent }));
  check(`${tag} 刪除第 5 槳 → 槳數減 1、出現「已手動修改」`, del.count === 19 && del.edited && del.marks === 19 && del.tile.startsWith('19'), JSON.stringify(del));

  // CSV
  const dlP = page.waitForEvent('download', { timeout: 10000 }).catch(() => null);
  await page.click('#rowing-csv');
  const dl = await dlP;
  let csv = null;
  if (dl) { const p = path.join(OUT, `rowing_${W}.csv`); await dl.saveAs(p); csv = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r\n/); }
  check(`${tag} CSV：列數＝槳數＋表頭，欄位正確`, csv && csv.length === 21 && csv[0].startsWith('槳,入水點_秒') && csv.every(l => l.split(',').length === csv[0].split(',').length), csv ? `${csv.length} 列` : '沒有下載');
  check(`${tag} CSV（只給數字）：沒有順序欄位、角度欄標「_參考值」`, csv && !/腿_t10|背在腿50|座椅領先|手過膝時膝角/.test(csv[0]) && /入水軀幹角_參考值/.test(csv[0]) && !/,入水軀幹角,/.test(csv[0]), csv ? csv[0] : '');

  // 存到紀錄 → 重新整理後還在
  await page.click('#rowing-save');
  const msg = await R(() => document.querySelector('#rowing-act-msg').textContent);
  await page.goto(`${URL0}?sport=rowing`);
  await page.waitForSelector('#rowing-history');
  const hist = await R(() => ({ items: document.querySelectorAll('#rowing-history li').length, text: document.querySelector('#rowing-history').textContent }));
  check(`${tag} 存到紀錄 → 重新整理後還在`, /已存到紀錄/.test(msg) && hist.items === 1 && /19 槳/.test(hist.text) && /模擬資料/.test(hist.text), JSON.stringify({ msg, ...hist }));

  // ---------- 測試入口：合成影格（tier full 畫順序圖與觀察；用來檢查畫面，不對使用者開放） ----------
  const full = await R(async () => {
    const m = await import(new URL('js/sports/rowing/synth.js', location.href).href);
    const s = window.__motionlab.state.rowing.loadFrames(m.synthRowing({ strokes: 14, spm: 30, ratio: 1.5, base: { drive: { legs: [0, 0.6], back: [0, 0.5], arms: [0.6, 1] } } }).frames, { tier: 'full', demo: true });
    await new Promise(r => setTimeout(r, 200));
    const v = document.querySelector('#view-rowing-result');
    return { ...s, seq: !v.querySelector('#rowing-seq').hidden, rects: v.querySelectorAll('#rowing-seq [data-seq]').length, obs: [...v.querySelectorAll('#rowing-obs [data-obs]')].map(e => e.dataset.obs), visible: !v.hidden };
  });
  check(`${tag} 合成影格（14 槳、槳頻 30）：槳數與槳頻正確`, full.ok && full.count === 14 && Math.abs(full.spm - 30) < 0.3, JSON.stringify(full));
  check(`${tag} 測試入口 tier=full：順序圖（6 條）與觀察卡片（背早開）畫得出來`, full.seq && full.rects === 6 && full.obs.includes('early_back'), JSON.stringify(full));
  check(`${tag} tier=full 的結果頁沒有水平捲動`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `rowing_full_${W}.png`), fullPage: true });
  // 拒絕：只有 2 槳
  const ref = await R(async () => {
    const m = await import(new URL('js/sports/rowing/synth.js', location.href).href);
    window.__motionlab.state.rowing.loadFrames(m.synthRowing({ strokes: 2 }).frames, {});
    return { text: document.querySelector('#rowing-refused')?.textContent, tiles: document.querySelector('#rowing-tiles').hidden, save: document.querySelector('#rowing-save').disabled };
  });
  check(`${tag} 只有 2 槳 → 說明「只找到 2 槳」、不給數字、不能存`, /只找到 2 槳/.test(ref.text || '') && ref.tiles && ref.save, JSON.stringify(ref));

  // ---------- 切到別的運動再切回來：回放與動畫已釋放 ----------
  await page.click('#btn-demo').catch(() => {});
  await page.goto(`${URL0}?sport=rowing`);
  await page.waitForSelector('#rowing-settings');
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.rowing?.res?.ok, null, { timeout: 30000 });
  await page.click('#btn-home');
  await R(() => window.__motionlab.setSport('lift'));
  await page.waitForTimeout(300);
  const left = await R(() => ({ player: window.__motionlab.state.rowing.hasPlayer, canvases: document.querySelectorAll('#rowing-player canvas').length, videos: document.querySelectorAll('#view-rowing-result video').length }));
  await R(() => window.__motionlab.setSport('rowing'));
  await page.waitForSelector('#rowing-settings');
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.rowing?.res?.ok && window.__motionlab.state.rowing.hasPlayer, null, { timeout: 30000 });
  const back = await R(() => document.querySelectorAll('#rowing-player canvas').length);
  check(`${tag} 切到重量訓練：回放已釋放；切回來再看示範正常`, !left.player && left.canvases === 0 && left.videos === 0 && back === 1, JSON.stringify({ left, back }));

  check(`${tag} 沒有 console 錯誤`, errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
}

// 沒有內建姿勢模型：攔掉模型檔，首頁要說明、選檔要被擋下
async function noModel() {
  const browser = await chromium.launch({ args: ARGS });
  const bctx = await browser.newContext({ viewport: { width: 400, height: 860 } });
  await asBeta(bctx);
  const page = await bctx.newPage();
  await page.route(/pose_landmarker_.*\.task/, r => r.fulfill({ status: 404, body: '' }));
  await page.goto(`${URL0}?sport=rowing`);
  await page.waitForFunction(() => window.__motionlab?.state?.poseReady === false, null, { timeout: 20000 }).catch(() => {});
  await R0(page, () => window.__motionlab.setSport('lift'));
  await R0(page, () => window.__motionlab.setSport('rowing'));
  await page.waitForSelector('#rowing-settings');
  const r = await R0(page, () => ({ note: document.querySelector('#rowing-nomodel')?.textContent || '', box: !document.querySelector('#model-box').hidden }));
  check('沒有姿勢模型：首頁說明划船機需要模型、看得到「姿勢模型」卡片', /沒有內建姿勢模型/.test(r.note) && r.box, JSON.stringify(r));
  await browser.close();
}
const R0 = (page, fn, arg) => page.evaluate(fn, arg);

// 選填：真實影片（只印數字）
async function clip(file) {
  const browser = await chromium.launch({ args: ARGS });
  const bctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await asBeta(bctx);
  const page = await bctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${URL0}?sport=rowing`);
  await page.waitForSelector('#rowing-settings');
  if (process.env.CLIP_SLOW) await page.selectOption('#rowing-settings select[name="slow"]', process.env.CLIP_SLOW);
  if (process.env.CLIP_MODEL) await page.selectOption('#rowing-settings select[name="model"]', process.env.CLIP_MODEL);
  page.on('dialog', d => d.accept());
  await page.setInputFiles('#file-input', file);
  await page.waitForFunction(() => window.__motionlab.state.rowing?.res || document.querySelector('#home-error:not([hidden])'), null, { timeout: 900000 });
  const r = await page.evaluate(() => {
    const res = window.__motionlab.state.rowing?.res;
    if (!res) return { error: document.querySelector('#home-error').textContent };
    return { ok: res.ok, refused: res.refused, count: res.summary?.count, spm: res.summary?.spmMean, ratio: res.summary?.ratioMean, view: res.view && { level: res.view.level, yaw: res.view.yawDeg, side: res.view.side }, dir: res.dir, conf: res.quality?.conf, fps: res.quality?.fps, posePct: res.quality?.posePct, problems: res.quality?.problems?.map(p => p.id), camera: res.quality?.camera && { moving: res.quality.camera.moving, range: res.quality.camera.rangePx, known: res.quality.camera.known }, catches: res.strokes?.map(s => +s.tCatch.toFixed(3)), finishes: res.strokes?.map(s => +s.tFinish.toFixed(3)), origin: res.series?.origin, handle: res.series?.handle };
  });
  log('CLIP ' + path.basename(file) + ' ' + JSON.stringify(r));
  await page.screenshot({ path: path.join(OUT, `rowing_clip_${path.basename(file)}.png`), fullPage: true });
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
