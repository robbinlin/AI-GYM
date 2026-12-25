// 公開影片驗證用：一支影片 → 指定抽樣格與點槓片的位置 → 分析 → 把數字印成 JSON（不存任何影格或關節點）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_lifts_real.cjs <影片> <動作> <抽樣格> <x,y|auto> [身高cm] [模型]
const { chromium } = require('playwright');
(async () => {
  const [file, ex, si = '0', tap = 'auto', hcm = '175', model = 'full'] = process.argv.slice(2);
  const base = (process.env.URL || 'http://localhost:8801/index.html').split('?')[0];
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(`${base}?sport=lift`);
  await page.selectOption('#settings [name="exercise"]', ex);
  await page.selectOption('#settings [name="model"]', model);
  await page.fill('#settings [name="heightCm"]', hcm);
  const t0 = Date.now();
  await page.setInputFiles('#file-input', file);
  await page.waitForSelector('#align-panel:not([hidden])', { timeout: 300000 });
  const prep = await page.evaluate(() => { const p = window.__motionlab.state.prep; return { W: p.W, H: p.H, fps: p.fps, auto: p.auto ? { cx: p.auto.cx, cy: p.auto.cy, r: p.auto.r, sampleIndex: p.auto.sampleIndex } : null, samples: p.samples.map(s => +s.t.toFixed(2)), poseSamples: p.poseSamples }; });
  await page.evaluate((i) => { const el = document.querySelector('#align-sample'); el.value = i; el.dispatchEvent(new Event('input')); }, +si);
  if (tap.startsWith('m:')) {
    // 手動對位：直接給圓圈（等同使用者把圓圈拖到槓片上、調整大小）
    const [cx, cy, r] = tap.slice(2).split(',').map(Number);
    await page.evaluate(([cx, cy, r]) => { window.__motionlab.state.circle = { cx, cy, r }; }, [cx, cy, r]);
  } else if (tap !== 'auto') {
    const [x, y] = tap.split(',').map(Number);
    const cv = page.locator('#work-canvas');
    await cv.scrollIntoViewIfNeeded();
    const box = await cv.boundingBox();
    const k = box.width / prep.W;
    await cv.click({ position: { x: x * k, y: y * k } });
    await page.waitForTimeout(800);
  }
  const circle = await page.evaluate(() => { const c = window.__motionlab.state.circle; return { cx: +c.cx.toFixed(1), cy: +c.cy.toFixed(1), r: +c.r.toFixed(1), snapped: c.snapped ?? null, tapped: !!c.tapped, auto: !!c.auto }; });
  await page.click('#btn-start');
  const done = await Promise.race([
    page.waitForSelector('#view-result:not([hidden])', { timeout: 1500000 }).then(() => 'ok'),
    page.waitForFunction(() => document.querySelector('#work-title').textContent.includes('沒有完成'), null, { timeout: 1500000 }).then(() => 'failed'),
  ]);
  const out = { file: file.split('/').pop(), ex, prep: { W: prep.W, H: prep.H, fps: prep.fps, sampleT: prep.samples[+si], poseSamples: prep.poseSamples, auto: prep.auto }, circle, sec: Math.round((Date.now() - t0) / 1000), done };
  if (done !== 'ok') out.status = await page.textContent('#work-status');
  else {
    await page.waitForTimeout(800);
    Object.assign(out, await page.evaluate(() => {
      const r = window.__motionlab.state.res, raw = window.__motionlab.state.raw;
      const f = (v, d = 3) => (Number.isFinite(v) ? +v.toFixed(d) : null);
      return {
        start: f(raw.frames[0]?.t, 2), fps: f(r.quality.fps, 2), track: f(r.quality.track?.trackedPct), modes: r.quality.track?.modes, view: r.view ? { side: r.view.side, facing: r.view.facing, yaw: f(r.view.yawDeg, 0), level: r.view.level } : null, posePct: f(r.quality.posePct, 2), r: f(raw.bar?.r, 1),
        reps: r.reps.map((x, i) => ({ t0: f(x.tStart, 2), t1: f(x.tEnd, 2), tLift: f(x.tLift, 2), mv: f(x.mv), mvRefined: f(x.mvRefined), pv: f(x.pv), rom: f(x.rom * 100, 1), hitch: f(x.hitchSec, 2), hip: f(r.poseReps?.[i]?.hipStart, 0), knee: f(r.poseReps?.[i]?.kneeStart, 0), lockHip: f(r.poseReps?.[i]?.lockHip, 0), lockKnee: f(r.poseReps?.[i]?.lockKnee, 0), hipLead: f(r.poseReps?.[i]?.hipLead, 2), drift: f(r.poseReps?.[i]?.barDriftCm, 1) })),
        lifts: (r.lifts || []).map(L => ({ ev: Object.fromEntries(Object.entries(L.events).map(([k, v]) => [k, f(v)])), PV: f(L.metrics.PV), hMax: f(L.metrics.hMax), drop: f(L.metrics.dropCm, 1), conf: L.conf, notes: L.notes, phases: L.phases.map(p => p.id), track: f(L.trackPct) })),
        problems: r.problems.map(p => p.id), main: r.diag.main.map(d => d.id + ':' + d.reps.join('/')), notes: r.diag.notes.map(d => d.id + ':' + (d.reps || []).join('/')), warnings: r.diag.warnings.map(w => w.id),
      };
    }));
  }
  out.errors = errs;
  console.log(JSON.stringify(out));
  await browser.close();
})();
