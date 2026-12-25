// 可行性研究（docs/feasibility/PLAN.md 2.2）：用無頭 Chromium 跑 App 自己的姿勢引擎，逐格（原生幀率，不降到 30）存關節點。
// 輸出只放版本庫以外的暫存資料夾；公開影片的關節點不可以進版本庫（PLATFORM.md 第 11 節）。
// 用法：PORT=<自己的埠> node tools/feas_dump.cjs <影片目錄> <輸出目錄> 檔名1 檔名2 ...
//   MODEL=lite|full|heavy（預設 full）、MODE=VIDEO|IMAGE（預設 VIDEO：App 整支影片跑的模式；IMAGE：App 指定人物時用的模式，不做時間平滑）、MAXSIDE（分析解析度的長邊，預設 960）、FPS（不給＝用 ffprobe 讀到的原生幀率）、DELEGATE（預設 GPU）
//   以人為中心的裁切：先用 ffmpeg 裁好再丟進來（固定機位時一個固定的框就夠；報告裡寫明框的大小）。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

function nativeFps(file) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', file]).toString().trim();
    const [a, b] = out.split('/').map(Number);
    return b ? a / b : a;
  } catch { return null; }
}

(async () => {
  const port = Number(process.env.PORT);
  if (!port) { console.error('請用 PORT=<埠> 指定自己的伺服器埠（不要用預設埠，別人可能在用）'); process.exit(2); }
  const [vdir, outdir, ...files] = process.argv.slice(2);
  fs.mkdirSync(outdir, { recursive: true });
  const srv = spawn('node', [path.join(__dirname, 'serve.mjs'), String(port), path.join(__dirname, '..'), `${vdir}=/vids`], { stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 700));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  try {
    const page = await browser.newPage();
    page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 300)));
    await page.goto(`http://localhost:${port}/tests/pose_dump.html`);
    await page.waitForFunction('window.ready === true');
    for (const f of files) {
      const t0 = Date.now();
      const fps = process.env.FPS ? +process.env.FPS : nativeFps(path.join(vdir, f));
      try {
        const r = await page.evaluate(([u, o]) => window.dumpPose(u, o), ['/vids/' + encodeURIComponent(f), {
          model: process.env.MODEL || 'full', delegate: process.env.DELEGATE || 'GPU', fpsOverride: fps, maxSide: +(process.env.MAXSIDE || 960), mode: process.env.MODE || 'VIDEO',
        }]);
        const ok = r.frames.filter(x => x.lm).length;
        r.fpsNative = fps; r.mode = process.env.MODE || 'VIDEO';
        fs.writeFileSync(path.join(outdir, f.replace(/\.[^.]+$/, '') + `.${r.model}.pose.json`), JSON.stringify(r));
        console.log(f, `model=${r.model} fps=${fps?.toFixed(2)} ${r.width}x${r.height} frames=${r.frames.length} pose=${ok} ${r.msPerFrame.toFixed(0)}ms/frame wall=${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } catch (e) { console.log(f, 'FAILED', String(e).slice(0, 300)); }
    }
  } finally {
    await browser.close();
    srv.kill();
  }
})();
