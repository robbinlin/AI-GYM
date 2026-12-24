// 網球流程的端對端測試。
// 用法：node tools/e2e_tennis.cjs <demo|影片路徑> <輸出前綴> [寬] [高] [設定JSON]
const { chromium } = require('playwright');
(async () => {
  const [src = 'demo', out = 'tennis', w = '400', hgt = '860', settingsJson = '{}'] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  await page.goto(process.env.URL || 'http://localhost:8791/index.html');
  // 選擇器收合時按鈕看不到：先按「更換運動」（平台選擇器，docs/PLATFORM.md 3.3）
  { const b = page.locator('[data-sport-btn="tennis"]'); if (!(await b.isVisible())) await page.click('#sport-picker-toggle'); await b.click(); }
  for (const [k, v] of Object.entries(JSON.parse(settingsJson))) await page.selectOption(`#tennis-settings [name="${k}"]`, String(v));
  await page.screenshot({ path: out + '_home.png', fullPage: true });
  const t0 = Date.now();
  if (src === 'demo') await page.click('#btn-demo');
  else {
    await page.setInputFiles('#file-input', src);
    try { await page.waitForSelector('#tn-confirm:not([hidden])', { timeout: 180000 }); }
    catch { console.log('CONFIRM NOT REACHED:', await page.textContent('#home-error').catch(() => ''), errs); await page.screenshot({ path: out + '_fail.png' }); await browser.close(); process.exit(1); }
    console.log('prepare', ((Date.now() - t0) / 1000).toFixed(1) + 's', await page.evaluate(() => { const p = window.__motionlab.state.tennis.prep; return JSON.stringify({ vw: p.vw, vh: p.vh, fps: +p.fps.toFixed(2), dur: +p.duration.toFixed(2), found: !!p.first.box, eng: p.engineInfo }); }));
    if (process.env.TAP) { // 在確認畫面上點一下指定的位置（原始影片的像素座標），測「點選球員」
      const [tx, ty] = process.env.TAP.split(',').map(Number);
      const box = await page.locator('#work-canvas').boundingBox();
      const dim = await page.evaluate(() => { const p = window.__motionlab.state.tennis.prep; return { vw: p.vw, vh: p.vh }; });
      await page.mouse.click(box.x + tx / dim.vw * box.width, box.y + ty / dim.vh * box.height);
      await page.waitForFunction(() => !!window.__motionlab.state.tennis.pick, null, { timeout: 60000 });
      console.log('tap', JSON.stringify(await page.evaluate(() => { const k = window.__motionlab.state.tennis.pick; return { found: k.found, cx: Math.round(k.cx), cy: Math.round(k.cy), w: Math.round(k.w), h: Math.round(k.h) }; })), '｜', await page.textContent('#tn-confirm-help'));
    }
    await page.screenshot({ path: out + '_confirm.png' });
    await page.click('#tn-btn-start');
  }
  const done = await Promise.race([
    page.waitForSelector('#view-tennis:not([hidden])', { timeout: 900000 }).then(() => 'ok'),
    page.waitForSelector('#home-error:not([hidden])', { timeout: 900000 }).then(() => 'err'),
  ]).catch(() => 'timeout');
  const sec = (Date.now() - t0) / 1000;
  if (done !== 'ok') { console.log('NO RESULT (' + done + '):', await page.textContent('#home-error').catch(() => ''), errs); await page.screenshot({ path: out + '_fail.png' }); await browser.close(); process.exit(1); }
  const info = await page.evaluate(() => {
    const t = window.__motionlab.state.tennis, r = t.res;
    return {
      hand: r.hand, handAuto: r.handAuto, view: r.view, quality: r.quality, track: t.raw.track, frameStats: t.raw.frameStats,
      strokes: r.strokes.map(s => ({ c: s.c, t: +s.time.toFixed(2), type: s.type, peak: +s.peak.toFixed(1), flags: s.flags, fix: s.fix, m: Object.fromEntries(Object.entries(s.metrics).map(([k, v]) => [k, v == null ? null : Math.round(v)])) })),
      main: r.diag.main.map(i => `${i.key} ${i.strokes.length}/${i.n}`), minor: r.diag.minor.map(i => i.key), good: r.diag.good.map(g => g.text), summary: r.summary,
      viewer: !!t.viewer,
    };
  });
  console.log('total', sec.toFixed(1) + 's');
  if (process.env.DUMP) { // 把逐格的原始資料存下來，之後可以離線重算
    const raw = await page.evaluate(() => { const r = window.__motionlab.state.tennis.raw; const rd = (a, n) => a && a.map(p => p.map(v => +v.toFixed(n))); return { ...r, frames: r.frames.map(f => ({ t: f.t, tv: f.tv, lm: rd(f.lm, 1), world: rd(f.world, 4) })) }; });
    require('fs').writeFileSync(process.env.DUMP, JSON.stringify(raw));
  }
  console.log(JSON.stringify(info, null, 1));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: out + '_top.png' });
  await page.screenshot({ path: out + '_full.png', fullPage: true });
  if (process.env.STROKE) { await page.click(`#tn-strokes .chip:nth-child(${+process.env.STROKE})`); await page.waitForTimeout(300); }
  // 跳到擊球瞬間（暫停）：標註應該出現
  await page.evaluate(() => { const t = window.__motionlab.state.tennis; const s = t.res.strokes[t.cur]; const e = document.querySelector('#tn-seek'); e.value = s.c; e.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(500);
  await page.locator('#tn-3d').screenshot({ path: out + '_impact.png' });
  for (const v of ['front', 'side', 'top']) { await page.click(`#tn-view [data-view="${v}"]`); await page.waitForTimeout(350); await page.locator('#tn-3d').screenshot({ path: `${out}_view_${v}.png` }); }
  await page.click('#tn-view [data-view="cam"]');
  for (const m of ['split', 'you', 'fix']) { await page.click(`#tn-mode [data-mode="${m}"]`); await page.waitForTimeout(350); await page.locator('#tn-3d').screenshot({ path: `${out}_mode_${m}.png` }); }
  await page.click('#tn-mode [data-mode="overlay"]');
  // 播放一段：格數要前進、定格要觸發
  await page.click('#tn-play');
  const f0 = await page.evaluate(() => window.__motionlab.state.tennis.frame);
  await page.waitForTimeout(1500);
  const play = await page.evaluate(() => { const t = window.__motionlab.state.tennis; return { frame: +t.frame.toFixed(1), playing: t.playing, frozen: !!t.frozen, stuck: !!t.videoStuck }; });
  console.log('play', f0.toFixed(1), '→', JSON.stringify(play));
  // 手動修正：移除一拍 → 在速度曲線上點回來 → 改拍型 → 全部還原
  const edit = await page.evaluate(async () => {
    const t = window.__motionlab.state.tennis, wait = (ms) => new Promise(r => setTimeout(r, ms));
    const n0 = t.res.strokes.length, out = { n0 };
    if (n0 < 2) return out;
    const key = t.res.strokes[1].key, c = t.res.strokes[1].c;
    document.querySelectorAll('#tn-table tbody tr')[1].querySelector('.rm button').click(); await wait(150);
    out.afterRemove = t.res.strokes.length;
    const svg = document.querySelector('.tn-speed-svg'), r = svg.getBoundingClientRect();
    const vw = svg.viewBox.baseVal.width, fx = (30 + (c / (t.res.S.n - 1)) * (vw - 30 - 8)) / vw;
    svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + fx * r.width, clientY: r.top + r.height / 2 })); await wait(150);
    out.afterAdd = t.res.strokes.length; out.restoredSameKey = t.res.strokes.some(s => s.key === key); out.cur = t.cur;
    const sel = document.querySelectorAll('#tn-table tbody tr')[0].querySelector('select');
    sel.value = 'backhand1'; sel.dispatchEvent(new Event('change', { bubbles: true })); await wait(150);
    out.typeChanged = t.res.strokes[0].type; out.undoShown = !document.querySelector('#tn-speed-actions').hidden;
    document.querySelector('#tn-undo').click(); await wait(150);
    out.afterUndo = t.res.strokes.length; out.typeAfterUndo = t.res.strokes[0].type; out.undoHidden = document.querySelector('#tn-speed-actions').hidden;
    return out;
  });
  console.log('edit', JSON.stringify(edit));
  await page.locator('#tn-speed-card').screenshot({ path: out + '_speed.png' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  console.log('overflowPx', overflow, 'errors', errs.length ? errs : 'none');
  await browser.close();
})();
