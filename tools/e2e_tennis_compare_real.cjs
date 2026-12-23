// 前後對照的實拍影片端對端檢查（規格 11.2 最後一段、11.3 最後一段）。只在本機跑；影片、畫面、截圖都不可以放進版本庫。
//
// 用法：URL=http://localhost:8765/index.html node tools/e2e_tennis_compare_real.cjs <輸出資料夾> <影片 B（例如片段 2）> <影片 A（例如片段 1）>
//   1. 分析影片 B → 存起來 → 設練習重點 →「再拍一段來比較」選影片 A → 應該進入對照畫面（或說明為什麼不能比）；逐格移動兩邊都更新。
//   2. 再分析一次影片 B（瀏覽器取格每次略有不同）→ 和第一次比：同一支影片不該被判成進步或退步。
//   3. 在頁面裡用同樣的程式算「第一次的 B」對「第二次的 B」、「B」對「B 自己」每一個指標的結論，連同三筆紀錄（逐拍數字，沒有影像）寫成 JSON。
// 輸出資料夾如果在版本庫底下就拒絕執行（截圖含影片畫面）。
const path = require('path');
const fs = require('fs');
const REPO = path.resolve(__dirname, '..');
const [outDir, videoB, videoA] = process.argv.slice(2);
if (!outDir || !videoB || !videoA) { console.error('用法：node tools/e2e_tennis_compare_real.cjs <輸出資料夾> <影片 B> <影片 A>'); process.exit(2); }
const OUT = path.resolve(outDir), rel = path.relative(REPO, OUT);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error(`輸出資料夾 ${OUT} 在版本庫底下，拒絕執行。`); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const { chromium } = require('playwright');
  const base = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail); };
  const LONG = 30 * 60 * 1000;
  async function analyze(input, video) {
    const t0 = Date.now();
    await page.setInputFiles(input, video);
    await page.waitForSelector('#tn-confirm:not([hidden])', { timeout: 180000 });
    await page.click('#tn-btn-start');
    const r = await Promise.race([
      page.waitForSelector('#view-tennis:not([hidden])', { timeout: LONG }).then(() => 'result'),
      page.waitForSelector('#view-tn-compare:not([hidden])', { timeout: LONG }).then(() => 'compare'),
      page.waitForSelector('#home-error:not([hidden])', { timeout: LONG }).then(() => 'error'),
    ]);
    await page.waitForTimeout(800);
    if (r === 'result' && await page.isVisible('#view-tn-compare')) return { r: 'compare', sec: (Date.now() - t0) / 1000 };
    return { r, sec: (Date.now() - t0) / 1000 };
  }
  const panes = () => page.$$eval('.tnc-pane', ps => ps.map(p => ({ side: p.dataset.side, frame: +p.dataset.frame, src: p.querySelector('.tnc-src')?.dataset.src, value: p.querySelector('.tnc-value')?.textContent })));

  await page.goto(base + '?sport=tennis');
  await page.evaluate(() => { localStorage.clear(); indexedDB.deleteDatabase?.('motionlab-tennis'); });
  await page.goto(base + '?sport=tennis');
  await page.click('[data-sport-btn="tennis"]').catch(() => {});
  // 1. 影片 B
  let a = await analyze('#file-input', videoB);
  check('影片 B 分析完成', a.r === 'result', `${a.r} ${a.sec.toFixed(0)} 秒`);
  await page.click('#tn-save-yes'); await page.waitForTimeout(300);
  const opts = await page.$$eval('#tn-focus-select option', os => os.map(o => o.textContent));
  const want = opts.findIndex(t => t.startsWith('引拍轉肩（正拍）'));
  if (want >= 0) await page.selectOption('#tn-focus-select', String(want));
  const focusLabel = await page.$eval('#tn-focus-select', s => s.selectedOptions[0].textContent);
  await page.click('#tn-focus-set'); await page.waitForSelector('#tn-again-btn');
  check('設了練習重點', true, focusLabel);
  await page.click('#tn-again-btn'); await page.waitForSelector('#tn-again');
  // 2. 再拍一段：影片 A
  a = await analyze('#tn-again-file', videoA);
  const msg = await page.$('#tn-compare-msg') ? await page.textContent('#tn-compare-msg') : '';
  check('再拍一段（影片 A）→ 進入對照畫面', a.r === 'compare', `${a.r} ${a.sec.toFixed(0)} 秒 ${msg}`);
  const report = { focus: focusLabel };
  if (a.r === 'compare') {
    await page.waitForSelector('.tnc-pane[data-frame]', { timeout: 30000 });
    report.AB = { label: await page.textContent('#tnc-verdict-label'), facts: await page.textContent('.tnc-facts').catch(() => ''), why: await page.textContent('.tnc-why'), notices: await page.$$eval('#tnc-notices .notice', ns => ns.map(n => n.textContent)) };
    check('對照：出現「拍攝角度不同」的提醒', report.AB.notices.some(t => t.includes('拍攝角度')), report.AB.notices.join(' | '));
    let pp = await panes();
    check('對照：兩邊都有影片畫面與骨架（同一次開啟期間）', pp.length === 2 && pp.every(p => p.src === 'memory'), JSON.stringify(pp));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, 'real_compare_AB.png'), fullPage: true });
    const f0 = pp.map(p => p.frame);
    for (let i = 0; i < 3; i++) await page.click('#tnc-next');
    pp = await panes();
    check('對照：逐格移動兩邊都更新', pp[0].frame === f0[0] + 3 && pp[1].frame === f0[1] + 3, `${f0} → ${pp.map(p => p.frame)}`);
    const t0 = Date.now(); await page.click('#tnc-next'); const dt = Date.now() - t0;
    report.stepMs = dt;
  }
  // 3. 再分析一次影片 B，和第一次比
  await page.click('#btn-home').catch(() => {});
  await page.waitForSelector('#file-input', { state: 'attached' });
  a = await analyze('#file-input', videoB);
  check('影片 B 第二次分析完成（自動存）', a.r === 'result', `${a.r} ${a.sec.toFixed(0)} 秒`);
  await page.waitForSelector('#tn-compare-open', { timeout: 10000 }).catch(() => {});
  if (await page.$('#tn-compare-open')) {
    await page.click('#tn-compare-open');
    await page.waitForSelector('#view-tn-compare:not([hidden])', { timeout: 30000 }).catch(() => {});
    report.BB = { label: await page.textContent('#tnc-verdict-label').catch(() => ''), facts: await page.textContent('.tnc-facts').catch(() => ''), why: await page.textContent('.tnc-why').catch(() => '') };
    check('同一支影片分析兩次的對照：不是進步或退步', report.BB.label && !/進步|退步/.test(report.BB.label), report.BB.label);
    await page.screenshot({ path: path.join(OUT, 'real_compare_BB.png'), fullPage: true });
  } else check('同一支影片分析兩次：結果頁有「看前後對照」', false, await page.textContent('#tn-focus').catch(() => ''));
  // 4. 每一個指標：第一次 B 對第二次 B、B 對 B 自己、B 對 A（只有數字）
  report.all = await page.evaluate(async () => {
    const t = window.__motionlab.state.tennisProgress, cmp = await import('./js/sports/tennis/compare.js'), hist = await import('./js/sports/tennis/history.js');
    const ss = t.store.sessionsOf(t.store.index.activeProfile).slice().reverse().map(s => t.store.getSession(s.id).session);
    const [B1, A1, B2] = ss;
    const out = { sessions: ss.map(s => ({ label: s.label, n: s.n, types: s.types, cam: s.cam, fps: s.source?.fps })), full: ss, rows: [] };
    for (const type of Object.keys(B1.types || {})) for (const metric of hist.METRIC_KEYS) {
      for (const [name, X, Y] of [['B1-B2', B1, B2], ['B1-B1', B1, B1], ['B1-A1', B1, A1]]) {
        if (!X || !Y) continue;
        const v = cmp.verdict(X, Y, { metric, type });
        if (!v.nA || !v.nB) continue;
        out.rows.push({ pair: name, type, metric, code: v.code, maybe: v.maybe, nA: v.nA, nB: v.nB, mA: v.mA, mB: v.mB, delta: v.delta, M: v.M, SE: v.SE, floor: cmp.NOISE_FLOOR[metric] ?? null, valsA: v.valsA, valsB: v.valsB });
      }
    }
    return out;
  });
  fs.writeFileSync(path.join(OUT, 'real_compare.json'), JSON.stringify(report, null, 1));
  check('全程沒有頁面錯誤或主控台錯誤', errs.length === 0, errs.slice(0, 3).join(' | '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 項通過；數字寫在 ${path.join(OUT, 'real_compare.json')}`);
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();
