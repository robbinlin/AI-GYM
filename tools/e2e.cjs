// 端對端測試：上傳影片 → 對位 → 分析 → 結果。
// 用法：node tools/e2e.cjs <影片路徑> <輸出前綴> [mode=auto|pose|manual:cx,cy,r,sample|tap:x,y,sample] [寬] [高] [設定JSON]
// tap：用真的滑鼠在畫面上的 (x,y)（分析解析度座標）點一下，讓程式自己找圓。
const { chromium } = require('playwright');
(async () => {
  const [file, out, mode = 'auto', w = '400', hgt = '860', settingsJson = '{}'] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  await page.goto(process.env.URL || 'http://localhost:8765/index.html'); // URL=…?frames=play 可以強制取格方式
  const settings = JSON.parse(settingsJson);
  for (const [k, v] of Object.entries(settings)) {
    const sel = `#settings [name="${k}"]`;
    if (await page.$eval(sel, e => e.tagName) === 'SELECT') await page.selectOption(sel, String(v)); else await page.fill(sel, String(v));
  }
  const t0 = Date.now();
  await page.setInputFiles('#file-input', file);
  try { await page.waitForSelector('#align-panel:not([hidden])', { timeout: 120000 }); }
  catch (e) { console.log('ALIGN NOT REACHED', await page.textContent('#home-error').catch(() => ''), errs); await page.screenshot({ path: out + '_fail.png' }); await browser.close(); process.exit(1); }
  const prepSec = (Date.now() - t0) / 1000;
  const info = await page.evaluate(() => { const s = window.__motionlab.state; return { auto: !!s.prep.auto, autoSample: s.prep.auto?.sampleIndex, circle: s.circle, sample: s.sampleIndex, W: s.prep.W, H: s.prep.H, fps: s.prep.fps, poseSamples: s.prep.poseSamples, help: document.querySelector('#align-help').textContent, delegate: s.prep.engineInfo.delegate }; });
  console.log('prepare', prepSec.toFixed(1) + 's', JSON.stringify(info));
  if (mode.startsWith('manual:')) {
    const [cx, cy, r, si] = mode.slice(7).split(',').map(Number);
    await page.evaluate(([cx, cy, r, si]) => { const s = window.__motionlab.state; const el = document.querySelector('#align-sample'); el.value = si; el.dispatchEvent(new Event('input')); s.circle = { cx, cy, r }; }, [cx, cy, r, si]);
    // 用真的滑鼠拖一下把手，順便測互動
    const box = await page.locator('#work-canvas').boundingBox();
    const k = box.width / info.W;
    await page.mouse.move(box.x + (cx + r) * k, box.y + cy * k); await page.mouse.down(); await page.mouse.move(box.x + (cx + r + 4) * k, box.y + cy * k); await page.mouse.move(box.x + (cx + r) * k, box.y + cy * k); await page.mouse.up();
  }
  if (mode.startsWith('tap:')) {
    const [tx, ty, si] = mode.slice(4).split(',').map(Number);
    await page.evaluate((si) => { const el = document.querySelector('#align-sample'); el.value = si; el.dispatchEvent(new Event('input')); }, si);
    const box = await page.locator('#work-canvas').boundingBox();
    const k = box.width / info.W;
    await page.mouse.click(box.x + tx * k, box.y + ty * k);
    await page.waitForTimeout(600);
    const c = await page.evaluate(() => { const c = window.__motionlab.state.circle; return { cx: +c.cx.toFixed(1), cy: +c.cy.toFixed(1), r: +c.r.toFixed(1), tapped: !!c.tapped, snapped: c.snapped, ellipse: c.ellipse ? { a: +c.ellipse.a.toFixed(1), b: +c.ellipse.b.toFixed(1) } : null, state: document.querySelector('#align-state').textContent.slice(0, 30) }; });
    console.log('tap', JSON.stringify(c));
  }
  await page.screenshot({ path: out + '_align.png', fullPage: true });
  const t1 = Date.now();
  await page.click(mode === 'pose' ? '#btn-poseonly' : '#btn-start');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out + '_running.png' });
  const done = await Promise.race([
    page.waitForSelector('#view-result:not([hidden])', { timeout: 600000 }).then(() => 'ok'),
    page.waitForFunction(() => document.querySelector('#work-title').textContent.includes('沒有完成'), null, { timeout: 600000 }).then(() => 'failed'),
  ]);
  const runSec = (Date.now() - t1) / 1000;
  if (done !== 'ok') { console.log('RUN FAILED:', await page.textContent('#work-status'), errs); await page.screenshot({ path: out + '_fail.png', fullPage: true }); await browser.close(); process.exit(1); }
  await page.waitForTimeout(2500);
  const res = await page.evaluate(() => {
    const { res, raw } = window.__motionlab.state;
    return { frames: raw.frames.length, frameMode: raw.frameStats?.mode, played: raw.frameStats?.played, dropped: raw.frameStats?.dropped, msPerFrame: raw.timing.msPerFrame, r: raw.bar?.r, scaleR: raw.bar?.scaleR, ellipse: raw.bar?.ellipse ? { q: +raw.bar.ellipse.q.toFixed(3), yaw: +raw.bar.ellipse.yawDeg.toFixed(0) } : null, camera: res.quality.camera, frameStats: res.quality.frameStats, hasBar: res.hasBar, hasPose: res.hasPose, scale: res.scaleSource, track: res.quality.track, view: res.view, fps: res.quality.fps,
      reps: res.reps.map((r, i) => ({ i: r.index, t: [+r.tStart.toFixed(2), +r.tEnd.toFixed(2)], mv: +r.mv.toFixed(3), pv: +r.pv.toFixed(3), rom: +(r.rom * 100).toFixed(1), xr: +(r.xRange * 100).toFixed(1), thigh: res.poseReps?.[i] ? +res.poseReps[i].thighAtBottom.toFixed(0) : null, trunk: res.poseReps?.[i] ? +res.poseReps[i].trunkAtBottom.toFixed(0) : null })),
      main: res.diag.main.map(d => d.title), notes: res.diag.notes.map(d => d.title), good: res.diag.good.map(d => d.title), warnings: res.diag.warnings.map(d => d.title), problems: res.problems.map(p => p.id), viewer: !!window.__motionlab.state.viewer };
  });
  console.log('run', runSec.toFixed(1) + 's', JSON.stringify(res));
  if (process.env.DUMP) { const dump = await page.evaluate(() => { const { raw, res } = window.__motionlab.state; return { bar: raw.bar, W: raw.width, H: raw.height, kin: res.kin ? { t: Array.from(res.kin.t), x: Array.from(res.kin.x), y: Array.from(res.kin.y), vy: Array.from(res.kin.vy) } : null, reps: res.reps, anchors: raw.frames.map(f => f.lm ? [f.t, f.lm[11][0], f.lm[11][1], f.lm[12][0], f.lm[12][1]] : null) }; }); require('fs').writeFileSync(out + '_dump.json', JSON.stringify(dump)); }
  await page.screenshot({ path: out + '_result.png', fullPage: true });
  // 播放一小段，確認疊圖同步不出錯
  await page.click('#player [data-play]'); await page.waitForTimeout(1500); await page.click('#player [data-play]');
  await page.locator('#card-player').screenshot({ path: out + '_player.png' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  console.log('overflowPx', overflow, 'errors', errs.length ? errs : 'none');
  await browser.close();
})();
