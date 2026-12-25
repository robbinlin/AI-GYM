// 實拍評分（docs/table-tennis/SPEC.md 10.3、10.4）：在無頭 Chromium 裡用真正的介面流程跑公開影片，把結果寫成 JSON。
// 影片與輸出都只放在版本庫外面的資料夾（平台第 11 節）；這支程式本身不含任何影片的衍生資料。
// 用法：
//   C：node tools/e2e_table-tennis-real.cjs stroke <影片> <輸出.json> [hand=R|L] [pick=x,y] [slow=1]
//   B：node tools/e2e_table-tennis-real.cjs auto <影片> <輸出.json> [t0=秒] [t1=秒] [force=1]
//   URL=http://localhost:<port>/index.html（必填，用自己的埠）
const { chromium } = require('playwright');
const fs = require('fs');
const URL0 = (process.env.URL || '').replace(/[?#].*$/, '');
const [mode, clip, out, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map(s => s.split('=')));
if (!URL0 || !mode || !clip || !out) { console.error('用法見檔頭；URL 環境變數必填'); process.exit(2); }

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL0 + '?sport=table-tennis&tt-auto=1');
  await page.waitForSelector('#table-tennis-tag-novideo', { timeout: 20000 });
  const t0 = Date.now();
  let result;
  if (mode === 'stroke') {
    await page.waitForFunction(() => window.__motionlab.state.poseReady != null, null, { timeout: 20000 }).catch(() => {});
    await page.setInputFiles('#table-tennis-file-stroke', clip);
    await page.waitForSelector('#view-table-tennis-pick:not([hidden])');
    if (opt.hand) await page.selectOption('#table-tennis-stroke-hand', opt.hand);
    if (opt.slow) await page.selectOption('#table-tennis-stroke-slow', opt.slow);
    if (opt.pick) {
      await page.click('#table-tennis-stroke-pick');
      await page.waitForSelector('.ppick-canvas');
      const [x, y] = opt.pick.split(',').map(Number);
      const box = await page.$eval('.ppick-canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cw: c.width, ch: c.height }; });
      // pick 給的是原始影片像素的比例（0–1）
      await page.mouse.click(box.x + x * box.w, box.y + y * box.h);
      await page.click('.ppick-actions .btn.primary');
    } else await page.click('#table-tennis-stroke-go');
    await page.waitForSelector('#view-table-tennis-stroke:not([hidden]), #home-error:not([hidden])', { timeout: 30 * 60 * 1000 });
    result = await page.evaluate(() => {
      const st = window.__motionlab.state.tableTennis.stroke;
      const err = document.querySelector('#home-error'); if (!st.res) return { error: err?.textContent || 'no result' };
      return { fpsSource: st.res.fpsSource, hand: st.res.hand, handAuto: st.res.handAuto, detected: st.res.detected, total: st.res.total,
        strokes: st.res.strokes.filter(s => !s.removed).map(s => ({ t: s.t, hand: s.strokeHand, style: s.style, metrics: s.metrics })), stability: st.res.stability };
    });
    // dumpRaw=1：連逐格的姿勢一起寫出（只寫到版本庫外的輸出檔，給離線重算與抽格比較用）
    if (opt.dumpRaw && !result.error) result.raw = await page.evaluate(() => { const r = window.__motionlab.state.tableTennis.stroke.raw; return { fps: r.fps, fpsNative: r.fpsNative, fpsMeasured: r.fpsMeasured, slow: r.slow, width: r.width, height: r.height, frames: r.frames.map(f => ({ t: f.t, tv: f.tv, lm: f.lm, world: f.world })) }; });
  } else if (mode === 'auto') {
    if (await page.$('#table-tennis-exp')) await page.check('#table-tennis-exp');
    await page.setInputFiles('#table-tennis-file-auto', clip);
    await page.waitForSelector('#view-table-tennis-auto:not([hidden])');
    for (const c of await page.$$('#view-table-tennis-auto [data-check]')) await c.check();
    if (opt.t0) await page.fill('#table-tennis-seg-t0', opt.t0);
    if (opt.t1) await page.fill('#table-tennis-seg-t1', opt.t1);
    await page.click('#table-tennis-auto-next');
    await page.waitForSelector('#view-table-tennis-auto #table-tennis-setup-ok');
    await page.click('#view-table-tennis-auto #table-tennis-setup-ok');
    await page.waitForSelector('#view-table-tennis-review:not([hidden])', { timeout: 10 * 60 * 1000 });
    if (opt.force && await page.$('#table-tennis-auto-force')) { await page.click('#table-tennis-auto-force'); await page.waitForSelector('#view-table-tennis-review:not([hidden]) #table-tennis-tl', { timeout: 600000 }); }
    result = await page.evaluate(() => {
      const a = window.__motionlab.state.tableTennis.auto.analysis;
      return { ok: a.ok, reason: a.reason, quality: a.quality, rallies: a.rallies, onsets: a.onsets.map(o => ({ t: o.t, s: o.strength, k: o.kind })) };
    });
  }
  result.seconds = Math.round((Date.now() - t0) / 1000);
  result.errors = errors;
  fs.writeFileSync(out, JSON.stringify(result, null, 1));
  console.log(`寫入 ${out}（${result.seconds} 秒）`);
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
