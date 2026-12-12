// 影片格式耐受測試：各種手機常見格式的合成影片（有真值）逐一在瀏覽器裡跑完整流程。
// 用法：node tools/e2e_formats.cjs <清單.json> [網址]
// 清單：[{ "name": "...", "file": "...", "truth": "….json"（可省略）, "settings": { "slow": 4 }, "expect": "reps" | "error" | "noreps" }]
// 對位用真的滑鼠在槓片中心點一下（不注入座標）。輸出每個案例的下數、平均／峰值速度最大誤差、略過格數、花費時間。
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [listFile, base = 'http://localhost:8765/index.html'] = process.argv.slice(2);
  const cases = JSON.parse(fs.readFileSync(listFile, 'utf8'));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const rows = [];
  for (const c of cases) {
    const page = await browser.newPage({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 1 });
    const errs = [];
    page.on('pageerror', e => errs.push('pageerror: ' + e.message.slice(0, 200)));
    const row = { name: c.name, expect: c.expect };
    try {
      // THROTTLE=4：把頁面主執行緒放慢 4 倍，粗略模擬慢的手機（影片解碼不受影響，所以對「來不及暫停」是比較嚴苛的情況）
      if (process.env.THROTTLE) { const cdp = await page.context().newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.THROTTLE) }); }
      await page.goto(base);
      await page.waitForFunction(() => window.__motionlab && window.__motionlab.state.poseReady !== undefined);
      for (const [k, v] of Object.entries(c.settings || {})) {
        const sel = `#settings [name="${k}"]`;
        if (await page.$eval(sel, e => e.tagName) === 'SELECT') await page.selectOption(sel, String(v)); else await page.fill(sel, String(v));
      }
      const t0 = Date.now();
      await page.setInputFiles('#file-input', c.file);
      const first = await Promise.race([
        page.waitForSelector('#align-panel:not([hidden])', { timeout: 240000 }).then(() => 'align'),
        page.waitForSelector('#home-error:not([hidden])', { timeout: 240000 }).then(() => 'error'),
      ]);
      row.prepSec = +((Date.now() - t0) / 1000).toFixed(1);
      if (first === 'error') {
        row.outcome = 'error';
        row.message = (await page.textContent('#home-error')).trim();
      } else {
        const truth = c.truth ? JSON.parse(fs.readFileSync(c.truth, 'utf8')) : null;
        const info = await page.evaluate(() => { const s = window.__motionlab.state; return { W: s.prep.W, H: s.prep.H, fps: s.prep.fps, measured: s.prep.fpsMeasured, dur: s.prep.duration }; });
        Object.assign(row, { size: `${info.W}×${info.H}`, fps: +info.fps.toFixed(2), fpsMeasured: info.measured, dur: +info.dur.toFixed(1) });
        // 真值的槓片位置是原始像素；分析解析度會依影片大小改變（最長邊最多 960），要換算
        const tp = truth ? { x: truth.plate.cx * info.W / truth.w, y: truth.plate.cy * info.W / truth.w, r: truth.plate.r * info.W / truth.w } : null;
        if (truth) {
          await page.evaluate(() => { const el = document.querySelector('#align-sample'); el.value = 0; el.dispatchEvent(new Event('input')); });
          const box = await page.locator('#work-canvas').boundingBox();
          const k = box.width / info.W;
          await page.mouse.click(box.x + tp.x * k, box.y + tp.y * k);
          await page.waitForTimeout(700);
          const circ = await page.evaluate(() => { const c = window.__motionlab.state.circle; return { cx: c.cx, cy: c.cy, r: c.r, tapped: !!c.tapped, ell: !!c.ellipse }; });
          row.tap = circ.tapped ? `ok（半徑誤差 ${((circ.r / tp.r - 1) * 100).toFixed(1)}%）` : '沒找到';
          row.tapRerr = circ.tapped ? +(circ.r / tp.r - 1).toFixed(4) : null;
          if (!circ.tapped) await page.evaluate((t) => { window.__motionlab.state.circle = { cx: t.x, cy: t.y, r: t.r }; }, tp);
        }
        const t1 = Date.now();
        await page.click('#btn-start');
        const done = await Promise.race([
          page.waitForSelector('#view-result:not([hidden])', { timeout: 1500000 }).then(() => 'ok'),
          page.waitForFunction(() => document.querySelector('#work-title').textContent.includes('沒有完成'), null, { timeout: 1500000 }).then(() => 'failed'),
        ]);
        row.runSec = +((Date.now() - t1) / 1000).toFixed(1);
        if (done !== 'ok') { row.outcome = 'failed'; row.message = (await page.textContent('#work-status')).trim(); }
        else {
          await page.waitForTimeout(1200);
          const res = await page.evaluate(() => { const { res, raw } = window.__motionlab.state; return { reps: res.reps.map(r => ({ mv: r.mv, pv: r.pv, rom: r.rom })), problems: res.problems.map(p => p.id), frameStats: res.quality.frameStats, track: res.quality.track?.trackedPct, fps: res.quality.fps, ms: raw.timing.msPerFrame, frames: raw.frames.length, camMoving: res.quality.camera?.moving }; });
          row.outcome = res.reps.length ? 'reps' : 'noreps';
          Object.assign(row, { reps: res.reps.length, problems: res.problems, frames: res.frames, dropped: res.frameStats?.dropped, frameMode: res.frameStats?.mode, played: res.frameStats?.played, slowed: res.frameStats?.slowed, seekMs: res.frameStats?.seeks ? Math.round(res.frameStats.seekMs / res.frameStats.seeks) : undefined, tracked: res.track, analysisFps: +res.fps.toFixed(2), msPerFrame: Math.round(res.ms) });
          if (truth) {
            row.truthReps = truth.reps.length;
            if (res.reps.length === truth.reps.length) {
              const mvErr = res.reps.map((r, i) => r.mv / truth.reps[i].mv - 1), pvErr = res.reps.map((r, i) => r.pv / truth.reps[i].pv - 1);
              row.mvMaxErrPct = +(Math.max(...mvErr.map(Math.abs)) * 100).toFixed(1);
              row.mvMeanErrPct = +(mvErr.reduce((a, b) => a + b, 0) / mvErr.length * 100).toFixed(1);
              row.pvMaxErrPct = +(Math.max(...pvErr.map(Math.abs)) * 100).toFixed(1);
            }
          }
          row.overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        }
      }
    } catch (e) { row.outcome = 'exception'; row.message = String(e).slice(0, 300); }
    row.pageErrors = errs.length ? errs : undefined;
    row.pass = row.outcome === c.expect && !errs.length && (c.expect !== 'reps' || !row.truthReps || row.reps === row.truthReps);
    rows.push(row);
    console.log(JSON.stringify(row));
    await page.close();
  }
  await browser.close();
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(rows, null, 1));
  console.log(`${rows.filter(r => r.pass).length}/${rows.length} 符合預期`);
})();
