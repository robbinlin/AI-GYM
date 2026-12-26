// 端對端：共用介面模組（docs/SPORTS_SCIENCE_SPEC.md D.0）——估計值、計數環、動力鏈時間條、3D 人形、自動定格、兩次對照、
// 播放時的標註與面板、總結卡、3D 球場（羽球參數與匹克球參數）。每個模組在 tests/pages/shared-ui.html 用示範資料掛起來，
// 在 400×860 與 1280×900 檢查：沒有主控台錯誤、沒有水平捲動、每個模組都畫出東西、互動正常。
// 用法：node tools/e2e_shared_ui.cjs [輸出資料夾]   （先啟動 node tools/serve.mjs 8765 .，或設定 URL＝網站的 index.html）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-shared-ui-'));
const BASE = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '').replace(/[^/]*$/, '');
const PAGE = BASE + 'tests/pages/shared-ui.html';
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking|GPU stall/.test(m.text())) errors.push('console: ' + m.text()); });
  const tag = `${W}×${H}`;
  console.log(`\n== ${tag} ==`);
  await page.goto(PAGE);
  await page.waitForFunction(() => window.__sharedUi?.ready || window.__sharedUi?.errors?.length, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(400);
  const R = (fn, arg) => page.evaluate(fn, arg);
  check(`${tag} 測試頁載入完成`, await R(() => !!window.__sharedUi?.ready));

  // 估計值
  const est = await R(() => [...document.querySelectorAll('.sui-est')].map(p => ({ cls: p.querySelector('.est')?.className || '', text: p.textContent })));
  check(`${tag} 估計值：估計有「±」與「估計」標籤、量測沒有、缺體重寫「填體重後顯示」、誤差太大寫「估不準」`,
    est.length === 4 && /est-estimate/.test(est[0].cls) && /±/.test(est[0].text) && /估計/.test(est[0].text) && /est-measure/.test(est[1].cls) && !/±/.test(est[1].text)
    && /填體重後顯示/.test(est[2].text) && /估不準/.test(est[3].text), JSON.stringify(est));
  const det = await R(() => { const d = document.querySelector('.est-detail'); d.open = true; return d.textContent; });
  check(`${tag} 估計值：點開看得到公式、輸入與依據`, /公式/.test(det) && /P = m/.test(det) && /輸入/.test(det) && /依據/.test(det), det.slice(0, 120));

  // 計數環
  const ring = await R(() => [...document.querySelectorAll('.ring')].map(r => ({ text: r.querySelector('.ring-center').textContent, off: r.querySelector('.ring-arc').getAttribute('stroke-dashoffset'), w: r.getBoundingClientRect().width })));
  check(`${tag} 計數環：5／8 有評語與累計分數、環填了 5/8；沒有目標的只有數字、環不填`,
    ring.length === 2 && /5／8/.test(ring[0].text) && /做得好/.test(ring[0].text) && /累計 42 分/.test(ring[0].text) && Math.abs(Number(ring[0].off) - 2 * Math.PI * 44 * 3 / 8) < 0.01
    && ring[1].text.trim().startsWith('17') && !/／/.test(ring[1].text) && Math.abs(Number(ring[1].off) - 2 * Math.PI * 44) < 0.01, JSON.stringify(ring));
  await R(() => window.__sharedUi.ring[0].set(8, { label: '完成' }));
  check(`${tag} 計數環：做滿目標時環變成完成的顏色`, await R(() => document.querySelector('.ring').classList.contains('ring-done')));

  // 動力鏈
  const ks = await R(() => [...document.querySelectorAll('.kinseq')].map(k => ({ off: k.classList.contains('kinseq-off'), dots: k.querySelectorAll('.kinseq-dot').length, text: k.textContent })));
  check(`${tag} 動力鏈：240 fps 四個點、順序由近到遠；60 fps 整條顯示「幀率不足」、沒有點`,
    ks.length === 2 && !ks[0].off && ks[0].dots === 4 && /骨盆 → 軀幹 → 上臂 → 手/.test(ks[0].text) && /由近到遠/.test(ks[0].text) && ks[1].off && ks[1].dots === 0 && /幀率不足/.test(ks[1].text), JSON.stringify(ks));

  // 3D 人形
  const fig = await R(() => { const f = window.__sharedUi.fig; if (!f) return null; const a = f.info(); f.setMode('split'); f.setView('side'); const b = f.info(); f.setProp('club', false); const c = f.info(); f.setProp('club', true); f.setMode('overlay'); f.setView('front'); return { a, b, c, canvas: !!document.querySelector('#fig-host canvas'), btns: document.querySelectorAll('.fig3d-views button').length }; });
  check(`${tag} 3D 人形：本人與參考都畫出來、示意球桿可以關、四個視角鈕、並排與側面視角`,
    fig && fig.canvas && fig.a.you && fig.a.ref && fig.a.props[0].visible && fig.b.mode === 'split' && fig.b.view === 'side' && fig.c.props[0].visible === false && fig.btns === 4, JSON.stringify(fig));
  const nonBlank = await R(() => { const c = document.querySelector('#fig-host canvas'); const t = document.createElement('canvas'); t.width = 64; t.height = 64; const g = t.getContext('2d'); window.__sharedUi.fig.render(); g.drawImage(c, 0, 0, 64, 64); const d = g.getImageData(0, 0, 64, 64).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 120) n++; return n; });
  check(`${tag} 3D 人形：畫面不是空白`, nonBlank > 10, String(nonBlank));
  await page.locator('#fig-host canvas').hover();
  await page.mouse.down(); await page.mouse.move(W / 2 + 60, 300); await page.mouse.up();
  check(`${tag} 3D 人形：拖曳之後改成自由視角`, await R(() => window.__sharedUi.fig.info().view === 'orbit'));

  // 定格
  const fz1 = await R(() => { const r = window.__sharedUi.freeze.show(0); const boxes = [...document.querySelectorAll('#freeze-host .freeze-box')].map(b => b.getBoundingClientRect()); const st = document.querySelector('#freeze-host .pplayer-stage').getBoundingClientRect(); return { n: boxes.length, text: document.querySelector('#freeze-host .freeze-layer')?.textContent || '', boxes: boxes.map(b => ({ x: b.left - st.left, y: b.top - st.top, w: b.width, h: b.height })), st: { w: st.width, h: st.height }, leaders: document.querySelectorAll('#freeze-host .freeze-leaders polyline').length, r: !!r }; });
  const overlap = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
  const noOverlap = fz1.boxes.every((a, i) => fz1.boxes.every((b, j) => i >= j || !overlap(a, b)));
  const inside = fz1.boxes.every(b => b.x >= -0.5 && b.y >= -0.5 && b.x + b.w <= fz1.st.w + 0.5 && b.y + b.h <= fz1.st.h + 0.5);
  check(`${tag} 定格：三個標註框不重疊、都在畫面裡、有引線；未驗證的註記照樣帶著`, fz1.n === 3 && noOverlap && inside && fz1.leaders === 3 && /還沒有用實拍影片檢查過/.test(fz1.text) && /定格：上桿頂點/.test(fz1.text), JSON.stringify(fz1));
  await R(() => { window.__sharedUi.freeze.hide(); const p = window.__sharedUi.player; p.seek(0); p.play(); });
  await page.waitForFunction(() => !!window.__sharedUi.freeze.frozen, null, { timeout: 8000 }).catch(() => {});
  const fz2 = await R(() => ({ frozen: window.__sharedUi.freeze.frozen, playing: window.__sharedUi.player.playing, boxes: document.querySelectorAll('#freeze-host .freeze-box').length }));
  check(`${tag} 定格：播放時播到頂點自動暫停並顯示標註`, fz2.frozen && fz2.frozen.i === 0 && !fz2.playing && fz2.boxes === 3, JSON.stringify(fz2));
  await page.waitForFunction(() => window.__sharedUi.freeze.frozen?.i === 1, null, { timeout: 8000 }).catch(() => {});
  check(`${tag} 定格：停一下之後繼續播，播到擊球再停一次`, await R(() => window.__sharedUi.freeze.frozen?.i === 1));
  await R(() => { window.__sharedUi.freeze.setEnabled(false); window.__sharedUi.player.pause(); });

  // 兩次對照
  const c0 = await R(() => window.__sharedUi.cmp.state);
  await page.click('#cmp-host [data-cmpv="next"]');
  const c1 = await R(() => window.__sharedUi.cmp.state);
  await page.click('#cmp-host [data-anchor="imp"]');
  const c2 = await R(() => ({ ...window.__sharedUi.cmp.state, pressed: document.querySelector('#cmp-host [data-anchor="imp"]').getAttribute('aria-pressed'), table: document.querySelector('#cmp-host table')?.textContent || '' }));
  check(`${tag} 兩次對照：停在頂點時兩邊各自的錨點格、逐格一起動、換到擊球、數字表有結論`,
    c0.idx[0] === 30 && c0.idx[1] === 27 && c1.k === 1 && c1.idx[0] === 31 && c1.idx[1] === 28 && c2.anchor === 'imp' && c2.k === 0 && c2.idx[0] === 38 && c2.idx[1] === 35 && c2.pressed === 'true' && /數字變大|差不多|數字變小/.test(c2.table) && !/進步|退步/.test(c2.table), JSON.stringify({ c0, c1, c2 }));

  // 播放時的標註
  const ov = await R(() => { const a = window.__sharedUi.overlay.setT(2.0); const b = window.__sharedUi.overlay.setT(6.3); const c = window.__sharedUi.overlay.setT(2.65); return { a: { label: a.label, markers: a.markers, header: a.header, notice: !!a.notice }, b: { banner: !!b.banner, label: b.label }, c: { label: c.label } , rows: document.querySelectorAll('#ov-panel tbody tr').length, panel: document.querySelector('#ov-panel').textContent }; });
  check(`${tag} 即時標註：擊球者頭上的標籤、四位球員的標記、回合與比分的標頭、常駐的「估計」提示；回合結束有得分橫幅`,
    ov.a.label?.measured && ov.a.markers === 4 && /第 1 回合/.test(ov.a.header.left.join()) && ov.a.notice && ov.b.banner && ov.c.label, JSON.stringify(ov).slice(0, 400));
  check(`${tag} 即時面板：每位球員一列（含外部負荷欄）、未確認的標「建議」`, ov.rows === 4 && /移動/.test(ov.panel) && /建議/.test(ov.panel), ov.panel.slice(0, 160));

  // 總結卡
  const card = await R(() => { const i = document.querySelector('#card-img'); return { w: i.naturalWidth, h: i.naturalHeight, cw: window.__sharedUi.card.w, ch: window.__sharedUi.card.h }; });
  check(`${tag} 總結卡：1080×1350`, card.w === 1080 && card.h === 1350 && card.cw === 1080 && card.ch === 1350, JSON.stringify(card));

  // 3D 球場
  const ct = await R(() => [window.__sharedUi.courtA.info(), window.__sharedUi.courtB.info()]);
  check(`${tag} 3D 球場：羽球參數與匹克球參數都畫得出四位球員與球`, ct.every(i => i.players === 4 && i.ball && i.frames > 0), JSON.stringify(ct));
  const lbl = await R(() => [...document.querySelectorAll('#court-b .cv3d-label')].filter(e => !e.hidden).length);
  check(`${tag} 3D 球場：球員名字標籤`, lbl >= 3, String(lbl));

  // 版面
  const ovf = await R(() => document.documentElement.scrollWidth - innerWidth);
  check(`${tag} 沒有水平捲動`, ovf <= 0, String(ovf));
  check(`${tag} 沒有主控台錯誤`, errors.length === 0, errors.join(' | '));
  await page.screenshot({ path: path.join(OUT, `shared_ui_${W}.png`), fullPage: true });
  await browser.close();
}

(async () => {
  for (const [w, h] of VIEWPORTS) await run(w, h);
  console.log(`\n${pass} 通過、${fail} 失敗（截圖：${OUT}）`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
