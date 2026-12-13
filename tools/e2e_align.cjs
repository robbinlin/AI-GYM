// 對位介面的互動測試：拉近畫面、拖曳圓心、拖曳把手改半徑、吸附回報。
// 用法：node tools/e2e_align.cjs <影片路徑> <輸出前綴> [寬] [高]（伺服器要先開在 8765）
const { chromium } = require('playwright');
(async () => {
  const [file, out, w = '400', hgt = '860'] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1, hasTouch: true });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  await page.goto('http://localhost:8765/index.html');
  await page.setInputFiles('#file-input', file);
  await page.waitForSelector('#align-panel:not([hidden])', { timeout: 120000 });
  const get = () => page.evaluate(() => { const s = window.__motionlab.state; return { c: { cx: s.circle.cx, cy: s.circle.cy, r: s.circle.r, snapped: s.circle.snapped, auto: s.circle.auto }, view: s.view, zoom: !!s.zoom, W: s.prep.W, H: s.prep.H, flag: document.querySelector('#align-state').textContent }; });
  const fails = [];
  const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails.push(msg); };
  const a0 = await get();
  console.log('start', JSON.stringify(a0));
  await page.screenshot({ path: out + '_z0.png' });

  // 1. 拉近：畫面以圓圈為中心放大
  await page.click('#btn-zoom');
  const a1 = await get();
  check(a1.zoom && a1.view.k > 1.4, `拉近後倍率 ${a1.view.k.toFixed(2)}`);
  check(Math.abs(a1.c.cx - a0.c.cx) < 0.01 && Math.abs(a1.c.r - a0.c.r) < 0.01, '拉近不改變圓圈本身');
  await page.screenshot({ path: out + '_z1.png' });

  // 影像座標 → 螢幕座標
  const box = await page.locator('#work-canvas').boundingBox();
  const toScreen = (st, x, y) => ({ x: box.x + (x - st.view.x0) * st.view.k * box.width / st.W, y: box.y + (y - st.view.y0) * st.view.k * box.height / st.H });

  // 2. 拉近狀態下拖曳圓心：移動量要等於手指移動量換算回影像座標
  let p = toScreen(a1, a1.c.cx, a1.c.cy);
  await page.mouse.move(p.x, p.y); await page.mouse.down();
  await page.mouse.move(p.x + 15, p.y + 9, { steps: 4 });
  const mid = await get();
  const expDx = 15 / (a1.view.k * box.width / a1.W), expDy = 9 / (a1.view.k * box.height / a1.H);
  check(Math.abs((mid.c.cx - a1.c.cx) - expDx) < 0.6 && Math.abs((mid.c.cy - a1.c.cy) - expDy) < 0.6, `拖曳中位移 (${(mid.c.cx - a1.c.cx).toFixed(1)}, ${(mid.c.cy - a1.c.cy).toFixed(1)})，預期 (${expDx.toFixed(1)}, ${expDy.toFixed(1)})`);
  check(mid.view.x0 === a1.view.x0 && mid.view.y0 === a1.view.y0, '拖曳過程中畫面不會跟著跑');
  await page.mouse.move(p.x, p.y, { steps: 4 }); await page.mouse.up();
  const a2 = await get();
  check(a2.c.snapped === true || a2.c.snapped === false, `放開後有吸附回報：「${a2.flag}」`);
  await page.screenshot({ path: out + '_z2.png' });

  // 3. 拖曳把手改半徑
  p = toScreen(a2, a2.c.cx + a2.c.r, a2.c.cy);
  await page.mouse.move(p.x, p.y); await page.mouse.down();
  await page.mouse.move(p.x + 20, p.y, { steps: 4 });
  const a3 = await get();
  check(a3.c.r > a2.c.r + 2, `拖把手後半徑 ${a2.c.r.toFixed(1)} → ${a3.c.r.toFixed(1)}`);
  await page.mouse.move(p.x, p.y, { steps: 4 }); await page.mouse.up();

  // 4. 把圓圈丟到沒有槓片的地方：要回報「找不到清楚的圓形邊緣」
  const a4 = await get();
  await page.click('#btn-zoom');
  const a5 = await get();
  check(!a5.zoom && a5.view.k === 1, '回到全畫面');
  const far = { x: a5.W * 0.08, y: a5.H * 0.9 };
  const fp = toScreen(a5, far.x, far.y);
  await page.mouse.click(fp.x, fp.y);
  const a6 = await get();
  check(a6.c.snapped === false, `放在地板上 → 「${a6.flag}」`);
  await page.screenshot({ path: out + '_z3.png' });

  // 5. 換一格畫面後圓圈仍在畫面內
  await page.locator('#align-sample').evaluate(el => { el.value = 6; el.dispatchEvent(new Event('input')); });
  const a7 = await get();
  check(a7.c.cx > 0 && a7.c.cx < a7.W && a7.c.cy > 0 && a7.c.cy < a7.H, '換一格畫面後圓圈仍在畫面內');

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow === 0, `沒有水平溢出（${overflow}px）`);
  console.log('errors', errs.length ? errs : 'none', '| failed checks:', fails.length);
  await browser.close();
  process.exit(fails.length || errs.length ? 1 : 0);
})();
