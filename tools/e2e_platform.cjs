// 端對端：平台外殼（docs/PLATFORM.md 第 3、6、7、9 節）——運動選擇器、?sport= 深連結、規劃中的運動不顯示也不載入、
// 切換運動、setSport／loadSport、共用元件（點選標記、影片＋骨架回放）。
// 用法：node tools/e2e_platform.cjs [輸出資料夾]   （先啟動 node tools/serve.mjs 8765 .，或設定 URL）
//       VIEWPORTS="400x860,1280x900"（預設兩種都跑）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-platform-'));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
// 看得到的與規劃中的運動都從登記表讀：運動上線時只改自己的 manifest，不必改這支測試。
// 「新運動走的路」用騰空動作當樁（可行性最低、最可能一直是規劃中）；它若上線，改用另一個規劃中的運動。
let VISIBLE = null, PLANNED = null, GROUPS_SHOWN = null;
const STUB = 'aerial';
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const log = (s) => console.log(s);
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000 });
  const page = await ctx.newPage();
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  // NOMODEL：不含模型的發布檔，檢查內建模型在不在時會有 404（和 e2e_nomodel.cjs 一樣不算錯）
  const IGNORE = process.env.NOMODEL ? /XNNPACK|GL version|gl_context|OpenGL error checking|404/ : /XNNPACK|GL version|gl_context|OpenGL error checking/;
  page.on('console', m => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('request', r => requests.push(r.url()));
  const R = (fn, arg) => page.evaluate(fn, arg);
  const tag = `${W}×${H}`;
  const desktop = W >= 900;
  log(`\n== ${tag} ==`);
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  const pickerInfo = () => R(() => {
    const pk = document.querySelector('#sport-picker');
    const btns = [...pk.querySelectorAll('[data-sport-btn]')];
    const vis = (e) => !!e.offsetParent && e.getBoundingClientRect().height > 0;
    const bar = pk.querySelector('.sp-bar');
    return {
      open: pk.dataset.open, ids: btns.map(b => b.dataset.sportBtn), pressed: btns.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.sportBtn),
      visible: btns.filter(vis).map(b => b.dataset.sportBtn), barH: bar && vis(bar) ? bar.getBoundingClientRect().height : 0, pickerH: pk.getBoundingClientRect().height,
      toggleVisible: vis(document.querySelector('#sport-picker-toggle')), expanded: document.querySelector('#sport-picker-toggle').getAttribute('aria-expanded'),
      minH: Math.min(...btns.filter(vis).map(b => b.getBoundingClientRect().height)), clipped: btns.filter(vis).filter(b => b.scrollWidth > b.clientWidth + 1 || b.querySelector('.sp-name').scrollWidth > b.querySelector('.sp-name').clientWidth + 1).map(b => b.dataset.sportBtn),
      groups: [...pk.querySelectorAll('.sp-group')].map(g => g.dataset.group), role: pk.querySelector('.sp-panel').getAttribute('role'), label: pk.querySelector('.sp-panel').getAttribute('aria-label'),
      cur: pk.querySelector('.sp-cur-name').textContent, sport: window.__motionlab.state.sport,
    };
  });

  // ---------- 第一次來：展開，所有看得到的運動都在 ----------
  await page.goto(URL0);
  await R(() => localStorage.clear());
  await page.goto(URL0);
  await page.waitForFunction(() => window.__motionlab?.state?.sport);
  if (!VISIBLE) {
    const r = await R(async () => { const m = await import('./js/app/platform/registry.js'); const vis = m.visibleSports(); return { visible: vis.map(s => s.id), planned: m.SPORTS.filter(s => s.status === 'planned').map(s => s.id), groups: m.GROUPS.map(g => g.id).filter(g => vis.some(s => s.group === g)) }; });
    VISIBLE = r.visible; PLANNED = r.planned; GROUPS_SHOWN = r.groups;
    if (!PLANNED.includes(STUB)) throw new Error(`樁運動 ${STUB} 已不是規劃中，請換一個`);
  }
  let p = await pickerInfo();
  check(`${tag} 第一次來：選擇器展開、預設重量訓練`, p.open === 'true' && p.sport === 'lift' && p.pressed.join() === 'lift', JSON.stringify({ open: p.open, sport: p.sport, pressed: p.pressed }));
  check(`${tag} 選擇器只有看得到的運動（規劃中的不出現）`, p.ids.slice().sort().join() === VISIBLE.slice().sort().join(), p.ids.join());
  check(`${tag} 每個運動都看得到、按鈕 ≥ 44 px、字沒有被截斷`, VISIBLE.every(id => p.visible.includes(id)) && p.minH >= 43.5 && p.clipped.length === 0, JSON.stringify({ visible: p.visible, minH: p.minH, clipped: p.clipped }));
  check(`${tag} 群組依序、沒有運動的群組不顯示；面板是 role=group、aria-label=選擇運動`, p.groups.join() === GROUPS_SHOWN.join() && p.role === 'group' && p.label === '選擇運動', p.groups.join());
  check(`${tag} 首頁沒有水平捲動`, (await overflow()) <= 0);
  await page.screenshot({ path: path.join(OUT, `picker_first_${W}.png`) });

  // ---------- 每個運動都點得到 ----------
  for (const id of VISIBLE) {
    const b = page.locator(`[data-sport-btn="${id}"]`);
    if (!(await b.isVisible())) await page.click('#sport-picker-toggle');
    await b.click();
    await page.waitForTimeout(150);
    const q = await pickerInfo();
    const st = await R((id) => ({ url: new URL(location.href).searchParams.get('sport'), ls: localStorage.getItem('motionlab.sport'), h1: [...document.querySelectorAll('#view-home h1')].filter(e => !e.hidden).map(e => e.dataset.sport), focus: document.activeElement?.matches?.(`#view-home h1[data-sport="${id}"]`) }), id);
    check(`${tag} 選「${id}」：套用、記住、網址換成 ?sport=${id}、焦點到主標題${desktop ? '' : '、收合'}`, q.sport === id && q.pressed.join() === id && st.ls === id && st.url === id && st.h1.join() === id && st.focus && (desktop || q.open === 'false'), JSON.stringify({ sport: q.sport, open: q.open, ...st }));
    if (!desktop) check(`${tag} 收合：一列「目前：${q.cur}」＋「更換運動」，高度 ≤ 52 px`, q.barH > 0 && q.barH <= 52 && q.pickerH <= 62 && q.toggleVisible && q.expanded === 'false' && q.visible.length === 0, JSON.stringify({ barH: q.barH, pickerH: q.pickerH, visible: q.visible }));
    else check(`${tag} 桌機一律展開、沒有「更換運動」`, q.visible.length === VISIBLE.length && !q.toggleVisible, JSON.stringify({ visible: q.visible, toggle: q.toggleVisible }));
    check(`${tag} ${id}：沒有水平捲動`, (await overflow()) <= 0);
  }
  if (!desktop) {
    await page.click('#sport-picker-toggle');
    const q = await pickerInfo();
    check(`${tag} 按「更換運動」展開（aria-expanded=true）`, q.open === 'true' && q.expanded === 'true' && q.visible.length === VISIBLE.length);
    await page.screenshot({ path: path.join(OUT, `picker_expanded_${W}.png`) });
    // 鍵盤：Tab 到按鈕、Enter 選擇
    const nextId = await R(() => { const bs = [...document.querySelectorAll('[data-sport-btn]')]; const i = bs.findIndex(x => x.dataset.sportBtn === 'lift'); return bs[i + 1]?.dataset.sportBtn; });
    await page.focus('[data-sport-btn="lift"]');
    await page.keyboard.press('Tab');
    const focused = await R(() => document.activeElement?.dataset?.sportBtn);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    check(`${tag} 鍵盤：Tab 依序到下一個運動、Enter 選擇`, !!nextId && focused === nextId && (await R(() => window.__motionlab.state.sport)) === nextId, `${focused} / ${nextId}`);
    await page.screenshot({ path: path.join(OUT, `picker_collapsed_${W}.png`) });
  } else await page.screenshot({ path: path.join(OUT, `picker_desktop_${W}.png`) });

  // ---------- ?sport= 深連結、別名、不認得、規劃中 ----------
  for (const id of VISIBLE) {
    await page.goto(`${URL0}?sport=${id}`);
    await page.waitForFunction(() => window.__motionlab?.state?.sport);
    const q = await pickerInfo();
    check(`${tag} ?sport=${id} 直接進到 ${id}${desktop ? '' : '（收合）'}`, q.sport === id && q.pressed.join() === id && (desktop || q.open === 'false'), JSON.stringify({ sport: q.sport, open: q.open }));
  }
  await page.goto(`${URL0}?sport=SQUAT`);
  await page.waitForFunction(() => window.__motionlab?.state?.sport);
  check(`${tag} ?sport=SQUAT（舊別名）→ 重量訓練`, (await R(() => window.__motionlab.state.sport)) === 'lift');
  await R(() => localStorage.setItem('motionlab.sport', 'badminton'));
  for (const q of ['nope', ...PLANNED.slice(0, 2), '%3Cscript%3E']) {
    errors.length = 0;
    await page.goto(`${URL0}?sport=${q}`);
    await page.waitForFunction(() => window.__motionlab?.state?.sport);
    check(`${tag} ?sport=${decodeURIComponent(q)}：忽略，退回上次的運動（羽球），沒有錯誤`, (await R(() => window.__motionlab.state.sport)) === 'badminton' && errors.length === 0, errors.join(' | '));
  }
  // 規劃中的運動：不出現、不載入（沒有請求它的任何檔案）
  requests.length = 0;
  await page.goto(`${URL0}?sport=aerial`);
  await page.waitForTimeout(800);
  const planned = PLANNED;
  const leaked = requests.filter(u => planned.some(id => u.includes(`/${id}-main.js`) || u.includes(`/css/${id}.css`)));
  check(`${tag} 規劃中的運動：選擇器裡沒有、入口與樣式都沒有被載入`, leaked.length === 0 && !(await R((ids) => ids.some(id => document.querySelector(`[data-sport-btn="${id}"]`)), planned)), leaked.join(' | '));
  const viaApi = await R(async () => { try { await window.__motionlab.loadSport('aerial'); return 'loaded'; } catch (e) { return 'refused'; } });
  check(`${tag} loadSport(規劃中) 被拒絕`, viaApi === 'refused');
  check(`${tag} 頁面沒有對外的請求（字型以外）`, requests.every(u => u.startsWith(new URL(URL0).origin) || /fonts\.(googleapis|gstatic)\.com/.test(u) || u.startsWith('data:') || u.startsWith('blob:')), requests.filter(u => !u.startsWith(new URL(URL0).origin) && !/fonts\.(googleapis|gstatic)\.com/.test(u)).join(' | '));

  // ---------- setSport／loadSport（測試入口）與切換時釋放 ----------
  await page.goto(`${URL0}?sport=lift`);
  await page.waitForFunction(() => window.__motionlab?.state?.sport);
  await R(() => window.__motionlab.setSport('tennis'));
  const tn = await R(() => ({ sport: window.__motionlab.state.sport, card: !document.querySelector('#tn-progress-card').hidden, back: document.querySelector('#btn-home').textContent.trim(), file: !document.querySelector('label[for="file-input"]').hidden, demo: !document.querySelector('#btn-demo').hidden }));
  await page.waitForFunction(() => window.__motionlab.state.tennisProgress, null, { timeout: 15000 });
  check(`${tag} setSport('tennis')：網球首頁、共用的選檔與示範、右上角字照舊`, tn.sport === 'tennis' && tn.card && tn.back === '分析另一支影片' && tn.file && tn.demo, JSON.stringify(tn));
  await R(() => window.__motionlab.setSport('badminton'));
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  const bm = await R(() => ({ back: document.querySelector('#btn-home').textContent.trim(), file: document.querySelector('label[for="file-input"]').hidden, model: document.querySelector('#model-box').hidden, own: !document.querySelector('label[for="bm-video-input"]').hidden }));
  check(`${tag} setSport('badminton')：羽球自己的按鈕、沒有共用選檔、右上角「回首頁」、沒有姿勢模型卡片`, bm.back === '回首頁' && bm.file && bm.model && bm.own, JSON.stringify(bm));
  const api = await R(async () => { const a = await window.__motionlab.loadSport('volleyball'); return typeof a.startDemo === 'function' && typeof a.onLeave === 'function'; });
  check(`${tag} loadSport('volleyball') 回傳平台介面`, api);
  // 示範 → 切走時釋放（排球的 3D 與結果）
  await R(() => window.__motionlab.setSport('volleyball'));
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.volleyball?.results?.state?.res?.ok, null, { timeout: 60000 });
  await page.click('#btn-home');
  const rel = await R(() => ({ viewer: window.__motionlab.state.volleyball.results.state.viewer, res: window.__motionlab.state.volleyball.results.state.res, canvases: document.querySelectorAll('#vb-3d canvas').length }));
  check(`${tag} 排球示範後回首頁：3D 與結果已釋放`, rel.viewer === null && rel.res === null && rel.canvases === 0, JSON.stringify({ ...rel, viewer: !!rel.viewer, res: !!rel.res }));

  // ---------- 沒有內建姿勢模型時（NOMODEL=1，用 build_dist.sh 不含模型的輸出）：用到姿勢的運動才看得到「姿勢模型」卡片 ----------
  if (process.env.NOMODEL) {
    await page.goto(`${URL0}?sport=lift`);
    await page.waitForFunction(() => window.__motionlab?.state?.poseReady === false, null, { timeout: 15000 });
    const seen = {};
    for (const id of VISIBLE) { await R((id) => window.__motionlab.setSport(id), id); await page.waitForTimeout(300); seen[id] = await R(() => !document.querySelector('#model-box').hidden); }
    check(`${tag} 沒有內建模型：重量訓練、網球看得到姿勢模型卡片，排球、羽球看不到`, seen.lift && seen.tennis && !seen.volleyball && !seen.badminton, JSON.stringify(seen));
  }

  // ---------- 15 個運動、5 個群組（假 manifest）：不溢出、≥ 44 px、不截斷 ----------
  const fake = await R(async () => {
    const { createPicker } = await import('./js/app/platform/picker.js');
    const { GROUPS } = await import('./js/app/platform/registry.js');
    const names = ['重量訓練', '體能檢測', '網球', '羽球', '桌球', '軟式網球', '匹克球', '排球', '沙灘排球', '棒壘球', '籃球投籃', '短跑起跑', '划船機', '高爾夫', '跆拳道'];
    const groups = ['strength', 'strength', 'racket', 'racket', 'racket', 'racket', 'racket', 'team', 'team', 'team', 'team', 'track', 'track', 'other', 'other'];
    const sports = names.map((n, i) => ({ id: 'f' + i, name: n, group: groups[i], order: i, status: i % 4 === 1 ? 'beta' : 'ready' }));
    const box = document.createElement('div'); box.id = 'fake-picker';
    document.querySelector('#view-home').prepend(box);
    createPicker(box, sports, GROUPS, { current: 'f0', expanded: true });
    const btns = [...box.querySelectorAll('[data-sport-btn]')];
    const r = { n: btns.length, minH: Math.min(...btns.map(b => b.getBoundingClientRect().height)), clipped: btns.filter(b => b.querySelector('.sp-name').scrollWidth > b.querySelector('.sp-name').clientWidth + 1 || b.scrollWidth > b.clientWidth + 1).map(b => b.textContent), height: box.getBoundingClientRect().height, beta: box.querySelectorAll('.sp-beta').length, groups: box.querySelectorAll('.sp-group').length, overflow: document.documentElement.scrollWidth - innerWidth, cols: Math.max(...[...box.querySelectorAll('.sp-grid')].map(g => getComputedStyle(g).gridTemplateColumns.split(' ').length)) };
    return r;
  });
  await page.locator('#fake-picker').screenshot({ path: path.join(OUT, `picker_15_${W}.png`) });
  check(`${tag} 15 個運動（假資料）：不溢出、每顆 ≥ 44 px、字沒被截斷、「測試中」標籤`, fake.n === 15 && fake.minH >= 43.5 && fake.clipped.length === 0 && fake.overflow <= 0 && fake.beta === 4 && fake.groups === 5, JSON.stringify(fake));
  // 規格估計 400 px 寬約 380 px；這組假資料（2＋5＋4＋2＋2，共 7 列按鈕＋5 個標題＋收合列）實際約 540 px，上限放在 600 px
  check(`${tag} 15 個運動：${desktop ? '群組並排、每列最多 6 顆、高度 ≤ 420 px' : '每列 3 顆、高度 ≤ 600 px'}`, desktop ? fake.cols <= 6 && fake.cols >= 5 && fake.height <= 420 : fake.cols === 3 && fake.height <= 600, `${fake.cols} 欄、${fake.height.toFixed(0)} px`);
  await R(() => document.querySelector('#fake-picker').remove());

  // ---------- 新運動走的路（用 page.route 把樁運動 aerial 暫時改成 beta；不改任何程式檔） ----------
  {
    const p2 = await ctx.newPage();
    const errs2 = [], reqs2 = [];
    p2.on('pageerror', e => errs2.push(e.message));
    p2.on('request', r => reqs2.push(r.url()));
    await p2.route('**/js/sports/aerial/manifest.js', async (route) => {
      const res = await route.fetch();
      route.fulfill({ response: res, body: (await res.text()).replace("status: 'planned'", "status: 'beta'") });
    });
    let mode = 'stub';
    await p2.route('**/js/app/aerial-main.js', async (route) => {
      if (mode === 'fail') return route.fulfill({ status: 404, body: 'nope' });
      if (mode === 'stub') return route.continue();
      // 測試用的入口：登記一個畫面、首頁畫一個區塊
      route.fulfill({ contentType: 'text/javascript', body: `export function createSport(ctx) {
        const st = { homes: 0, left: 0, file: null };
        const sec = document.createElement('section'); const h2 = document.createElement('h2'); h2.textContent = '騰空動作結果'; sec.append(h2);
        ctx.registerView('aerial-result', sec);
        return { state: st,
          renderHome(host, reason) { st.homes++; const d = document.createElement('div'); d.className = 'card aerial-home'; d.textContent = '騰空動作首頁 ' + reason; host.append(d); },
          startFromFile(f) { st.file = f.name; ctx.show('aerial-result'); },
          startDemo() { ctx.show('aerial-result'); },
          onLeave() { st.left++; } };
      }` });
    });
    await p2.goto(`${URL0}?sport=lift`);
    await p2.waitForFunction(() => window.__motionlab?.state?.sport);
    const b = p2.locator('[data-sport-btn="aerial"]');
    const shown = await p2.evaluate(() => { const b = document.querySelector('[data-sport-btn="aerial"]'); return b ? { beta: !!b.querySelector('.sp-beta'), group: b.closest('.sp-group').dataset.group } : null; });
    const cssBefore = reqs2.some(u => u.endsWith('/css/aerial.css')) || reqs2.some(u => u.endsWith('/aerial-main.js'));
    check(`${tag} beta 的運動：出現在選擇器的「其他」、有「測試中」；還沒切過去就不載入它的檔案`, shown && shown.beta && shown.group === 'other' && !cssBefore, JSON.stringify(shown));
    if (!(await b.isVisible())) await p2.click('#sport-picker-toggle');
    await b.click();
    await p2.waitForFunction(() => !document.querySelector('#home-error').hidden, null, { timeout: 10000 });
    const stub = await p2.evaluate(() => ({ err: document.querySelector('#home-error').textContent, css: !!document.querySelector('link[data-sport-css="aerial"]'), host: document.querySelector('#sport-home').dataset.sport, model: !document.querySelector('#model-box').hidden || window.__motionlab.state.poseReady }));
    check(`${tag} 樁檔：切過去才載入樣式（link data-sport-css）與入口，首頁說「還在開發中」`, stub.err === '騰空動作還在開發中。' && stub.css && stub.host === 'aerial' && reqs2.some(u => u.endsWith('/css/aerial.css')) && reqs2.some(u => u.endsWith('/aerial-main.js')), JSON.stringify(stub));
    await p2.evaluate(() => window.__motionlab.setSport('lift'));
    check(`${tag} 切回重量訓練：訊息清掉`, await p2.evaluate(() => document.querySelector('#home-error').hidden));
    // 入口載入失敗：統一的訊息
    mode = 'fail';
    await p2.goto(`${URL0}?sport=lift`);
    await p2.waitForFunction(() => window.__motionlab?.state?.sport);
    await p2.evaluate(() => window.__motionlab.setSport('aerial'));
    await p2.waitForFunction(() => !document.querySelector('#home-error').hidden, null, { timeout: 10000 });
    check(`${tag} 入口載入失敗：「騰空動作模組載入失敗，請重新整理頁面再試一次。」`, (await p2.evaluate(() => document.querySelector('#home-error').textContent)) === '騰空動作模組載入失敗，請重新整理頁面再試一次。');
    // 測試用入口：registerView、renderHome(host)、startDemo → 自己的畫面、回首頁時 onLeave＋renderHome('home')
    mode = 'custom';
    await p2.goto(`${URL0}?sport=aerial`);
    await p2.waitForFunction(() => window.__motionlab?.state?.aerial);
    const v1 = await p2.evaluate(() => ({ sport: window.__motionlab.state.sport, home: document.querySelector('#sport-home').textContent, view: !!document.querySelector('main > #view-aerial-result.view[hidden]'), file: !document.querySelector('label[for="file-input"]').hidden }));
    check(`${tag} 新運動：?sport= 深連結、首頁區塊畫在 #sport-home、畫面登記成 view-aerial-result`, v1.sport === 'aerial' && v1.home === '騰空動作首頁 switch' && v1.view && v1.file, JSON.stringify(v1));
    await p2.click('#btn-demo');
    const v2 = await p2.evaluate(() => ({ shown: !document.querySelector('#view-aerial-result').hidden, home: document.querySelector('#view-home').hidden, back: !document.querySelector('#btn-home').hidden }));
    await p2.click('#btn-home');
    const v3 = await p2.evaluate(() => ({ st: window.__motionlab.state.aerial, home: document.querySelector('#sport-home').textContent }));
    check(`${tag} 新運動：示範切到自己的畫面；回首頁時呼叫 onLeave 與 renderHome('home')`, v2.shown && v2.home && v2.back && v3.st.left >= 2 && v3.st.homes === 2 && /home$/.test(v3.home), JSON.stringify({ v2, v3 }));
    await p2.setInputFiles('#file-input', { name: 'row.mp4', mimeType: 'video/mp4', buffer: Buffer.from('x') });
    check(`${tag} 新運動：共用的選檔按鈕交給 startFromFile`, (await p2.evaluate(() => window.__motionlab.state.aerial.file)) === 'row.mp4');
    check(`${tag} 新運動的流程沒有頁面錯誤`, errs2.length === 0, errs2.join(' | '));
    await p2.close();
  }

  // ---------- 共用元件：點選標記 ----------
  await page.goto(`${URL0}?sport=lift`);
  await page.waitForFunction(() => window.__motionlab?.state?.sport);
  await R(async () => {
    const host = document.createElement('div'); host.id = 'pp-host'; host.className = 'card';
    document.querySelector('#view-home').prepend(host);
    const c = document.createElement('canvas'); c.width = 640; c.height = 360;
    const g = c.getContext('2d'); g.fillStyle = '#334'; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fff'; g.fillRect(100, 300, 440, 4);
    const { pickPoints } = await import('./js/app/shared/point-picker.js');
    window.__pp = pickPoints(host, c, { labels: ['起點', '終點'], min: 2, max: 2, hint: '點出兩個地面標記' }).then(v => ({ ok: v }), e => ({ err: e.name }));
  });
  const box = await page.locator('#pp-host .ppick-canvas').boundingBox();
  const k = box.width / 640;
  check(`${tag} 點選標記：400 px 寬也放得下`, box.width <= W && (await overflow()) <= 0, `${box.width.toFixed(0)} px`);
  const doneDisabled0 = await R(() => document.querySelector('[data-ppick="done"]').disabled);
  await page.mouse.click(box.x + 100 * k, box.y + 300 * k);
  // 第二個點：按住、拖曳（放大鏡出現），放開
  await page.mouse.move(box.x + 520 * k, box.y + 290 * k);
  await page.mouse.down();
  await page.mouse.move(box.x + 530 * k, box.y + 296 * k, { steps: 4 });
  const loupe = await R(() => !document.querySelector('.ppick-loupe').hidden);
  await page.mouse.move(box.x + 540 * k, box.y + 302 * k, { steps: 4 });
  await page.mouse.up();
  const loupeAfter = await R(() => document.querySelector('.ppick-loupe').hidden);
  // 第一個點拖曳微調
  await page.mouse.move(box.x + 100 * k, box.y + 300 * k); await page.mouse.down(); await page.mouse.move(box.x + 104 * k, box.y + 302 * k, { steps: 3 }); await page.mouse.up();
  await page.screenshot({ path: path.join(OUT, `pointpicker_${W}.png`) });
  const listTxt = await R(() => document.querySelector('.ppick-list').textContent);
  await page.click('[data-ppick="done"]');
  const res = await R(() => window.__pp);
  const ptsOk = res.ok && res.ok.length === 2 && Math.abs(res.ok[0].x - 104) < 3 && Math.abs(res.ok[0].y - 302) < 3 && Math.abs(res.ok[1].x - 540) < 3 && Math.abs(res.ok[1].y - 302) < 3;
  check(`${tag} 點選標記：點兩下、拖曳微調、放大鏡、回傳分析解析度座標`, doneDisabled0 && loupe && loupeAfter && ptsOk && /1 起點/.test(listTxt) && /2 終點/.test(listTxt), JSON.stringify({ doneDisabled0, loupe, loupeAfter, res }));
  const sc = await R(async (pts) => { const { scaleFromTwoPoints } = await import('./js/sports/shared/scale.js'); return scaleFromTwoPoints(pts[0], pts[1], 10); }, res.ok);
  check(`${tag} scaleFromTwoPoints：10 公尺 ≈ 436 像素`, Math.abs(sc.mPerPx - 10 / 436) < 0.0005 && Math.abs(sc.angleDeg) < 1, JSON.stringify(sc));
  await R(async () => {
    const host = document.querySelector('#pp-host');
    const c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const { pickPoints } = await import('./js/app/shared/point-picker.js');
    window.__pp = pickPoints(host, c, { labels: ['A'], min: 1, max: 1 }).then(v => ({ ok: v }), e => ({ err: e.name }));
  });
  await page.click('[data-ppick="cancel"]');
  check(`${tag} 點選標記：取消 → AbortError，工具收起來`, (await R(() => window.__pp)).err === 'AbortError' && (await R(() => !document.querySelector('#pp-host .ppick'))));

  // ---------- 共用元件：影片＋骨架回放（示範資料：沒有影片） ----------
  await R(async () => {
    const host = document.querySelector('#pp-host');
    const { createPosePlayer } = await import('./js/app/shared/pose-player.js');
    const frames = [];
    for (let i = 0; i < 90; i++) { const t = i / 30; const lm = Array.from({ length: 33 }, (_, j) => [320 + 40 * Math.sin(t * 3 + j), 60 + j * 8, 0, 0.9]); frames.push({ t, lm }); }
    window.__drawn = 0;
    window.__pl = createPosePlayer(host, { videoUrl: null, width: 640, height: 360, frames, slow: 1, draw: () => { window.__drawn++; } });
    window.__times = []; window.__pl.onTime((t, i) => window.__times.push([t, i]));
  });
  await page.waitForTimeout(300);
  await page.click('.pplayer [data-pp="next"]'); await page.click('.pplayer [data-pp="next"]');
  const st1 = await R(() => ({ t: window.__pl.time, i: window.__pl.frameIndex, drawn: window.__drawn }));
  await page.click('.pplayer [data-pp="prev"]');
  const st2 = await R(() => ({ i: window.__pl.frameIndex }));
  await page.selectOption('.pplayer-speed', '0.5');
  await page.click('.pplayer [data-pp="play"]');
  await page.waitForTimeout(700);
  const st3 = await R(() => ({ playing: window.__pl.playing, t: window.__pl.time, rate: window.__pl.rate, label: document.querySelector('.pplayer [data-pp="play"]').textContent }));
  await page.click('.pplayer [data-pp="play"]');
  await page.screenshot({ path: path.join(OUT, `poseplayer_${W}.png`) });
  const st4 = await R(() => { window.__pl.seek(2.0); const a = window.__pl.frameIndex; window.__pl.destroy(); return { a, gone: !document.querySelector('.pplayer') }; });
  check(`${tag} 回放：逐格 ±1、速度 0.5×、播放／暫停、seek、draw 疊圖、destroy`, st1.i === 2 && Math.abs(st1.t - 2 / 30) < 1e-6 && st1.drawn > 0 && st2.i === 1 && st3.playing && st3.rate === 0.5 && st3.t > 0.15 && st3.t < 0.5 && st3.label === '暫停' && st4.a === 60 && st4.gone, JSON.stringify({ st1, st2, st3, st4 }));
  check(`${tag} 回放與點選：沒有水平捲動`, (await overflow()) <= 0);

  check(`${tag} 沒有頁面錯誤`, errors.length === 0, errors.join(' | '));
  await browser.close();
}

(async () => {
  for (const [W, H] of VIEWPORTS) await run(W, H);
  log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
