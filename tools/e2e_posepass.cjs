// 端對端：平台共用的 runPosePass（js/app/shared/pose-pass.js）。用 ffmpeg 做一支已知幀率的合成影片，檢查影格數、時間遞增、慢動作換算、取樣上限、解析度、壞檔的訊息。
// 用法：node tools/e2e_posepass.cjs [輸出資料夾]   （先啟動 node tools/serve.mjs 8765 .，或設定 URL）
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'posepass-'));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
fs.mkdirSync(OUT, { recursive: true });
const clip = path.join(OUT, 'clip30.mp4'), bad = path.join(OUT, 'not-video.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', clip]);
fs.writeFileSync(bad, 'this is not a video file at all, just text');
let fail = 0, pass = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 400, height: 860 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(URL0 + '?sport=lift');
  await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'pp-in'; i.hidden = true; document.body.append(i); });
  const run = async (file, opts) => {
    await page.setInputFiles('#pp-in', file);
    return page.evaluate(async (opts) => {
      const m = await import('./js/app/shared/pose-pass.js');
      try {
        const r = await m.runPosePass(document.querySelector('#pp-in').files[0], opts);
        URL.revokeObjectURL(r.url);
        const ts = r.frames.map(f => f.t);
        return { ok: true, n: r.frames.length, width: r.width, height: r.height, fps: r.fps, fpsNative: r.fpsNative, fpsMeasured: r.fpsMeasured, step: r.step, slow: r.slow, inc: ts.every((t, i) => i === 0 || t > ts[i - 1]), ratio: r.frames.every(f => Math.abs(f.t * r.slow - f.tv) < 1e-9), t0: ts[0], tN: ts[ts.length - 1], first: !!r.firstFrame && r.firstFrame.width === r.width, pose: r.poseUnavailable, lmShape: r.frames.every(f => f.lm === null || (f.lm.length === 33 && f.lm[0].length === 4)), stats: r.frameStats.mode, cam: Array.isArray(r.cam) || r.cam === null };
      } catch (e) { return { ok: false, msg: e.message, name: e.name }; }
    }, opts);
  };
  const a = await run(clip, { model: 'lite' });
  console.log('native', JSON.stringify(a));
  check('原生幀率：量到約 30 fps', a.ok && a.fpsMeasured && Math.abs(a.fpsNative - 30) < 0.5, String(a.fpsNative));
  check('不設上限：每一格都用（≈ 4 秒 × 30 格）', a.ok && a.step === 1 && a.n >= 115 && a.n <= 121, String(a.n));
  check('時間遞增、t = 影片時間', a.ok && a.inc && a.ratio && a.t0 < 0.05 && a.tN > 3.8);
  check('預設分析解析度長邊 720', a.ok && a.width === 720 && a.height === 406, `${a.width}×${a.height}`);
  check('第一格畫面、影格格式、鏡頭監測欄位', a.ok && a.first && a.lmShape && a.cam);
  const b = await run(clip, { model: 'lite', slow: 2, maxSide: 1280 });
  console.log('slow2', JSON.stringify(b));
  check('慢動作 2 倍：t 是影片時間的一半、取樣率換算成每真實秒 60 格', b.ok && b.ratio && Math.abs(b.tN - a.tN / 2) < 0.05 && Math.abs(b.fps - 60) < 1, `${b.tN} ${b.fps}`);
  check('maxSide 調大：1280×720', b.ok && b.width === 1280 && b.height === 720);
  const c = await run(clip, { model: 'lite', fpsCap: 15 });
  console.log('cap15', JSON.stringify(c));
  check('取樣上限 15：每 2 格取 1 格', c.ok && c.step === 2 && Math.abs(c.fps - 15) < 0.5 && c.n >= 57 && c.n <= 61, `${c.step} ${c.n}`);
  const d = await run(clip, { model: 'lite', start: 1, end: 2 });
  check('只分析 1–2 秒', d.ok && d.t0 >= 0.99 && d.tN <= 2.01 && d.n >= 28 && d.n <= 31, `${d.t0}–${d.tN} n=${d.n}`);
  const e = await run(bad, { model: 'lite' });
  console.log('bad', JSON.stringify(e));
  check('不是影片：丟出白話的錯誤訊息', !e.ok && /[\u4e00-\u9fff]/.test(e.msg || ''), e.msg);
  check('沒有頁面錯誤', errs.length === 0, errs.join(' | '));
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
