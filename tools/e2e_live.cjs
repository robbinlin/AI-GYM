// 端對端測試：即時深蹲回饋。用 Chromium 的假相機播一段影片當鏡頭畫面。
// 用法：node tools/e2e_live.cjs <假相機影片 .mjpeg 或 .y4m> <輸出前綴> [秒數=30] [寬=400] [高=860]
//       node tools/e2e_live.cjs demo <輸出前綴>        ← 只檢查示範資料的評語顯示（不開相機）
// 假相機影片可以這樣做：ffmpeg -i squat.mp4 -vf scale=-2:640 -c:v mjpeg -q:v 4 -an cam.mjpeg（影片會循環播放）
// 先啟動：node tools/serve.mjs 8791 .
const { chromium } = require('playwright');
(async () => {
  const [cam, out, secs = '30', w = '400', hgt = '860'] = process.argv.slice(2);
  const demo = cam === 'demo';
  const args = ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
  if (!demo) args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${cam}`);
  const browser = await chromium.launch({ args });
  const page = await browser.newPage({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
  const errs = [];
  let pass = 0, fail = 0;
  const check = (ok, name, detail = '') => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  await page.goto(process.env.URL || 'http://localhost:8791/index.html?sport=lift');

  if (demo) {
    await page.click('#btn-demo');
    await page.waitForSelector('#view-result:not([hidden])');
    const tiles = await page.$$eval('#tiles .tile', ts => ts.map(t => t.textContent));
    const scoreTile = tiles.find(t => t.startsWith('動作分數'));
    check(!!scoreTile, '結果頁有「動作分數」', scoreTile || '');
    check(/做得好 3/.test(scoreTile || '') && /再調整 2/.test(scoreTile || ''), '分數磚列出各評語的下數');
    const head = await page.$$eval('#rep-table thead th', ths => ths.map(t => t.textContent.trim()));
    check(head[1] === '評語', '逐下表格第二欄是評語', head.join('|'));
    const grades = await page.$$eval('#rep-table tbody td.grade', tds => tds.map(t => t.textContent));
    check(grades.length === 5 && /做得好 100/.test(grades[0]) && /再調整/.test(grades[4]) && /胸口和臀部/.test(grades[4]), '每一下有評語、分數和提示', grades.join(' / '));
    const dots = await page.$$eval('#rep-chips .chip .dot', ds => ds.map(d => d.className));
    check(dots.length === 5 && dots[0].includes('g-perfect') && dots[4].includes('g-fix'), '晶片上有評語色點');
    check(await page.$eval('#player [data-toggle="score"]', e => e.checked), '回放有「評語」開關，預設開');
    // 跳到第 4 下站直後 0.5 秒，疊圖要有評語
    const tEnd = await page.evaluate(() => window.__motionlab.state.res.reps[3].tEnd);
    await page.evaluate((t) => window.__motionlab.state.player.seek(t + 0.5), tEnd);
    await page.waitForTimeout(300);
    await page.locator('#player [data-stage]').screenshot({ path: out + '_overlay.png' });
    const csv = await page.$eval('#csv-text', e => e.value);
    check(/form_score,form_grade,form_cue/.test(csv), 'CSV 有評語欄位');
    for (const [vw, vh] of [[400, 860], [1280, 900]]) {
      await page.setViewportSize({ width: vw, height: vh });
      await page.waitForTimeout(300);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(over <= 1, `版面沒有橫向溢出（${vw}px）`, `溢出 ${over}px`);
      await page.screenshot({ path: `${out}_result_${vw}.png`, fullPage: true });
    }
  } else {
    check(await page.isVisible('#btn-live'), '首頁有「即時深蹲回饋」按鈕');
    await page.click('#btn-live');
    await page.waitForSelector('#view-live:not([hidden])');
    await page.screenshot({ path: out + '_intro.png' });
    const t0 = Date.now();
    await page.click('[data-live-start]');
    try { await page.waitForSelector('#view-live.running', { timeout: 90000 }); }
    catch (e) { console.log('NOT RUNNING', await page.textContent('[data-live-error]').catch(() => ''), errs); await page.screenshot({ path: out + '_fail.png' }); await browser.close(); process.exit(1); }
    console.log('camera + model ready in', ((Date.now() - t0) / 1000).toFixed(1) + 's');
    const total = +secs * 1000, tick = 2500;
    let shot = false;
    for (let t = 0; t < total; t += tick) {
      await page.waitForTimeout(tick);
      const d = await page.evaluate(() => { const l = window.__motionlab.live; const g = s => document.querySelector(s); return { ...l.debug, view: l.debug.view ? `${l.debug.view.level}/${l.debug.view.yawDeg.toFixed(0)}` : null, msg: g('[data-live-msg]').hidden ? '' : g('[data-live-msg]').textContent, badge: g('[data-live-badge]').hidden ? '' : g('[data-live-badge]').textContent, fpsText: g('[data-live-fps]').textContent, shown: g('[data-live-count]').textContent }; });
      console.log(`t=${((t + tick) / 1000).toFixed(1)}s`, JSON.stringify(d));
      if (!shot && d.badge) { shot = true; await page.screenshot({ path: out + '_running.png' }); }
    }
    if (!shot) await page.screenshot({ path: out + '_running.png' });
    const live = await page.evaluate(() => { const l = window.__motionlab.live.debug; return { count: l.count, frames: l.frames, fps: l.fps }; });
    const log = await page.$$eval('[data-live-log] li', ls => ls.map(l => l.textContent).reverse());
    console.log('live reps:', live.count, '| frames', live.frames, '| fps', live.fps.toFixed(1));
    for (const l of log) console.log('  ', l);
    check(live.count >= 1, '即時模式數到至少一下', String(live.count));
    check(log.length === live.count, '每一下都有一筆評語紀錄');
    check(+(await page.textContent('[data-live-count]')) === live.count, '畫面上的次數和偵測器一致');
    await page.click('[data-live-end]');
    await page.waitForSelector('#view-result:not([hidden])', { timeout: 30000 }).catch(() => {});
    const onResult = await page.isVisible('#view-result');
    check(onResult, '結束後進到結果頁', onResult ? '' : await page.textContent('#home-error'));
    if (onResult) {
      const r = await page.evaluate(() => { const s = window.__motionlab.state; return { reps: s.res.reps.length, grades: s.res.repScores.map(x => x.grade), hasBar: s.res.hasBar, source: s.raw.source, liveReps: s.live.reps.length }; });
      console.log('offline re-analysis:', JSON.stringify(r));
      check(r.source === 'live' && !r.hasBar, '結果標成即時模式、沒有槓鈴');
      check(Math.abs(r.reps - r.liveReps) <= 1, '整段重新分析的次數和即時計數相差不超過 1', `${r.reps} vs ${r.liveReps}`);
      check(/即時模式的紀錄/.test(await page.textContent('#result-notices')), '結果頁說明這是即時模式的紀錄');
      await page.screenshot({ path: out + '_result.png', fullPage: true });
    }
    const tracks = await page.evaluate(() => { const v = document.querySelector('[data-live-video]'); return v.srcObject ? v.srcObject.getTracks().filter(t => t.readyState === 'live').length : 0; });
    check(tracks === 0, '結束後相機已關閉');
  }
  check(errs.length === 0, '沒有頁面錯誤', errs.slice(0, 3).join(' | '));
  console.log(`\n${pass} PASS, ${fail} FAIL`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
