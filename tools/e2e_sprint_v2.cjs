// 端對端：短跑 v2（docs/sprint/SPEC_V2.md 12 節 P4 的驗收 2、3）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_sprint_v2.cjs [輸出資料夾]
//   VIEWPORTS="400x860,1280x900"；SKIP_VIDEO=1 跳過「選檔 → 標記 → 逐格姿勢」那一段（要有 ffmpeg 與內建的姿勢模型）
// manifest 是 planned：用 page.route 改成 beta。P1–P3 的模組還是【樁檔】時用 e2e_sprint_v2_data.mjs 的替身（名單會印出來），換成真的之後自動改測真的。
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-sprint-v2-'));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const log = (s) => console.log(s);
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `  — ${String(detail).slice(0, 900)}` : ''}`); return ok; };
const ARGS = ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
const IGNORE = /XNNPACK|GL version|gl_context|OpenGL error checking/;
const BAN = /太慢|太快|太長|太短|偏高|偏低|不夠|應該|矯正|理想|最佳|進步|退步|常模|標準值/;
// 固定說明文字的真值：直接讀規格 9.2 的表
const SPEC = fs.readFileSync(path.join(__dirname, '../docs/sprint/SPEC_V2.md'), 'utf8');
const NOTE = Object.fromEntries([...SPEC.matchAll(/^\| (C\d+) \| [^|]+ \| ([^|]+) \|$/gm)].map(m => [m[1], m[2].trim()]));

async function routes(ctx, { beta = true } = {}) {
  const used = await (await import('./e2e_sprint_v2_data.mjs')).routeStubs(ctx);
  if (beta) await ctx.route('**/js/sports/sprint/manifest.js', async (route) => { const res = await route.fetch(); route.fulfill({ response: res, body: (await res.text()).replace("status: 'planned'", "status: 'beta'") }); });
  return used;
}
// 在頁面裡跑：看得到的文字裡，同一列（列、卡、磚、清單項）有沒有同一句話出現兩次；同一個數字連同它展開的「公式」說明裡也不可以重複。
// 不同數字各自的「公式」說明可以有相同的輸入（例如兩個數字都用同一個著地點），所以整列比對時不看展開的說明。
const DUP = () => {
  const bad = [], cjk = /[\u4e00-\u9fff]/;
  const texts = (el, all) => { const out = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const p = w.currentNode.parentElement, t = w.currentNode.data.trim(); if (t.length < 5 || !cjk.test(t) || p.closest('select')) continue; const d = p.closest('details:not([open])'); if (!all && (p.closest('.est-detail') || !p.getClientRects().length || (d && !p.closest('summary')))) continue; out.push(...t.split(/[；。]/).map(x => x.trim()).filter(x => x.length >= 5 && cjk.test(x))); } return out; };
  const dup = (a) => a.filter((x, i) => a.indexOf(x) !== i);
  const root = [...document.querySelectorAll('main .view')].find(v => !v.hidden);
  for (const el of root.querySelectorAll('tr, li, .tile, .notice, .sprint-row, dd, label')) { const d = dup(texts(el, false).filter(t => t !== '沒有下一步' && !/^資料不足/.test(t))); if (d.length) bad.push(['同一列', d[0], el.textContent.slice(0, 80)]); }
  // 同一段文字裡重複的句子（例如說明自己重複了一次）
  { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const t = w.currentNode.data; if (w.currentNode.parentElement.closest('select, textarea')) continue; const d = dup(t.split(/[；。]/).map(x => x.trim().split('，')[0]).filter(x => x.length >= 8 && cjk.test(x))); if (d.length) bad.push(['同一段', d[0], t.slice(0, 80)]); } }
  for (const el of root.querySelectorAll('.est, td, .tile')) { if (el.matches('td') && el.querySelectorAll('.est').length > 1) continue; const d = dup(texts(el, true)); if (d.length) bad.push(['同一格', d[0], el.textContent.slice(0, 80)]); }
  return bad;
};
// 整個畫面（展開的部分）有沒有同一句話出現兩次；上線分級的空狀態用
const TWICE = () => {
  const root = [...document.querySelectorAll('main .view')].find(v => !v.hidden), out = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) { const p = w.currentNode.parentElement; if (!p.getClientRects().length || p.closest('select, button') || (p.closest('details:not([open])') && !p.closest('summary'))) continue; out.push(...w.currentNode.data.split(/[；。：]/).map(x => x.trim()).filter(x => x.length >= 6 && /[\u4e00-\u9fff]/.test(x))); }
  return out.filter((x, i) => out.indexOf(x) !== i);
};
// 隱藏的指標（v1 算的 base.summary、base.steps）有沒有出現在畫面的文字、屬性裡。回放的時間顯示不算（那是影片播到哪裡）；只剩一位有效數字的（0.1）太容易剛好相同，不比
const LEAK = () => {
  const b = window.__motionlab.state.sprint.v2.base, T = new Set(), num = (v) => { if (typeof v === 'number') { if (Number.isFinite(v) && !Number.isInteger(v)) for (const d of [1, 2, 3]) { const t = v.toFixed(d); if (t.replace(/\D/g, '').replace(/^0+/, '').length >= 2) T.add(t); } } else if (v && typeof v === 'object') Object.values(v).forEach(num); };
  num(b.summary); num(b.steps); const v = document.querySelector('#view-sprint-result').cloneNode(true); v.querySelector('#sprint-player')?.remove();
  const text = [v.textContent, ...[...v.querySelectorAll('[aria-label], [title], [data-why]')].flatMap(e => [e.getAttribute('aria-label'), e.getAttribute('title'), e.dataset.why])].filter(Boolean).join('\n').replace(/±?[\d.]+ ?%/g, '').replace(/[\d.]+(–[\d.]+)? m(?![/\w])/g, '');
  return { n: T.size, hit: (text.match(/\d+\.\d+/g) || []).filter(x => T.has(x)) };
};
// 版面：橫向溢出、超出畫面的文字、一字一行、標題被裁掉
const LAYOUT = () => {
  const bad = [], W = innerWidth;
  if (document.documentElement.scrollWidth > W) bad.push('橫向溢出 ' + (document.documentElement.scrollWidth - W));
  const root = [...document.querySelectorAll('main .view')].find(v => !v.hidden);
  for (const el of root.querySelectorAll('h1, h2, h3, p, li, td, th, dt, dd, button, .est, .sprint-badge, .k, .n, label span, summary, legend')) {
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    if (!el.closest('.table-wrap, .visually-hidden, thead') && (r.right > W + 1 || r.left < -1)) bad.push('超出畫面：' + el.textContent.slice(0, 30));
    if (el.matches('h1, h2, h3, button, .sprint-badge, td, th[scope="row"], .tile .v') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth) bad.push('被裁掉：' + el.textContent.slice(0, 30));
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const t = w.currentNode; if (t.parentElement !== el || t.data.trim().length < 3 || (el.closest('details:not([open])') && !el.closest('summary'))) continue; const g = document.createRange(); g.selectNodeContents(t); const lines = new Set([...g.getClientRects()].map(q => Math.round(q.top))).size; if (lines >= 3 && t.data.trim().length / lines < 2.2) bad.push('一字一行：' + t.data.trim().slice(0, 30)); }
  }
  return [...new Set(bad)];
};

async function open(browser, W, H, o) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: W < 1000, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const used = await routes(ctx, o), page = await ctx.newPage(), errors = [], outside = [], requested = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push('console: ' + m.text()); });
  const own = new URL(URL0).origin;
  page.on('request', r => { const u = r.url(); requested.push(u); if (/^https?:/.test(u) && !u.startsWith(own) && !/fonts\.(googleapis|gstatic)\.com/.test(u)) outside.push(u); });
  return { ctx, page, used, errors, outside, requested };
}

async function run(W, H) {
  const browser = await chromium.launch({ args: ARGS });
  const { page, used, errors, outside } = await open(browser, W, H);
  const R = (fn, a) => page.evaluate(fn, a), T = `${W}×${H}`, shot = (n) => page.screenshot({ path: path.join(OUT, `v2_${n}_${W}.png`), fullPage: true });
  const layout = async (n) => { const l = await R(LAYOUT), d = await R(DUP); check(`${T} ${n}：不溢出、標題沒被裁、沒有一字一行`, !l.length, JSON.stringify(l)); check(`${T} ${n}：同一列沒有重複的句子`, !d.length, JSON.stringify(d)); };
  const home = async (tier) => { await page.goto(`${URL0}?sport=sprint`); await page.waitForSelector('#sprint-settings', { timeout: 20000 }); if (tier) await R((t) => window.__motionlab.state.sprint.setTier(t), tier); };
  const demo = async (mode) => { await page.selectOption('#sprint-settings [name="mode"]', mode); await page.click('#btn-demo'); await page.waitForFunction((m) => window.__motionlab.state.sprint.v2?.mode === m, mode === 'fly' ? 'pass' : mode); await R(() => window.__motionlab.state.sprint.figure?.ready); await page.waitForTimeout(250); };
  const txt = (s) => R((s) => document.querySelector(s)?.textContent ?? '', s);
  // 合成資料 → 結果頁。o：synthSprint 的參數；m：loadFrames 的 meta（cutAfter＝只留前幾次著地；markers: null｜[索引…]｜省略＝全部；scaleM＝把距離乘上去）
  const load = (o, m) => R(async ([o, m]) => {
    const S = await import(new URL('js/sports/sprint/synth.js', location.href).href), d = S.synthSprint(o);
    let mk = m.markers === null ? null : m.markers ? m.markers.map(i => d.markers[i]) : d.markers; if (mk && m.scaleM) mk = mk.map(p => ({ ...p, m: p.m * m.scaleM }));
    if (m.cutAfter) { const C = d.truth.contacts, k = m.cutAfter; d.frames = d.frames.filter(f => f.t < (C[k - 1].tOff + C[k].tTouch) / 2); }       // 只留前 k 次著地
    const r = window.__motionlab.state.sprint.loadFrames(m.timeK ? d.frames.map(f => ({ ...f, t: f.t * m.timeK })) : d.frames, { width: d.width, height: d.height, heightM: S.STATURE_M, ...m, markers: mk }); await new Promise(z => setTimeout(z, 200)); return r;
  }, [o, m]);
  const FLY = { mode: 'fly', fps: 240, steps: 8, seed: 22, vFly: 9, xFly0: -2.6, camDist: 12, camX: 5, contact0: 0.108, contact1: 0.105, flight0: 0.12, flight1: 0.12, markers: [0, 10], width: 1920, height: 1080 };
  const PASS = { mode: 'fly', fps: 240, steps: 6, seed: 21, vFly: 7, xFly0: -3.2, contact0: 0.135, contact1: 0.125, flight0: 0.105, flight1: 0.11 };
  log(`\n== ${T} ==`);
  await home(); await R(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('motionlab.sprint.')) localStorage.removeItem(k); });
  await home();

  // ---------- 首頁 ----------
  check(`${T} 上線分級的首頁：只有途中跑、沒有「身高換算」的選項`, await R(() => [...document.querySelectorAll('[name="mode"] option')].map(o => o.textContent).join() === '途中跑' && !document.querySelector('[name="scale"]')));
  const rh = await R(() => Object.fromEntries([['beta', '#sprint-beta'], ['guide', '#sprint-guide'], ['limits', '#sprint-limits'], ['hist', '#sprint-history']].map(([k, s]) => [k, document.querySelector(s).textContent])));
  check(`${T} 上線分級的首頁：說明不顯示任何數字；指引、限制、紀錄卡都不承諾數字`, /不顯示任何數字/.test(rh.beta) && !/所有數字|暫時不顯示/.test(rh.beta) && /30／60 fps 也能用/.test(rh.guide) && !/單步的觸地時間/.test(rh.guide) && /可以不放/.test(rh.guide) && !/比例尺|步長|估計/.test(rh.limits) && /要等有數字可以顯示/.test(rh.hist), JSON.stringify(rh));
  await layout('首頁（上線分級）'); await shot('home_release');
  await R(() => window.__motionlab.state.sprint.setTier('full'));
  const h1 = await R(() => ({ m: [...document.querySelectorAll('[name="mode"] option')].map(o => o.textContent), h: !!document.querySelector('[name="scale"] option[value="height"]'), wide: !!document.querySelector('[name="wide"]'), mass: !!document.querySelector('[name="mass"]'), pre: document.querySelectorAll('[name="preset"] option').length }));
  check(`${T} 測試入口的首頁：三種模式、身高換算、身高與體重、超廣角、跑道畫線`, h1.m.join() === '起跑與加速,飛行區計時,途中跑' && h1.h && h1.wide && h1.mass && h1.pre >= 2, JSON.stringify(h1));
  await page.selectOption('[name="mode"]', 'flyzone');
  const zone = await R(() => ({ d: [...document.querySelectorAll('#sprint-dists input')].map(i => i.value), n: document.querySelector('#sprint-mode-note').textContent }));
  check(`${T} 飛行區預設 10 m、說明鏡頭至少 9.5 公尺`, zone.d.join() === '0,10' && /9\.5 公尺/.test(zone.n), JSON.stringify(zone));
  await page.selectOption('[name="mode"]', 'fly');
  const pre = await R(async () => { const { TRACK_PRESETS } = await import(new URL('js/sports/sprint/presets.js', location.href).href); const out = []; for (const p of TRACK_PRESETS) { const s = document.querySelector('[name="preset"]'); s.value = p.id; s.dispatchEvent(new Event('change', { bubbles: true })); const got = [...document.querySelectorAll('#sprint-dists input[name^="m"]')].map(i => Number(i.value)), place = [...document.querySelectorAll('#sprint-dists select[name^="p"]')].map(i => i.value); out.push(got.join() === p.marks.slice(0, 4).join() && place.every(x => x === p.place) && /只適用標準 400 m 跑道/.test(document.querySelector('#sprint-preset-note').textContent)); } return out; });
  check(`${T} 每個跑道畫線都帶出正確的距離、放法與適用說明（${pre.length} 項）`, pre.length > 0 && pre.every(Boolean), JSON.stringify(pre));
  await layout('首頁（選了跑道畫線）');
  check(`${T} 重複句子的檢查抓得到同一段文字裡的重複`, await R((f) => { const p = document.querySelector('#sprint-preset-note'), t = p.textContent; p.textContent = `${t} 只適用標準 400 m 跑道；學校操場的畫線可能不準。`; const hit = new Function('return (' + f + ')()')(); p.textContent = t; return hit.length > 0; }, DUP.toString()));
  await page.selectOption('[name="preset"]', ''); await page.selectOption('[name="nMarkers"]', '2'); await page.selectOption('[name="p0"]', 'b'); await page.selectOption('[name="p1"]', 'c');
  await page.click('#sprint-more summary');
  await layout('首頁（放法 b、c、更多設定）'); await shot('home');
  // 放法 (b)：點兩端
  await R(() => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); g.fillStyle = '#243'; g.fillRect(0, 0, 1280, 720); window.__pick = window.__motionlab.state.sprint.pickMarkers(c).then(m => { window.__picked = m; }); });
  await page.waitForSelector('.ppick-canvas'); await page.waitForTimeout(150);
  const labelsOf = () => R(() => [...document.querySelectorAll('.ppick-list li')].map(l => l.textContent));
  const tap = async (pts) => { await page.locator('.ppick-canvas').scrollIntoViewIfNeeded(); const b = await page.locator('.ppick-canvas').boundingBox(); for (const [x, y] of pts) await page.mouse.click(b.x + b.width * x, b.y + b.height * y); };
  const l1 = await labelsOf(); await tap([[0.25, 0.8], [0.75, 0.78]]); await layout('標記地面（近端）'); await page.click('[data-ppick="done"]');
  await page.waitForFunction(() => /遠端/.test(document.querySelector('.ppick-list')?.textContent)); await page.waitForTimeout(150);
  const l2 = await labelsOf(); await tap([[0.255, 0.77]]);            // 離近端只有幾個像素（真實的分道寬就是這樣）
  await layout('標記地面（遠端）'); await shot('calib');
  await page.click('[data-ppick="done"]'); await page.waitForFunction(() => window.__picked);
  const mk = await R(() => window.__picked);
  check(`${T} 放法 (b) 要點近端與遠端，(c) 帶出哪一邊與偏移`, l1.length === 2 && /近端/.test(l1[0]) && !/近端/.test(l1[1]) && l2.length === 1 && /遠端/.test(l2[0]) && mk.length === 2 && mk[0].place === 'b' && mk[0].xFar > mk[0].x && mk[0].yFar < mk[0].y && mk[1].place === 'c' && mk[1].side === 'near' && mk[1].offsetM === 0.61, JSON.stringify({ l1, l2, mk }));

  // ---------- 三種模式的示範 ----------
  await home('full'); await page.selectOption('[name="nMarkers"]', '3');
  for (const mode of ['start', 'flyzone', 'fly']) {
    if (mode !== 'start') { await page.click('#btn-home'); await page.waitForSelector('#sprint-settings'); }
    await demo(mode);
    const v = await R(() => { const v = document.querySelector('#view-sprint-result'), on = (e) => !e.hidden && !e.closest('[hidden]'); return { blocks: [...new Set([...v.querySelectorAll('[data-block]')].filter(on).map(b => +b.dataset.block))].sort((a, b) => a - b), text: v.textContent, badge: !document.querySelector('#sprint-demo-badge').hidden, tiles: v.querySelectorAll('.sprint-tile').length, na: v.querySelectorAll('.sprint-tile .est').length, canvas: !!v.querySelector('#sprint-figure canvas'), stops: window.__motionlab.state.sprint.stops.length, nan: /NaN|undefined|Infinity|\[object/.test(v.textContent) }; });
    check(`${T} ${mode} 示範：13 個區塊都在、4 格摘要磚都有數字、沒有 NaN`, v.blocks.join() === '1,2,3,4,5,6,7,8,9,10,11,12,13' && v.tiles === 4 && v.na === 4 && !v.nan, JSON.stringify({ ...v, text: '' }));
    const want = ['C1', 'C6', 'C7', 'C8', 'C9', 'C10', 'C12', 'C13', 'C14', ...(mode === 'start' ? ['C4'] : []), ...(mode === 'flyzone' ? ['C5'] : [])];
    check(`${T} ${mode} 示範：固定說明逐字存在（${want.join('、')}、C11 標籤、C2 估計與 ±）`, want.every(c => NOTE[c] && v.text.includes(NOTE[c])) && v.badge && (await R(() => [...document.querySelectorAll('#view-sprint-result .est-estimate')].every(e => e.querySelector('.est-tag')?.textContent === '估計' && /^± [\d.]/.test(e.querySelector('.est-pm')?.textContent)) && [...document.querySelectorAll('#view-sprint-result .est-measure')].every(e => /^± [\d.]/.test(e.querySelector('.est-pm')?.textContent)))), want.filter(c => !v.text.includes(NOTE[c])).join());
    check(`${T} ${mode} 示範：3D 人形畫出來、有停格`, v.canvas && v.stops > 0, JSON.stringify(v.stops));
    const ban = await R(() => [...['#sprint-tiles', '#sprint-steps', '#sprint-asym', '#sprint-sanity', '#sprint-splits', '#sprint-start'].map(s => document.querySelector(s).textContent), window.__motionlab.state.sprint.summaryText()].join('\n'));
    check(`${T} ${mode} 示範：指標的文字沒有評價字眼`, !BAN.test(ban), ban.match(BAN)?.[0]);
    const raw = await R(() => [...document.querySelectorAll('#view-sprint-result .est-detail p')].map(p => p.textContent).filter(t => /^輸入：/.test(t) && (/(^|；|：)[A-Za-z]\w*：/.test(t) || /± [0.]+）/.test(t))));
    check(`${T} ${mode} 示範：公式的輸入是看得懂的名稱、± 不是 0.0`, !raw.length, JSON.stringify(raw.slice(0, 3)));
    // C12 每個區塊各寫一次（不是整頁有一句就好）
    const c12 = await R((mode) => Object.fromEntries([['sprint-tiles', '.sprint-tile .n'], ['sprint-splits', '#sprint-splits-note'], ['sprint-steps', '#sprint-length-note'], ...(mode === 'start' ? [['sprint-start', '#sprint-start-note']] : [['sprint-asym', '#sprint-asym-note']])].map(([id, s]) => [id, !document.querySelector(`#${id} .est`) || (document.querySelector(`#${id} ${s}`)?.textContent ?? '').includes('只用合成資料驗證過')])), mode);
    const need = { start: '#sprint-start .est', flyzone: '#sprint-splits .est', fly: '#sprint-splits .est' }[mode];
    check(`${T} ${mode} 示範：有數字的區塊各自寫了 C12`, Object.values(c12).every(Boolean) && (await R((s) => !!document.querySelector(s), need)), JSON.stringify(c12));
    if (mode === 'flyzone') check(`${T} 飛行區卡：區長、時間、速度、區頭與區尾的速度`, (await R(() => document.querySelectorAll('#sprint-fly .sprint-row').length)) === 5);
    await page.click('#sprint-open-angles'); check(`${T} ${mode} 示範：「展開全部角度」全部打開`, await R(() => [...document.querySelectorAll('.sprint-ang > details')].every(d => d.open))); await layout(`${mode} 示範（角度全開）`); await page.click('#sprint-open-angles');
    await R(() => { for (const d of document.querySelectorAll('#sprint-steps tr:first-child .sprint-ang > details, #sprint-steps tr:first-child td:nth-child(5) .est-detail, .sprint-tile .est-detail, #sprint-splits tr:nth-child(2) .est-detail')) d.open = true; });
    await layout(`${mode} 示範`); await shot(mode);
  }

  // ---------- 定格 ----------
  const fr = await R(() => { const s = window.__motionlab.state.sprint; const bad = []; s.stops.forEach((p, i) => { const l = s.showStop(i), b = l.boxes; for (let a = 0; a < b.length; a++) { if (b[a].x < -1 || b[a].x + b[a].w > l.width + 1 || b[a].y < -1) bad.push('出界 ' + p.name); for (let c = a + 1; c < b.length; c++) if (b[a].x < b[c].x + b[c].w && b[c].x < b[a].x + b[a].w && b[a].y < b[c].y + b[c].h && b[c].y < b[a].y + b[a].h) bad.push('重疊 ' + p.name); } }); const n = s.stops.map(p => p.labels.length), pts = new Set(s.stops.map(p => p.point)); s.hideStop(); return { bad, max: Math.max(...n), pts: [...pts].join() }; });
  check(`${T} 定格：著地與離地都有、最多三個標註、框不重疊不出界`, !fr.bad.length && fr.max <= 3 && fr.pts === 'td,to', JSON.stringify(fr));
  await R(() => { const s = window.__motionlab.state.sprint; document.querySelector('#sprint-player .pplayer-seek').value = String(s.stops[0].t - 0.03); document.querySelector('#sprint-player .pplayer-seek').dispatchEvent(new Event('input')); });
  await page.click('#sprint-player [data-pp="play"]');
  await page.waitForFunction(() => window.__motionlab.state.sprint.freeze.frozen, null, { timeout: 8000 }).catch(() => {});
  check(`${T} 播到著地會自動停格；關掉之後不停`, await R(async () => { const s = window.__motionlab.state.sprint, was = !!s.freeze.frozen; document.querySelector('#sprint-freeze-on').click(); return was && !s.freeze.frozen; }));
  await R(() => document.querySelector('#sprint-freeze-on').click());

  // ---------- 力—速度卡 ----------
  await page.click('.sprint-fv > summary');
  const why0 = await txt('#sprint-fv-reason');
  await page.fill('[data-fv="massKg"]', '75'); await page.fill('[data-fv="heightCm"]', '180');
  for (const [i, m, t] of [[0, 10, 2.03], [1, 20, 3.17], [2, 30, 4.25]]) { await page.fill(`[data-fv="m${i}"]`, String(m)); await page.fill(`[data-fv="t${i}"]`, String(t)); }
  const why2 = await txt('#sprint-fv-reason'); await page.selectOption('[data-fv="clock"]', 'move');
  const fvn = await R(() => document.querySelectorAll('[data-fv-out] .est-estimate').length);
  await layout('力—速度卡');
  await page.locator('#sprint-fv').screenshot({ path: path.join(OUT, `v2_fv_${W}.png`) });
  const F0 = () => R(() => Number(document.querySelector('[data-fv-out="F0"] .est-v')?.textContent)), f0 = await F0();
  await page.selectOption('[data-fv="clock"]', 'gate'); const why3 = await txt('#sprint-fv-reason'); await page.fill('[data-fv="setbackM"]', '0.5'); const g0 = await F0(); await layout('力—速度卡（光柵起跑）');
  check(`${T} 力—速度：要先選時間怎麼開始算；光柵起跑要填距離、F0 比較小；固定寫出約 15 % 分不出`, /怎麼開始算/.test(why2) && /第一道光柵/.test(why3) && g0 > 0 && g0 < 0.8 * f0 && /約 15 %/.test(await txt('#sprint-fv-limit')), JSON.stringify({ why2, why3, f0, g0 }));
  await page.selectOption('[data-fv="clock"]', 'move'); await page.fill('[data-fv="m2"]', '24');
  const why1 = await txt('#sprint-fv-reason');
  check(`${T} 力—速度：沒填體重身高 → 提示；填好 → 估計值；最後分段 < 25 m → 不給`, /填體重、身高後顯示/.test(why0) && fvn >= 5 && !!why1 && (await R(() => !document.querySelector('[data-fv-out]'))), JSON.stringify({ why0, fvn, why1 }));

  // ---------- 存檔、對照、歷史、總結卡、CSV ----------
  const save = async () => { await page.click('#sprint-save'); await page.waitForFunction(() => /已存到紀錄|已更新/.test(document.querySelector('#sprint-act-msg').textContent)); };
  await save();                                                           // 途中跑、標記
  await page.click('#sprint-card'); await page.waitForSelector('#sprint-card-host canvas');
  const card = await R(() => window.__motionlab.state.sprint.card);
  check(`${T} 總結卡：4 格都附 ±、逐步表、頁尾有 C1 與 C12、沒有評價字眼`, card.tiles.length === 4 && card.tiles.every(t => /^±[\d.]+$/.test(t.u)) && card.sections[0].rows.length === 5 && card.footer[0][0] === NOTE.C1 && card.footer.some(f => f[0] === NOTE.C12) && !BAN.test(JSON.stringify(card)), JSON.stringify(card));
  const png = await R(() => document.querySelector('#sprint-card-host canvas').toDataURL('image/png')); fs.writeFileSync(path.join(OUT, `v2_card_${W}.png`), Buffer.from(png.split(',')[1], 'base64'));
  await page.click('#sprint-copy'); await page.waitForTimeout(100);
  const sum = await R(() => navigator.clipboard.readText()); check(`${T} 複製摘要：有 C1、每個數字有 ±`, sum.includes(NOTE.C1) && sum.split('\n').filter(l => /：[−\d]/.test(l)).every(l => l.includes('±')), sum);
  const dlP = page.waitForEvent('download'); await page.click('#sprint-csv'); const f = path.join(OUT, `v2_${W}.csv`); await (await dlP).saveAs(f);
  const L = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r\n/), meta = L.filter(l => l[0] === '#'), rows = L.filter(l => l[0] !== '#').map(l => l.split(',')), head = rows[0];
  check(`${T} CSV：註解列、v1 的欄位與順序在最前面、誤差與等級欄、每列欄數相同`, meta[0].includes(NOTE.C1) && meta.some(m => /算法版本：sprint-2/.test(m)) && head.slice(0, 16).join() === '列,種類,步,著地_秒,離地_秒,觸地_秒,騰空_秒,步的時間_秒,步頻_步每秒,步長_公尺,速度_公尺每秒,著地小腿角,著地軀幹角,時間信心,步長信心,備註' && ['步長_公尺_誤差', '步長_公尺_等級', '腳', '著地距離_公尺', '支撐比例', '騰空觸地比', '觸地中點_軀幹前傾_度', '離地_小腿角_度_誤差', '合理性記號'].every(k => head.includes(k)) && rows.every(r => r.length === head.length) && !/身高：|體重/.test(meta.join()), head.join());

  await page.click('#btn-home'); await page.waitForSelector('#sprint-settings'); await demo('start'); await save();
  await load({ ...PASS, seed: 5, vFly: 7.8, flight0: 0.12, flight1: 0.12 }, { mode: 'pass', tier: 'full', D: { value: 8, sd: 0.8 } });
  await page.click('#sprint-compare'); await page.waitForSelector('#view-sprint-compare .cmpv-table'); await page.waitForTimeout(250);
  const cmp = await R(() => ({ dis: [...document.querySelectorAll('#sprint-compare-pick option')].map(o => [o.disabled, o.textContent]), panes: document.querySelectorAll('.cmpv-pane').length, v: [...document.querySelectorAll('.cmpv-table tbody tr')].map(t => [t.children[0].textContent, t.children[1].textContent, t.children[2].textContent, t.children[3].firstChild.textContent]), a: [...document.querySelectorAll('[data-anchor]')].map(b => b.textContent) }));
  check(`${T} 對照：同模式可以選、不同模式不可選`, cmp.dis.length === 2 && cmp.dis.some(([d, t]) => d && /模式不同/.test(t)) && cmp.dis.some(([d]) => !d), JSON.stringify(cmp.dis));
  check(`${T} 對照：兩格骨架、錨點是每一步的著地與離地、結論只有四種中性用語`, cmp.panes === 2 && cmp.a.includes('第 2 次著地') && cmp.a.includes('第 2 次離地') && cmp.v.length >= 6 && cmp.v.every(r => ['數字變大', '數字變小', '差不多', '無法判定'].includes(r[3])) && cmp.v.some(r => r[3] === '數字變大'), JSON.stringify(cmp.v));
  await page.click('[data-anchor="td3"]'); await page.waitForTimeout(100);
  const ink = await R(() => [...document.querySelectorAll('.cmpv-pane canvas')].map(c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }));
  check(`${T} 對照：兩格都畫得出骨架`, ink.length === 2 && ink.every(n => n > 100), ink.join());
  check(`${T} 對照：文字沒有評價字眼`, !BAN.test(await txt('#sprint-compare-body')));
  await page.click('[data-cmpv="next"]'); await layout('對照'); await shot('compare');
  await page.click('#sprint-compare-back');

  // 身高換算
  await load(PASS, { mode: 'pass', tier: 'full', markers: null, scale: 'height' });
  const ht = await R(() => ({ c3: [...document.querySelectorAll('#view-sprint-result .sprint-c3')].filter(e => e.getClientRects().length).map(e => e.textContent), rel: window.__motionlab.state.sprint.v2.quality.scaleRel, len: document.querySelector('[data-tile="length"] .est-pm')?.textContent, title: [...document.querySelectorAll('.sprint-chart-title')].map(e => e.textContent).join(), split: document.querySelector('#sprint-splits').textContent }));
  const c3 = NOTE.C3.replace('{N}', String(Math.round(ht.rel * 100)));
  check(`${T} 身高換算：C3（±${Math.round(ht.rel * 100)} %）在摘要磚下與距離圖表、步長有 ±、標題寫身高換算、沒有分段`, ht.c3.length >= 3 && ht.c3.every(t => t === c3) && /±/.test(ht.len) && /身高換算/.test(ht.title) && /不給分段/.test(ht.split), JSON.stringify(ht));
  await page.click('#sprint-compare'); await page.waitForSelector('#view-sprint-compare .cmpv-table');
  const mix = await R(() => [...document.querySelectorAll('.cmpv-table tbody tr')].map(t => [t.children[0].textContent, t.children[3].firstChild.textContent, t.children[3].textContent]));
  check(`${T} 對照：比例尺來源不同 → 長度與速度一律「無法判定」，時間類照比`, mix.filter(r => /步長|速度|著地距離/.test(r[0])).every(r => r[1] === '無法判定' && /比例尺來源不同|沒有這個數字/.test(r[2])) && mix.some(r => /步頻/.test(r[0]) && r[1] !== '無法判定'), JSON.stringify(mix));
  await page.click('#sprint-compare-back'); await save();
  await layout('身高換算'); await shot('height');
  await home('full');
  check(`${T} 重新整理之後三筆紀錄都在`, (await R(() => document.querySelectorAll('#sprint-history li').length)) === 3);
  await layout('首頁（有紀錄）');
  await page.click('#sprint-open-history'); await page.click('[data-hist-mode="pass"]'); await page.waitForTimeout(150);
  const tl = () => R(() => Object.fromEntries([...document.querySelectorAll('[data-timeline]')].map(e => [e.dataset.timeline, +e.dataset.n])));
  const a = await tl(); await layout('紀錄時間線'); await shot('history');
  const bars = await R(() => document.querySelectorAll('[data-timeline] .sprint-errbar').length), lines = await R(() => document.querySelectorAll('[data-timeline] svg path:not(.sprint-errbar)').length);
  await page.selectOption('#sprint-hist-scale', 'height'); const b = await tl();
  check(`${T} 時間線：標記與身高換算的長度分開（各 1 筆）、步頻 2 筆都在、有誤差棒、沒有連線`, a.length === 1 && b.length === 1 && a.freq === 2 && b.freq === 2 && bars > 0 && lines === 0, JSON.stringify({ a, b, bars, lines }));
  const priv = await R(() => Object.keys(localStorage).filter(k => k.startsWith('motionlab.sprint.history.')).map(k => localStorage.getItem(k)).join()); check(`${T} 紀錄裡沒有身高與體重`, !/heightM|massKg|"height"\s*:\s*[\d"]|"mass"/.test(priv));

  // ---------- 拒絕與降級 ----------
  const ref = await load(FLY, { mode: 'flyzone', tier: 'full', markers: [0] });
  check(`${T} 飛行區少一個標記 → 拒絕、按鈕全部停用、畫面上沒有上一支的數字、建議途中跑`, !ref.ok && (await R(() => !!document.querySelector('#sprint-use-pass') && ['save', 'compare', 'card', 'csv'].every(i => document.querySelector('#sprint-' + i).disabled) && !document.querySelector('#view-sprint-result .est'))), JSON.stringify(ref));
  await layout('拒絕'); await shot('refused'); await page.click('#sprint-use-pass');
  check(`${T} 按「改用途中跑」→ 同一段影格重新分析`, await R(() => window.__motionlab.state.sprint.v2.ok && window.__motionlab.state.sprint.v2.mode === 'pass'));
  await load(PASS, { mode: 'pass', tier: 'full' }); check(`${T} 沒有 3D 資料（hasWorld = false）→ 不顯示人形`, await R(() => !window.__motionlab.state.sprint.v2.pose.hasWorld && document.querySelector('#sprint-figure').hidden));
  await load(PASS, { mode: 'pass', tier: 'full', wide: true }); check(`${T} 勾了超廣角 → 沒有長度與速度，時間類照給`, await R(() => !document.querySelector('[data-tile="length"] .est') && !!document.querySelector('[data-tile="freq"] .est')));
  await load(PASS, { mode: 'pass', tier: 'full', scaleM: 2 });
  check(`${T} 標記距離填成兩倍 → 合理性檢查標出、該步信心為低、數字照樣顯示`, await R(() => { const s = window.__motionlab.state.sprint.v2.sanity.find(x => x.step); return !!s && document.querySelectorAll('[data-sanity]').length > 0 && document.querySelector(`#sprint-steps [data-step="${s.step}"]`).classList.contains('sprint-c-low') && !!document.querySelector('[data-tile="length"] .est'); }));
  check(`${T} 合理性檢查的文字沒有評價字眼`, !BAN.test(await txt('#sprint-sanity'))); await layout('合理性檢查有標出');
  await load({ ...PASS, fps: 30 }, { mode: 'pass', tier: 'full', markers: null });
  check(`${T} 30 fps、沒有標記 → 平均步頻照給；沒有 0、NaN`, await R(() => { const v = document.querySelector('#view-sprint-result').textContent; return !!document.querySelector('[data-tile="freq"] .est') && !/NaN|undefined/.test(v) && !document.querySelector('[data-tile="length"] .est'); })); await layout('30 fps、沒有標記');

  // ---------- 上線分級：沒有任何隱藏的數字 ----------
  await load(PASS, { mode: 'pass' });
  const rel = await R(async () => {
    const { GATES } = await import(new URL('js/sports/sprint/gates.js', location.href).href), g = GATES.mediapipe, r = window.__motionlab.state.sprint.v2, csv = window.__motionlab.state.sprint.csv();
    const hid = (k) => g[k] === 'hidden', col = (n) => { const l = csv.replace(/^\uFEFF/, '').trim().split('\r\n').filter(x => x[0] !== '#').map(x => x.split(',')), i = l[0].indexOf(n); return l.slice(1).map(x => x[i]).filter(Boolean); };
    const cells = (label) => [...document.querySelectorAll('#sprint-steps td')].filter(t => t.dataset.label.startsWith(label)).filter(t => t.querySelector('.est')).length;
    return { contact: hid('contact') ? cells('觸地（') + col('觸地_秒').length + col('離地_秒').length + (r.steps.some(s => s.tOff != null) ? 1 : 0) : 0, dist: hid('tdDist') ? cells('著地距離') + col('著地距離_公尺').length : 0, ang: hid('angTrunk') ? cells('角度') + col('著地軀幹角').length + col('觸地中點_軀幹前傾_度').length : 0, duty: hid('duty') ? cells('支撐') + col('支撐比例').length : 0, com: hid('comSpeed') ? document.querySelectorAll('.sprint-errband').length : 0, stops: hid('angTrunk') && hid('tdDist') ? window.__motionlab.state.sprint.stops.length : 0, fv: hid('fvSplits') ? document.querySelectorAll('[data-fv]').length : 0, 
      len: hid('length') ? cells('步長') + col('步長_公尺').length + document.querySelectorAll('[data-tile="length"] .est, [data-chart="length"]').length : 0, freq: hid('freq') ? cells('步頻') + col('步頻_步每秒').length + document.querySelectorAll('[data-tile="freq"] .est, [data-chart="freq"]').length : 0,
      speed: hid('stepSpeed') ? cells('速度') + col('速度_公尺每秒').length + document.querySelectorAll('[data-tile="meanSpeed"] .est, [data-chart="speed"]').length : 0, stepTime: hid('stepTime') ? r.steps.filter(s => s.m.stepTime.value != null).length : 0,
      // 每一個還有數字的 est 都要是閘門表打開的（分段）
      other: [r.steps, r.summary, r.asym, r.fly, r.start].some(x => /"show":true/.test(JSON.stringify(x))) && ['stepTime', 'freq', 'length', 'stepSpeed'].every(hid) ? 1 : 0,
      seg: hid('splitSeg') ? document.querySelectorAll('#sprint-splits .est').length + col('步的時間_秒').length : 0, td: hid('tdTime') ? cells('著地（') + col('著地_秒').length + [...document.querySelectorAll('.sprint-band, [data-goto]')].filter(b => /\d\.\d/.test(b.textContent + b.getAttribute('aria-label'))).length : 0, est: Object.values(g).every(x => x === 'hidden') ? document.querySelectorAll('#view-sprint-result .est').length : 0 };
  });
  check(`${T} 上線分級：畫面、CSV、停格都沒有隱藏的數字（含著地時刻、標記之間的時間）`, Object.values(rel).every(v => v === 0), JSON.stringify(rel));
  const bare = async (name) => {
    const b = await R(() => { const vis = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && !e.closest('details:not([open])'); }; return { empty: vis('#sprint-empty'), box: document.querySelector('#sprint-hidden').open, cards: ['#sprint-tiles', '#sprint-steps', '#sprint-splits', '#sprint-charts', '#sprint-asym', '#sprint-fv', '#sprint-freeze', '[data-badge="conf"]'].filter(vis), dis: ['save', 'compare', 'card', 'copy'].map(i => document.querySelector('#sprint-' + i).disabled), why: document.querySelector('#sprint-card-why').textContent, jumps: [...document.querySelectorAll('#sprint-jumps button')].map(b => b.textContent), c1: !!document.querySelector('#sprint-c1'), head: document.querySelector('#sprint-empty h2')?.textContent ?? '', todo: document.querySelectorAll('#sprint-empty li').length, n: window.__motionlab.state.sprint.v2.steps.length }; });
    check(`${T} ${name}：一張說明卡、沒有全是「—」的卡、存檔／對照／總結卡／摘要停用並說明原因、每次著地一個跳轉鈕`, b.empty && /不顯示任何數字/.test(b.head) && b.todo >= 2 && !b.box && !b.cards.length && b.dis.every(Boolean) && /還沒有任何數字/.test(b.why) && b.jumps.length === b.n && b.jumps.every((t, i) => t === `第 ${i + 1} 次著地`), JSON.stringify(b));
    const l = await R(LEAK); check(`${T} ${name}：整頁的文字沒有 v1 算的指標（比對 ${l.n} 個數字）`, l.n > 20 && !l.hit.length, JSON.stringify(l));
    const tw = await R(TWICE); check(`${T} ${name}：沒有同一句話出現兩次`, !tw.length, JSON.stringify(tw)); await layout(name);
  };
  await bare('上線分級'); await shot('release');
  check(`${T} 上線分級的標頭：沒有 C1（「這些數字」）、沒有信心徽章`, await R((c1) => !document.querySelector('#sprint-c1, [data-badge="conf"]') && !document.querySelector('#view-sprint-result').textContent.includes(c1), NOTE.C1));
  await page.click('#sprint-jumps button:nth-child(3)'); check(`${T} 上線分級：著地跳轉（≤ 1 格）`, await R(() => { const s = window.__motionlab.state.sprint; return Math.abs(s.player.time - s.v2.steps[2].tTouch) <= 1 / 240 + 1e-6; }));
  await page.click('#sprint-hidden > summary'); await layout('上線分級（展開還不顯示的項目）'); await shot('release_open');
  // 分析成功之後換一支被拒絕的影片（只有一次著地）：上一支的跳轉鈕與時間軸要清掉，拒絕的說明不提步長、步頻，按鈕的說明和狀態一致
  for (const [tier, name] of [[undefined, '上線分級'], ['full', '測試入口']]) {
    await load(PASS, { mode: 'pass', tier }); const before = await R(() => document.querySelectorAll('#sprint-jumps button, .sprint-band').length);
    await load(PASS, { mode: 'pass', tier, cutAfter: 1 });
    const rf = await R(() => { const j = document.querySelector('#sprint-jumps'), t = document.querySelector('#sprint-refused')?.textContent ?? ''; return { id: window.__motionlab.state.sprint.v2.refused?.id, left: document.querySelectorAll('#view-sprint-result [data-goto], .sprint-band').length, hidden: j.hidden, t, dis: ['save', 'compare', 'card', 'copy', 'csv'].map(i => document.querySelector('#sprint-' + i).disabled), why: document.querySelector('#sprint-card-why').textContent }; });
    check(`${T} ${name}、被拒絕的影片：上一支的著地跳轉鈕清掉了`, before > 0 && rf.id === 'few_contacts' && rf.left === 0 && rf.hidden, JSON.stringify({ before, rf }));
    check(`${T} ${name}、被拒絕的影片：五個按鈕都停用、說明一致${tier ? '' : '、不提步長與步頻'}`, rf.dis.every(Boolean) && /都不能用/.test(rf.why) && !/CSV/.test(rf.why) && (tier || (/次著地/.test(rf.t) && !/步長|步頻/.test(rf.t))), JSON.stringify(rf));
    await layout(`${name}、被拒絕的影片`); if (!tier) await shot('refused');
  }
  await load(PASS, { mode: 'pass', timeK: 4 }); await bare('上線分級、影片速度選錯 4 倍');
  check(`${T} 影片速度選錯：說一次、不寫數字`, await R(() => { const t = [...document.querySelectorAll('[data-sanity], [data-problem]')].map(e => e.textContent).filter(x => /影片速度/.test(x)); return t.length === 1 && !/\d/.test(t[0]); })); await shot('release_wrongspeed');
  await load(PASS, { mode: 'pass', tier: 'full', timeK: 4 }); check(`${T} 測試入口、影片速度選錯：也沒有 v1 的步頻、只說一次`, await R(() => { const s = window.__motionlab.state.sprint, f = s.v2.base.summary.freqMean.toFixed(1), v = document.querySelector('#view-sprint-result'); return ![...v.querySelectorAll('[data-problem], [data-sanity]')].some(e => e.textContent.includes(f)) && [...v.querySelectorAll('[data-problem], [data-sanity]')].filter(e => /影片速度/.test(e.textContent)).length === 1; })); await layout('測試入口、影片速度選錯');
  // 手動新增的著地：標離地之前沒有觸地時間
  await load(PASS, { mode: 'pass', tier: 'full' }); await page.click('[data-contact="2"]', { force: true }); await page.click('[data-edit="remove"]'); await page.click('[data-edit="add"]');
  await page.click('[data-contact="2"]', { force: true }); const add0 = await R(() => ({ m: window.__motionlab.state.sprint.v2.steps[2].m.contact, t: document.querySelector('#sprint-edit').textContent }));
  await R(() => { const s = window.__motionlab.state.sprint, e = document.querySelector('#sprint-player .pplayer-seek'); e.value = String(s.player.time + 0.13); e.dispatchEvent(new Event('input')); }); await page.click('[data-edit="off-set"]');
  const add1 = await R(() => { const e = window.__motionlab.state.sprint.v2.steps[2].m.contact; return e.show ? e.value : null; });
  check(`${T} 手動新增的著地：標離地之前沒有觸地時間、標了才有`, add0.m.value === null && /離地＝目前這一格/.test(add0.t) && Math.abs(add1 - 0.13) < 0.006, JSON.stringify({ add0, add1 })); await layout('手動新增的著地');
  await load(PASS, { mode: 'pass', markers: null, scale: 'height' }); check(`${T} 上線分級：身高換算不給任何長度`, await R(() => !document.querySelector('[data-tile="length"] .est') && window.__motionlab.state.sprint.res.steps.every(s => s.lengthM == null)));
  await load(PASS, { mode: 'start', markers: null }); 
  const none = await R(() => { const s = window.__motionlab.state.sprint; return { card: s.card, dis: document.querySelector('#sprint-card').disabled, why: !document.querySelector('#sprint-card-why').hidden }; });
  check(`${T} 總結卡按鈕：沒有數字時停用並說明；有數字時可以按`, none.card ? !none.dis && !none.why : none.dis && none.why, JSON.stringify(none));
  await R(async () => { const m = await import(new URL('js/app/sprint-card.js', location.href).href), r = window.__motionlab.state.sprint.v2, blank = JSON.parse(JSON.stringify(r)); for (const e of [...Object.values(blank.summary), ...blank.steps.flatMap(s => Object.values(s.m))]) if (e && typeof e === 'object') { e.show = false; if (e.fromStart) e.fromStart.show = false; } window.__spec = m.cardSpec(blank); });
  check(`${T} 總結卡：一個數字都沒有 → 不產生`, (await R(() => window.__spec)) === null);

  if (used.size) log(`      （這些模組還是樁檔，用替身：${[...used].sort().join('、')}）`);
  check(`${T} 沒有對外請求`, !outside.length, outside.join()); check(`${T} 沒有 console 錯誤`, !errors.length, errors.slice(0, 5).join(' | '));
  await browser.close();
}

