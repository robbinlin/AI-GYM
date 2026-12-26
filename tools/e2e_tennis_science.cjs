// 網球「揮擊時序與手速」卡片的端對端測試（docs/SPORTS_SCIENCE_SPEC.md A.2、B.3）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_tennis_science.cjs；VIEWPORTS 預設 "400x860,1280x900"。
//   1. 示範資料（30 fps）：每一拍的動力鏈時間條都寫「幀率不足」、不畫點；手速也寫幀率不足；擊球密度有數字；一致性區塊在；卡片在逐拍數據表上方。
//   2. 測試掛鉤餵 240 fps 的合成揮拍（tests/unit/shared-synth.mjs 的 synthSwing，網球的 raw 格式）＋身高：時間條列出四段、順序文字、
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
  check(`${tag} 設定裡有選填的身高`, await page.isVisible('#tennis-settings [name=heightCm]'));
  await page.click('#btn-demo');
  await page.waitForSelector('#view-tennis:not([hidden])');
  await page.waitForTimeout(500);
  const d = await page.evaluate(() => {
    const host = document.querySelector('#tn-science'), rows = [...host.querySelectorAll('[data-tn-sci-stroke]')];
    const table = document.querySelector('#tn-table').closest('.card');
    return {
      n: window.__motionlab.state.tennis.res.strokes.length, rows: rows.length,
      off: rows.every(r => r.querySelector('.kinseq-off') && /幀率不足/.test(r.querySelector('.kinseq-reason').textContent) && !r.querySelector('.kinseq-dot')),
      hand: rows.every(r => /幀率不足/.test(r.querySelector('[data-tn-sci=hand]')?.textContent || '')),
      title: /不是拍頭／桿頭速度/.test(host.textContent),
      rate: host.querySelector('[data-tn-sci=rate]').textContent, consist: !!host.querySelector('[data-tn-sci=consist]'),
      above: !!(host.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING),
      ow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  check(`${tag} 示範：每一拍一條時間條`, d.rows === d.n && d.n >= 3, `${d.rows}/${d.n}`);
  check(`${tag} 示範（30 fps）：時間條整條「幀率不足」、不畫點`, d.off);
  check(`${tag} 示範：手速寫幀率不足；標題含「不是拍頭／桿頭速度」`, d.hand && d.title);
  check(`${tag} 示範：擊球密度有數字（量測）`, /\d+\.\d\s*拍／分/.test(d.rate), d.rate);
  check(`${tag} 示範：一致性區塊、卡片在逐拍數據表上方`, d.consist && d.above);
  check(`${tag} 示範：沒有水平溢出`, d.ow <= 0, String(d.ow));
  // 240 fps 的合成揮拍（測試掛鉤）
  const inject = (heightM) => page.evaluate(async (heightM) => {
    const { synthSwing } = await import('./tests/unit/shared-synth.mjs');
    const S = synthSwing({ fps: 240, dur: 2.0, noise: 0.001, seed: 2, pelvis: { t: 1.0 }, trunk: { t: 1.04 }, arm: { t: 1.08 }, hand: { t: 1.12, v: 16 } });
    const frames = S.frames.map(f => { const w = f.world, hc = [(w[23][0] + w[24][0]) / 2, (w[23][1] + w[24][1]) / 2, (w[23][2] + w[24][2]) / 2]; return { t: f.t, tv: f.t, world: w.map(p => [p[0] - hc[0], -(p[1] - hc[1]), -(p[2] - hc[2])]), lm: w.map(p => [360 + p[0] * 300, 1100 - p[1] * 300, -p[2], 1]) }; });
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
