// 端對端測試：開相機錄垂直跳。用 Chromium 的假相機播一段影片當鏡頭畫面，錄下來、逐格分析、看結果。
// 用法：node tools/e2e_jumprec.cjs <假相機影片 .y4m 或 .mjpeg> <輸出前綴> [錄幾秒=12] [寬=400] [高=860] [錄影格式]
// 假相機影片：ffmpeg -i jump.mp4 -vf scale=-2:640 -pix_fmt yuv420p cam.y4m      （幀率照 y4m 檔頭；.mjpeg 一律當 30 fps）
//             想讓假相機每秒送 60 格：加 -r 60（補格）或用 -vf setpts=0.5*PTS -r 60（同樣的畫面播快一倍）
// 影片會循環播放；相機一開就從頭開始播。
// 先啟動：node tools/serve.mjs 8765 .
const { chromium } = require('playwright');
(async () => {
  const [cam, out, secs = '12', w = '400', hgt = '860', mime = ''] = process.argv.slice(2);
  const args = ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${cam}`];
  const browser = await chromium.launch({ args });
  const page = await browser.newPage({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
  const errs = [];
  let pass = 0, fail = 0;
  const check = (ok, name, detail = '') => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  const base = process.env.URL || 'http://localhost:8765/index.html?sport=lift';
  await page.goto(base + (mime ? `&recmime=${encodeURIComponent(mime)}` : ''));

  const types = await page.evaluate(() => ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=h264', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].filter(t => MediaRecorder.isTypeSupported(t)));
  console.log('recorder types', JSON.stringify(types));

  check(await page.$eval('#btn-jump-rec', e => e.hidden), '選深蹲時沒有錄影按鈕');
  await page.selectOption('#settings select[name="exercise"]', 'cmj');
  await page.selectOption('#settings select[name="slow"]', '4');   // 故意選錯倍率：錄影應該不理它
  check(await page.$eval('#btn-jump-rec', e => !e.hidden), '選垂直跳後出現「開相機錄垂直跳」');
  await page.click('#btn-jump-rec');
  await page.waitForSelector('#view-jumprec:not([hidden])');
  await page.click('[data-jr-open]');
  await page.waitForFunction(() => window.__motionlab.jumpRec?.debug.open, null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  const d0 = await page.evaluate(() => window.__motionlab.jumpRec.debug);
  console.log('camera', JSON.stringify(d0), '|', await page.$eval('[data-jr-info]', e => e.textContent));
  check(d0.cam.width > 0 && d0.cam.fps > 0, '相機開啟並回報解析度與幀率', `${d0.cam.width}×${d0.cam.height} @ ${d0.cam.fps}`);
  check(d0.measured > 0 && Math.abs(d0.measured - d0.cam.fps) / d0.cam.fps < 0.25, '實際送來的格數和相機回報的幀率相近', `量到 ${d0.measured.toFixed(1)}`);
  check(await page.$eval('[data-jr-rec]', e => !e.hidden), '有「開始錄影」');
  await page.screenshot({ path: out + '_preview.png' });
  await page.click('[data-jr-rec]');
  await page.waitForTimeout(600);
  const d1 = await page.evaluate(() => window.__motionlab.jumpRec.debug);
  check(d1.recording, '錄影中', d1.mime || '(瀏覽器預設格式)');
  await page.screenshot({ path: out + '_recording.png' });
  await page.waitForTimeout(+secs * 1000 - 600);
  const frames = await page.evaluate(() => window.__motionlab.jumpRec.debug.recFrames);
  const t0 = Date.now();
  await page.click('[data-jr-stop]');
  await page.waitForFunction(() => !document.querySelector('#view-jump').hidden || (!document.querySelector('#view-home').hidden && !document.querySelector('#home-error').hidden) || !document.querySelector('[data-jr-error]').hidden, null, { timeout: 1500000 });
  const reach = ((Date.now() - t0) / 1000).toFixed(1);
  const homeErr = await page.$eval('#home-error', e => (e.hidden ? '' : e.textContent));
  const recErr = await page.$eval('[data-jr-error]', e => (e.hidden ? '' : e.textContent));
  if (homeErr || recErr) { console.log('ERROR', homeErr || recErr); fail++; }
  else {
    const info = await page.evaluate(() => {
      const { raw, jumpView, lastRecording } = window.__motionlab.state;
      const res = jumpView.res;
      return {
        rec: lastRecording, slow: raw.slow, fps: raw.fps, frames: raw.frames.length, stats: raw.frameStats, dur: raw.frames.at(-1).t - raw.frames[0].t,
        posePct: res.ok ? res.quality.posePct : null, problems: res.ok ? res.problems.map(p => p.id) : [res.error],
        jumps: res.ok ? res.jumps.map(j => ({ i: j.index, t: +j.tTakeoff.toFixed(3), flight: +j.flightS.toFixed(4), h: +(j.heightM * 100).toFixed(1), conf: j.confidence })) : [],
        video: !document.querySelector('#jp-btn-video').hidden, source: [...document.querySelectorAll('#jp-info-kv dt')].some(e => e.textContent === '來源'),
      };
    });
    console.log(`reach ${reach}s`, JSON.stringify(info));
    check(info.slow === 1, '不理會「影片速度」設定，用正常速度換算', `slow=${info.slow}`);
    check(Math.abs(info.dur - info.rec.seconds) < 1.0, '分析到的長度和錄影長度相符', `${info.dur.toFixed(2)} s／錄 ${info.rec.seconds.toFixed(2)} s`);
    check(info.frames >= frames * 0.85, '錄到的影格大部分都分析到', `預覽數到 ${frames} 格，分析 ${info.frames} 格，檔案幀率 ${info.fps.toFixed(1)}`);
    check(info.posePct > 0.8, '大部分影格抓到人', `${(info.posePct * 100).toFixed(0)}%`);
    check(info.jumps.length > 0, '找到跳躍', `${info.jumps.length} 跳`);
    check(info.source, '分析資訊列出來源是這裡錄的影片');
    check(info.video, '有「存下這段影片」');
    await page.screenshot({ path: out + '_result.png', fullPage: true });
    // 回放用的是同一個錄影檔：逐格要跳得動
    await page.click('[data-jp-see]');
    await page.waitForTimeout(800);
    const seek = await page.evaluate(() => { const v = document.querySelector('#jp-player video'); return v ? { t: v.currentTime, dur: v.duration, w: v.videoWidth } : null; });
    check(seek && seek.w > 0 && seek.t > 0, '回放能跳到指定的影格', JSON.stringify(seek));
    await page.screenshot({ path: out + '_player.png' });
    const ovf = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(ovf <= 1, '版面沒有橫向溢出', `${ovf} px`);
    await page.click('#btn-home');
    check(await page.evaluate(() => !window.__motionlab.jumpRec.debug.open), '回首頁後相機已關閉');
  }
  check(errs.length === 0, '沒有錯誤訊息', errs.slice(0, 3).join(' | '));
  console.log(`${pass} PASS, ${fail} FAIL`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