async function planned() {
  const browser = await chromium.launch({ args: ARGS }), { page, requested } = await open(browser, 400, 860, { beta: false });
  await page.goto(`${URL0}?sport=sprint`); await page.waitForFunction(() => window.__motionlab?.state?.sport); await page.waitForTimeout(500);
  const r = await page.evaluate(() => ({ sport: window.__motionlab.state.sport, btn: !!document.querySelector('[data-sport-btn="sprint"]') }));
  const files = requested.filter(u => /sprint/.test(new URL(u).pathname) && !/manifest\.js$/.test(u));
  check('planned：選單沒有短跑、不載入它的檔案', r.sport !== 'sprint' && !r.btn && !files.length, JSON.stringify({ r, files })); await browser.close();
}
/** 選檔 → 第一格 → 標記 → 逐格姿勢 → 說明（合成的影片裡沒有人，所以一定是拒絕；測的是流程，不是準確度）。 */
async function video() {
  const file = path.join(OUT, 'none.mp4');
  try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=1', '-pix_fmt', 'yuv420p', file]); } catch { try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=1', '-c:v', 'libvpx', file.replace('mp4', 'webm')]); } catch { log('SKIP  選檔流程（沒有 ffmpeg）'); return; } }
  const browser = await chromium.launch({ args: ARGS }), { page, errors } = await open(browser, 400, 860);
  await page.goto(`${URL0}?sport=sprint`); await page.waitForSelector('#sprint-settings'); await page.waitForFunction(() => window.__motionlab.state.poseReady != null);
  // 先看過一支有結果的（示範），再選一支會被拒絕的影片：回放卡這時候看得到，不可以還留著上一支的跳轉鈕
  await page.click('#btn-demo'); await page.waitForFunction(() => document.querySelectorAll('#sprint-jumps button').length > 0); await page.click('#btn-home'); await page.waitForSelector('#sprint-settings');
  await page.selectOption('[name="model"]', 'lite');
  const go = async (f) => { await page.setInputFiles('#file-input', f); await page.waitForSelector('.ppick-canvas, #home-error:not([hidden])', { timeout: 60000 }); return !!(await page.$('.ppick-canvas')); };
  if (!(await go(file)) ) { const w = file.replace('mp4', 'webm'); if (!fs.existsSync(w)) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-c:v', 'libvpx', w]); await go(w); }
  await page.waitForTimeout(150); const b = await page.locator('.ppick-canvas').boundingBox();
  await page.mouse.click(b.x + b.width * 0.2, b.y + b.height * 0.8); await page.mouse.click(b.x + b.width * 0.8, b.y + b.height * 0.8); await page.click('[data-ppick="done"]');
  await page.waitForFunction(() => window.__motionlab.state.sprint.v2?.ok === false || !document.querySelector('#home-error').hidden, null, { timeout: 180000 });
  const r = await page.evaluate(() => ({ ref: window.__motionlab.state.sprint.v2?.refused, err: document.querySelector('#home-error').textContent, player: !!document.querySelector('#sprint-player video') }));
  const left = await page.evaluate(() => { const j = document.querySelector('#sprint-jumps'); return { card: document.querySelector('#sprint-player-card').getClientRects().length > 0, jumps: j.children.length, hidden: j.hidden, bands: document.querySelectorAll('.sprint-band').length }; });
  check('被拒絕的真影片：回放卡看得到，沒有上一支影片的著地跳轉鈕', left.card && !left.jumps && left.hidden && !left.bands, JSON.stringify(left)); await page.screenshot({ path: path.join(OUT, 'v2_refused_video_400.png'), fullPage: true });
  check('選檔 → 標記 → 逐格姿勢 → 影片裡沒有人 → 說明原因、可以看回放', !!r.ref?.text && r.player && !errors.length, JSON.stringify({ r, errors })); await browser.close();
}

(async () => {
  check('規格 9.2 的固定文字讀得到（C1、C3–C14）', ['C1', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'C11', 'C12', 'C13', 'C14'].every(k => NOTE[k]), Object.keys(NOTE).join());
  for (const [W, H] of VIEWPORTS) await run(W, H);
  await planned(); if (!process.env.SKIP_VIDEO) await video();
  log(`\n${pass} passed, ${fail} failed  (screenshots: ${OUT})`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
