// 用無頭 Chromium 跑 App 自己的姿勢流程，把結果存成 JSON（當 Node 測試的固定資料）。
// 用法：node tools/pose_dump.cjs <影片目錄> <輸出目錄> file1 file2 ...
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
(async () => {
  const [vdir, outdir, ...files] = process.argv.slice(2);
  fs.mkdirSync(outdir, { recursive: true });
  const srv = spawn('node', [path.join(__dirname, 'serve.mjs'), '8765', path.join(__dirname, '..'), `${vdir}=/vids`], { stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 600));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error') console.log('[page error]', m.text().slice(0, 300)); });
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 300)));
  await page.goto('http://localhost:8765/tests/pose_dump.html');
  await page.waitForFunction('window.ready === true');
  for (const f of files) {
    const t0 = Date.now();
    try {
      const r = await page.evaluate(([u, o]) => window.dumpPose(u, o), ['/vids/' + encodeURIComponent(f), { model: process.env.MODEL || 'full', delegate: process.env.DELEGATE || 'GPU', fpsOverride: process.env.FPS ? +process.env.FPS : null, mode: process.env.MODE || 'VIDEO', tsScale: +(process.env.TS_SCALE || 1) }]);
      const ok = r.frames.filter(x => x.lm).length;
      fs.writeFileSync(path.join(outdir, f.replace(/\.[^.]+$/, '') + '.pose.json'), JSON.stringify(r));
      console.log(f, `fps=${r.fps} (est ${r.fpsEstimated}) ${r.width}x${r.height} frames=${r.frames.length} pose=${ok} ${r.delegate} ${r.msPerFrame.toFixed(0)}ms/frame wall=${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) { console.log(f, 'FAILED', String(e).slice(0, 300)); }
  }
  await browser.close();
  srv.kill();
})();
