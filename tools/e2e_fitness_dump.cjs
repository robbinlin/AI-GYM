// 體能檢測：公開影片驗證用的姿勢資料傾印（docs/fitness/TEST_REPORT.md）。
// 在頁面裡用 App 自己的 runPosePass（和使用者分析時同一條路）跑整支影片，把影格存成 JSON。
// 輸出只放在暫存資料夾；公開影片的任何衍生物都不能放進版本庫（docs/PLATFORM.md 第 11 節）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_fitness_dump.cjs <伺服器上的影片路徑前綴，例如 /vids> <輸出資料夾> 檔名…
//   伺服器要自己先開：node tools/serve.mjs <port> . <影片資料夾>=/vids
//   MODEL=lite|full|heavy（預設 full）、SLOW=慢動作倍率、START、END（秒）、PICK=x,y（分析解析度座標：和確認畫面點選要分析的人一樣）、SUFFIX（輸出檔名加尾碼）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
(async () => {
  const [prefix, outdir, ...files] = process.argv.slice(2);
  if (!process.env.URL) { console.error('請設定 URL（例如 http://localhost:8812/index.html）'); process.exit(2); }
  fs.mkdirSync(outdir, { recursive: true });
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 300)));
  await page.goto(process.env.URL.replace(/[?#].*$/, '') + '?sport=fitness');
  await page.waitForFunction(() => window.__motionlab?.state?.sport === 'fitness');
  for (const f of files) {
    const out = path.join(outdir, f.replace(/\.[^.]+$/, '') + (process.env.SUFFIX || '') + '.pose.json');
    if (fs.existsSync(out) && !process.env.FORCE) { console.log(f, 'skip (exists)'); continue; }
    const t0 = Date.now();
    try {
      const r = await page.evaluate(async ([u, o]) => {
        const blob = await (await fetch(u)).blob();
        const file = new File([blob], u.split('/').pop(), { type: blob.type || 'video/mp4' });
        const { runPosePass } = await import(new URL('js/app/shared/pose-pass.js', location.href).href);
        const res = await runPosePass(file, o);
        URL.revokeObjectURL(res.url);
        const r2 = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
        return {
          width: res.width, height: res.height, fps: res.fps, fpsNative: res.fpsNative, fpsMeasured: res.fpsMeasured, duration: res.duration, slow: res.slow,
          poseUnavailable: res.poseUnavailable, picked: res.picked, timing: res.timing, frameStats: res.frameStats, cam: res.cam,
          frames: res.frames.map(fr => ({ t: r2(fr.t, 4), lm: fr.lm ? fr.lm.map(p => [r2(p[0], 2), r2(p[1], 2), r2(p[2], 4), r2(p[3], 3)]) : null })),
        };
      }, [prefix + '/' + encodeURIComponent(f), { model: process.env.MODEL || 'full', slow: Number(process.env.SLOW || 1), start: Number(process.env.START || 0), end: process.env.END ? Number(process.env.END) : null, pick: process.env.PICK ? { x: Number(process.env.PICK.split(',')[0]), y: Number(process.env.PICK.split(',')[1]) } : null }]);
      fs.writeFileSync(out, JSON.stringify(r));
      console.log(f, `${r.width}x${r.height} fps=${r.fps.toFixed(2)} frames=${r.frames.length} pose=${r.frames.filter(x => x.lm).length} ${r.timing.msPerFrame.toFixed(0)}ms/f wall=${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) { console.log(f, 'FAILED', String(e).slice(0, 300)); }
  }
  await browser.close();
})();
