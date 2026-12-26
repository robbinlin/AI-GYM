// 網球「揮擊時序與手速」卡片的端對端測試（docs/SPORTS_SCIENCE_SPEC.md A.2、B.3）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_tennis_science.cjs；VIEWPORTS 預設 "400x860,1280x900"。
//   1. 示範資料（30 fps）：整張卡片一句說明（這一版每秒取 30 格，動力鏈與手速還不能顯示），沒有逐拍的時間條、不叫人拍慢動作；
//      擊球密度有數字；一致性區塊在；卡片在逐拍數據表上方；設定裡的身高欄藏起來（沒有作用）。
//   2. 測試掛鉤餵 240 fps 的合成揮拍（頁面裡現做的，和 tests/unit/shared-synth.mjs 的 synthSwing 同一種動作，不用 tests/ 的檔，發布版也能跑）＋身高：時間條列出四段、順序文字、
//      手速有「估計」與 ±，標題含「不是拍頭／桿頭速度」；沒填身高時寫「填身高後顯示」。
//   3. 兩種寬度都沒有水平溢出、沒有主控台錯誤。
const { chromium } = require('playwright');
const URL0 = (process.env.URL || 'http://localhost:8931/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  const tag = `${W}×${H}`;
  await page.goto(`${URL0}?sport=tennis`);
  await page.waitForSelector('#tennis-settings');
  check(`${tag} 設定裡的身高欄藏起來（這一版不會用到）`, !(await page.isVisible('#tennis-settings [name=heightCm]')) && (await page.locator('#tennis-settings [name=heightCm]').count()) === 1);
  await page.click('#btn-demo');
  await page.waitForSelector('#view-tennis:not([hidden])');
  await page.waitForTimeout(500);
  const d = await page.evaluate(() => {
    const host = document.querySelector('#tn-science'), rows = [...host.querySelectorAll('[data-tn-sci-stroke]')];
    const table = document.querySelector('#tn-table').closest('.card');
    return {
      n: window.__motionlab.state.tennis.res.strokes.length, rows: rows.length,
      off: host.querySelectorAll('[data-tn-sci=off]').length === 1 && /每秒取 30 格/.test(host.querySelector('[data-tn-sci=off]').textContent) && !host.querySelector('.kinseq'),
      slow: /慢動作/.test(host.textContent),
      rate: host.querySelector('[data-tn-sci=rate]').textContent, consist: !!host.querySelector('[data-tn-sci=consist]'),
      above: !!(host.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING),
      ow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  check(`${tag} 示範（30 fps）：整張卡片一句說明，沒有逐拍重複`, d.off && d.rows === 0 && d.n >= 3, `${d.rows} 列`);
  check(`${tag} 示範：不叫人拍慢動作（拍了也一樣）`, !d.slow);
  check(`${tag} 示範：擊球密度有數字（量測）`, /\d+\.\d\s*拍／分/.test(d.rate), d.rate);
  check(`${tag} 示範：一致性區塊、卡片在逐拍數據表上方`, d.consist && d.above);
  check(`${tag} 示範：沒有水平溢出`, d.ow <= 0, String(d.ow));
  // 240 fps 的合成揮拍（測試掛鉤）
  const inject = (heightM) => page.evaluate(async (heightM) => {
    // 和 synthSwing 同一種動作（沒有雜訊）：骨盆、軀幹繞垂直軸、上臂在固定平面上、手腕沿圓弧，各段速度是高斯形，峰值在 1.00／1.04／1.08／1.12 秒
    const erf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
    const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2)), D = Math.PI / 180, S2P = Math.sqrt(2 * Math.PI);
    const seg = { p: { t: 1.0, w: 600, s: 0.045 }, tr: { t: 1.04, w: 900, s: 0.038 }, a: { t: 1.08, w: 1400, s: 0.03 }, h: { t: 1.12, v: 16, s: 0.028 } };
    const A = (x) => x.w * D * x.s * S2P, r = 0.8, Psi = seg.h.v * seg.h.s * S2P / r;
    const rotY = (v, th) => [v[0] * Math.cos(th) + v[2] * Math.sin(th), v[1], -v[0] * Math.sin(th) + v[2] * Math.cos(th)];
    const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    const F = [];
    for (let i = 0; i < 480; i++) {
      const t = i / 240, thP = A(seg.p) * Phi((t - seg.p.t) / seg.p.s), thT = A(seg.tr) * Phi((t - seg.tr.t) / seg.tr.s), phi = A(seg.a) * Phi((t - seg.a.t) / seg.a.s), psi = Psi * Phi((t - seg.h.t) / seg.h.s);
      const w = Array.from({ length: 33 }, () => [0, 1.0, 0]), hipC = [0, 0.95, 0], shC = [0, 1.45, 0];
      w[23] = add(hipC, rotY([-0.15, 0, 0], thP)); w[24] = add(hipC, rotY([0.15, 0, 0], thP));
      w[11] = add(shC, rotY([-0.19, 0, 0], thT)); w[12] = add(shC, rotY([0.19, 0, 0], thT));
      w[14] = add(w[12], [0, -0.3 * Math.cos(phi), -0.3 * Math.sin(phi)]); w[16] = [0.6 + r * Math.cos(psi), 1.1, r * Math.sin(psi)];
      w[13] = add(w[11], [0, -0.3, 0]); w[15] = add(w[11], [0, -0.55, 0]); w[0] = add(shC, [0, 0.25, 0]);
      for (const j of [25, 26]) w[j] = [j === 25 ? -0.15 : 0.15, 0.5, 0];
      for (const j of [27, 28]) w[j] = [j === 27 ? -0.15 : 0.15, 0.08, 0];
      F.push({ t, world: w });
    }
    const frames = F.map(f => { const w = f.world, hc = [(w[23][0] + w[24][0]) / 2, (w[23][1] + w[24][1]) / 2, (w[23][2] + w[24][2]) / 2]; return { t: f.t, tv: f.t, world: w.map(p => [p[0] - hc[0], -(p[1] - hc[1]), -(p[2] - hc[2])]), lm: w.map(p => [360 + p[0] * 300, 1100 - p[1] * 300, -p[2], 1]) }; });
    const t = await window.__motionlab.loadTennis();
    t.startFromRaw({ sport: 'tennis', source: 'test', width: 720, height: 1280, fps: 240, frames, timing: {}, settings: { hand: 'R' } }, { hand: 'R', heightM });
  }, heightM);
  await inject(1.7575);
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => {
    const row = document.querySelector('#tn-science [data-tn-sci-stroke="0"]');
    return { dots: row ? [...row.querySelectorAll('.kinseq-dot')].map(e => e.dataset.seg) : [], order: row?.querySelector('.kinseq-order')?.textContent || '', hand: row?.querySelector('[data-tn-sci=hand]')?.textContent || '', est: !!row?.querySelector('[data-tn-sci=hand] .est-estimate .est-pm'), ow: document.documentElement.scrollWidth - innerWidth };
  });
  check(`${tag} 240 fps：時間條畫出四段`, r.dots.join() === 'pelvis,trunk,arm,hand', r.dots.join());
  check(`${tag} 240 fps：順序文字是由近到遠`, /骨盆 → 軀幹 → 上臂 → 手（由近到遠，估計）/.test(r.order), r.order);
  check(`${tag} 240 fps：手速有「估計」與 ±`, r.est && /估計/.test(r.hand) && /m\/s/.test(r.hand), r.hand);
  check(`${tag} 240 fps：沒有水平溢出`, r.ow <= 0, String(r.ow));
  await inject(null);
  await page.waitForTimeout(300);
  const none = await page.evaluate(() => document.querySelector('#tn-science [data-tn-sci-stroke="0"] [data-tn-sci=hand]')?.textContent || '');
  check(`${tag} 沒填身高：手速寫「填身高後顯示」`, /填身高後顯示/.test(none), none);
  check(`${tag} 沒有主控台錯誤`, errs.length === 0, errs.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  for (const [W, H] of VIEWPORTS) await run(W, H);
  console.log(`\n${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})();
