// 垂直跳的端對端檢查。
// 用法：node tools/e2e_jump.cjs demo <輸出前綴> [寬] [高]
//       node tools/e2e_jump.cjs <影片路徑> <輸出前綴> [寬] [高] [設定JSON]
//       DUMP=<檔案> … ：把逐格的關節點與鏡頭位移存成 JSON（QUICK=1 存完就結束，不做後面的介面檢查）
//       REFACTOR=1 … ：慢動作檔故意不選倍率，檢查會不會提醒並按「改用慢動作 N 倍重算」
// 示範模式會拿模擬資料的已知答案核對高度；影片模式只印出結果。
const { chromium } = require('playwright');
(async () => {
  const [file, out, w = '400', hgt = '860', settingsJson = '{}'] = process.argv.slice(2);
  const demo = file === 'demo';
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  let pass = 0, fail = 0;
  const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };
  await page.goto(process.env.URL || 'http://localhost:8765/index.html?sport=lift');
  await page.selectOption('#settings [name="exercise"]', 'cmj');
  for (const [k, v] of Object.entries(JSON.parse(settingsJson))) {
    const sel = `#settings [name="${k}"]`;
    if (await page.$eval(sel, e => e.tagName) === 'SELECT') await page.selectOption(sel, String(v)); else await page.fill(sel, String(v));
  }
  // 選了垂直跳：槓鈴欄位收起來，出現拍攝提示
  check('槓片與重量欄位收起', await page.evaluate(() => [...document.querySelectorAll('[data-ex-hide="cmj"]')].every(e => e.hidden)));
  check('拍攝提示出現', await page.evaluate(() => !document.querySelector('#jump-hint').hidden));
  if (demo) await page.screenshot({ path: out + '_home.png', fullPage: true });
  const t0 = Date.now();
  if (demo) await page.click('#btn-demo'); else await page.setInputFiles('#file-input', file);
  const done = await Promise.race([
    page.waitForSelector('#view-jump:not([hidden])', { timeout: 900000 }).then(() => 'ok'),
    page.waitForFunction(() => { const e = document.querySelector('#home-error'); return e && !e.hidden && e.textContent.trim().length > 0 && !document.querySelector('#view-home').hidden && window.__jumpStarted; }, null, { timeout: 900000 }).then(() => 'home'),
    (async () => { await page.waitForSelector('#view-work:not([hidden])', { timeout: 60000 }).catch(() => {}); await page.evaluate(() => { window.__jumpStarted = true; }); return new Promise(() => {}); })(),
  ]);
  const sec = (Date.now() - t0) / 1000;
  if (done !== 'ok') { console.log('NOT REACHED:', await page.textContent('#home-error').catch(() => ''), errs); await page.screenshot({ path: out + '_fail.png', fullPage: true }); await browser.close(); process.exit(1); }
  await page.waitForTimeout(800);
  const read = () => page.evaluate(() => {
    const s = window.__motionlab.state, v = s.jumpView, r = v.res;
    return {
      ok: r.ok, fps: r.quality?.fps, frames: s.raw.frames.length, posePct: r.quality?.posePct, msPerFrame: s.raw.timing?.msPerFrame, frameMode: s.raw.frameStats?.mode, dropped: s.raw.frameStats?.dropped,
      jumps: (r.jumps || []).map(j => ({ i: j.index, to: j.iTakeoff, land: j.iLanding, flight: +j.flightS.toFixed(3), h: +(j.heightM * 100).toFixed(1), err: +(j.heightErrM * 100).toFixed(1), conf: j.confidence, manual: j.manual, notes: j.notes, cm: j.cm ? +(j.cm.depthM * 100).toFixed(0) : null })),
      others: (r.others || []).length, rejected: (r.jump?.rejected || []).map(x => x.reason), problems: (r.problems || []).map(p => p.id), gravity: r.jump?.gravity?.status, truth: s.raw.truth || null,
      playerIndex: v.player.index, sel: v.state.sel,
    };
  });
  let res = await read();
  console.log('reach', sec.toFixed(1) + 's', JSON.stringify(res));
  if (process.env.REFACTOR) { // 慢動作檔沒選倍率：應該出現「改用慢動作 N 倍重算」，按下去之後再讀一次
    const btn = await page.$('[data-jp-refactor]');
    check('出現「改用…重算」按鈕', !!btn, btn ? (await btn.textContent()).trim() : '');
    if (btn) { await btn.click(); await page.waitForTimeout(600); res = await read(); console.log('after recompute', JSON.stringify(res)); }
  }
  if (process.env.DUMP) { // 把逐格的原始資料（關節點、鏡頭位移）存下來，之後可以離線重算；QUICK=1 存完就結束
    const raw = await page.evaluate(() => { const r = window.__motionlab.state.raw; return { width: r.width, height: r.height, fps: r.fps, slow: r.slow, settings: r.settings, frameStats: r.frameStats, cam: r.cam, frames: r.frames.map(f => ({ t: f.t, lm: f.lm ? f.lm.map(q => q.map(v => +v.toFixed(3))) : null })) }; });
    require('fs').writeFileSync(process.env.DUMP, JSON.stringify(raw));
    if (process.env.QUICK) { await browser.close(); process.exit(0); }
  }
  await page.screenshot({ path: out + '_result.png', fullPage: true });
  check('結果頁有數據卡', await page.locator('#jp-tiles .tile').count() >= 2);
  if (demo) {
    const tr = res.truth.filter(t => !t.drop);
    check('示範：跳躍次數正確', res.jumps.length === tr.length, `${res.jumps.length}/${tr.length}`);
    const worst = Math.max(...res.jumps.map((j, k) => Math.abs(j.h - tr[k].heightM * 100)));
    check('示範：高度和已知答案差不到 1.5 cm', worst < 1.5, worst.toFixed(2) + ' cm');
    check('示範：標示為模擬資料', (await page.textContent('#jp-notices')).includes('模擬資料'));
  }
  if (res.jumps.length) {
    check('逐跳表列數正確', await page.locator('#jp-table tbody tr').count() === res.jumps.length);
    check('圖表畫出來', await page.locator('#jp-chart svg path').count() >= 2);
    check('每一跳有選擇鈕', await page.locator('#jp-chips .chip').count() === res.jumps.length);
    // 手動微調：落地格延後一格，高度應該變大；還原後回到原值
    const sel = res.jumps.find(j => j.i === res.sel) || res.jumps[0];
    await page.click('#jp-adjust [data-jp-adj="landing+1"]');
    await page.waitForTimeout(200);
    const after = await read();
    const j2 = after.jumps.find(j => j.i === sel.i);
    check('手動延後落地格：高度變大且標成手動', j2.manual && j2.land === sel.land + 1 && j2.h > sel.h, `${sel.h} → ${j2.h} cm`);
    check('回放跳到落地格', after.playerIndex === j2.land, `第 ${after.playerIndex} 格`);
    await page.locator('#jp-card-player').screenshot({ path: out + '_adjust.png' });
    await page.click('#jp-adjust-reset');
    await page.waitForTimeout(200);
    const back = (await read()).jumps.find(j => j.i === sel.i);
    check('還原成自動結果', !back.manual && back.h === sel.h && back.land === sel.land, `${back.h} cm`);
    // 逐格與播放
    const idx0 = (await read()).playerIndex;
    await page.click('#jp-player [data-step="1"]'); await page.click('#jp-player [data-step="1"]'); await page.click('#jp-player [data-step="-1"]');
    const idx = (await read()).playerIndex;
    check('上一格／下一格', idx === idx0 + 1, `第 ${idx0} → ${idx} 格`);
    await page.click('#jp-player [data-play]'); await page.waitForTimeout(1500); await page.click('#jp-player [data-play]');
    check('播放後影格有前進', (await read()).playerIndex > idx);
    // 匯出
    await page.click('#jp-btn-csv-show');
    const csv = await page.inputValue('#jp-csv-text');
    check('CSV 有表頭與每一跳', csv.includes('height_cm') && csv.trim().split('\n').filter(l => /^\d/.test(l)).length === res.jumps.length);
    await page.click('#jp-btn-summary');
    await page.waitForTimeout(200);
    check('文字摘要註明尚未驗證', (await page.inputValue('#jp-summary-text')).includes('尚未和測力板比對'));
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('版面沒有橫向溢出', overflow <= 0, overflow + ' px');
  // 回首頁再切回深蹲：欄位要恢復
  await page.click('#btn-home');
  await page.selectOption('#settings [name="exercise"]', 'squat');
  check('切回深蹲後欄位恢復', await page.evaluate(() => [...document.querySelectorAll('[data-ex-hide="cmj"]')].every(e => !e.hidden) && document.querySelector('#jump-hint').hidden));
  check('沒有錯誤訊息', errs.length === 0, errs.join(' | '));
  console.log(`${pass} PASS, ${fail} FAIL`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
