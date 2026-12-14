// 排球觀測層（observeVideo）的端對端執行：在 Chromium 裡跑一支影片，把 raw 存成 JSON，印出時間分配。
// 用法：node tools/vb_observe_eval.cjs <影片路徑> <輸出.json> [--roi x,y,w,h] [--model lite2|lite0] [--delegate GPU|CPU]
//        [--t0 秒] [--t1 秒] [--person-fps 10] [--ball-radius 像素] [--no-net] [--net-url 網址] [--abort-after 秒]
// 會自己起一個靜態伺服器（tools/serve.mjs），影片用另外的掛載點提供，不會複製進專案。
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const argv = process.argv.slice(2);
const [clip, outPath] = argv;
if (!clip || !outPath) { console.error('用法：node tools/vb_observe_eval.cjs <影片> <輸出.json> [選項]'); process.exit(2); }
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const root = path.resolve(__dirname, '..');
const port = 8800 + Math.floor(Math.random() * 150);

(async () => {
  const srv = spawn(process.execPath, [path.join(root, 'tools/serve.mjs'), String(port), root, `${path.dirname(path.resolve(clip))}=/__clip`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res) => srv.stdout.once('data', res));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text().slice(0, 300)); });
  await page.goto(`http://localhost:${port}/js/app/volleyball-observe.js`);
  const params = {
    src: '/__clip/' + encodeURIComponent(path.basename(clip)),
    roi: opt('--roi') ? opt('--roi').split(',').map(Number) : null,
    model: opt('--model', 'lite2'), delegate: opt('--delegate', 'GPU'),
    t0: opt('--t0') != null ? +opt('--t0') : undefined, t1: opt('--t1') != null ? +opt('--t1') : undefined,
    personFps: +opt('--person-fps', '10'), ballRadiusPx: opt('--ball-radius') != null ? +opt('--ball-radius') : undefined,
    ballNet: !argv.includes('--no-net'), ballNetUrl: opt('--net-url'), abortAfter: opt('--abort-after') != null ? +opt('--abort-after') : null,
  };
  const t0 = Date.now();
  const res = await page.evaluate(async (p) => {
    const unhandled = [];
    window.addEventListener('unhandledrejection', e => unhandled.push(String(e.reason?.message || e.reason)));
    const { loadVideo } = await import('/js/app/frames.js');
    const { observeVideo } = await import('/js/app/volleyball-observe.js');
    const video = await loadVideo(p.src);
    const ctl = new AbortController();
    const stages = []; let lastLog = 0, abortAt = null;
    if (p.abortAfter != null) setTimeout(() => { abortAt = performance.now(); ctl.abort(); }, p.abortAfter * 1000);
    try {
      const raw = await observeVideo(video, {
        roi: p.roi, model: p.model, delegate: p.delegate, t0: p.t0, t1: p.t1, personFps: p.personFps, ballRadiusPx: p.ballRadiusPx,
        ballNet: p.ballNet, ballNetUrl: p.ballNetUrl, signal: ctl.signal,
        onProgress: (e) => { const n = performance.now(); if (e.stage !== 'frames' || n - lastLog > 10000) { lastLog = n; stages.push({ ...e, at: Math.round(n) }); } },
      });
      await new Promise(r => setTimeout(r, 300));
      return { raw, stages, unhandled };
    } catch (e) {
      const stopMs = abortAt != null ? performance.now() - abortAt : null;
      await new Promise(r => setTimeout(r, 1500)); // 等一下，看有沒有晚到的未處理錯誤
      return { error: { name: e.name, message: e.message, code: e.code }, stopMs, stages, unhandled };
    }
  }, params);
  const sec = (Date.now() - t0) / 1000;
  for (const s of res.stages) console.log('progress', JSON.stringify({ stage: s.stage, fraction: s.fraction && +s.fraction.toFixed(3), etaSec: s.etaSec && Math.round(s.etaSec), message: s.message }));
  if (res.error) {
    console.log('ERROR', JSON.stringify(res.error), 'stopMs', res.stopMs && Math.round(res.stopMs), 'unhandled', JSON.stringify(res.unhandled), 'pageErrors', JSON.stringify(errs.filter(e => e.startsWith('pageerror'))));
    fs.writeFileSync(outPath, JSON.stringify({ error: res.error, stopMs: res.stopMs, unhandled: res.unhandled, errs }));
  } else {
    fs.writeFileSync(outPath, JSON.stringify(res.raw));
    const m = res.raw.meta;
    const nb = res.raw.frames.map(f => f.balls.length).sort((a, b) => a - b);
    console.log('wall', sec.toFixed(1) + 's', 'frames', res.raw.frames.length, 'fps', res.raw.fps, 'medianBalls', nb[nb.length >> 1]);
    console.log('detector', JSON.stringify({ model: m.detector.model, delegate: m.detector.delegate, tiling: m.detector.tiling, inputSize: m.detector.inputSize, loadMs: m.detector.loadMs }));
    console.log('counts', JSON.stringify(m.counts), 'ballNet', JSON.stringify(m.ballNet));
    console.log('static', JSON.stringify(m.staticCamera), 'warnings', JSON.stringify(m.warnings));
    console.log('timing', JSON.stringify(m.timing));
    console.log('frameStats', JSON.stringify(m.frameStats));
    console.log('unhandled', JSON.stringify(res.unhandled), 'pageErrors', JSON.stringify(errs.filter(e => !/XNNPACK|GL version|gl_context|OpenGL error checking|WebGL/.test(e)).slice(0, 8)));
  }
  await browser.close();
  srv.kill();
})().catch(e => { console.error(e); process.exit(1); });
