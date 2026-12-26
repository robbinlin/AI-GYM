// 排球介面端對端測試（Playwright）。
// 用法：node tools/e2e_volleyball.cjs [輸出資料夾]
//   需要先啟動靜態伺服器：node tools/serve.mjs 8791 .（或設定 URL 環境變數）
//   預設跑 400×860 與 1280×900 兩種大小；VIEWPORTS="1280x900" 可只跑一種。
// 涵蓋：示範流程、各鏡頭預設的 3D 畫面不是空白、每種修正會改變結果且復原後完全相同、
// 匯出→匯入結果相同、用模擬相機的地標投影點校正（RMS < 1 px、疊圖線與真實投影重合）、左右點反時的警告、
// 沒有主控台錯誤、沒有水平捲動、離開再進入。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL0 = process.env.URL || 'http://localhost:8791/index.html';
const OUT = process.argv[2] || path.join(require('os').tmpdir(), 'e2e-volleyball');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });

const NOISE = [/GL Driver Message/i, /GPU stall/i, /XNNPACK/i, /WebGL: INVALID_/i, /Automatic fallback to software WebGL/i];
let failures = 0;
const log = (...a) => console.log(...a);
let coreWait = 0;
// 換運動：選擇器收合時按鈕看不到，先按「更換運動」（平台選擇器，docs/PLATFORM.md 3.3）
async function pickSport(page, id) {
  const b = page.locator(`[data-sport-btn="${id}"]`);
  if (!(await b.isVisible())) await page.click('#sport-picker-toggle');
  await b.click();
}
function check(name, ok, detail = '') {
  if (!ok) failures++;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}
// 檢查的是核心的行為（介面不該繞過去修）：失敗照樣算失敗，但另外標出來，交給核心修正
function checkCore(name, ok, detail = '') {
  if (!ok) coreWait++;
  return check(name, ok, detail);
}

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1, acceptDownloads: true, hasTouch: W < 1000 });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' && !NOISE.some(r => r.test(m.text()))) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  const tag = `${W}x${H}`;
  const shot = (n, full = true) => page.screenshot({ path: path.join(OUT, `${tag}-${n}.png`), fullPage: full });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const fp = () => page.evaluate(() => window.__motionlab.state.volleyball.results.fingerprint());
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('vb-busy'), null, { timeout: 60000 });
  const R = (fn, arg) => page.evaluate(fn, arg);
  log(`\n== ${tag} ==`);

  // ---------- 首頁 ----------
  await page.goto(`${URL0}?sport=volleyball`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${URL0}?sport=volleyball`);
  await page.waitForSelector('[data-sport-btn="volleyball"]', { state: 'attached' });   // 選擇器收合時按鈕在 DOM 裡但看不到
  check('首頁：排球已選取', await R(() => document.querySelector('[data-sport-btn="volleyball"]').getAttribute('aria-pressed') === 'true' || document.querySelector('[data-sport-btn="volleyball"]').classList.contains('on')));
  check('首頁：排球設定表單可見', await page.isVisible('#vb-settings'));
  check('首頁：沒有水平捲動', (await overflow()) <= 0, `${await overflow()} px`);

  // ---------- 片段上限（用 ffmpeg 產生 70 秒的測試影片；沒有 ffmpeg 就略過） ----------
  const longClip = path.join(OUT, 'long70.mp4');
  if (!fs.existsSync(longClip)) { try { require('child_process').execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10', '-t', '70', '-pix_fmt', 'yuv420p', longClip]); } catch { /* 沒有 ffmpeg */ } }
  if (fs.existsSync(longClip)) {
    await page.setInputFiles('#file-input', longClip);
    await page.waitForSelector('#vb-seg-card:not([hidden])');
    await page.waitForFunction(() => /秒/.test(document.querySelector('#vb-seg-msg').textContent), null, { timeout: 30000 });
    const first = await R(() => ({ t1: document.querySelector('#vb-seg-t1').textContent, next: document.querySelector('#vb-seg-next').disabled }));
    await R(() => { const v = document.querySelector('#vb-seg-video'); v.currentTime = 69; });
    await page.waitForTimeout(500);
    await page.click('#vb-seg-set1');
    const over = await R(() => ({ msg: document.querySelector('#vb-seg-msg').textContent, next: document.querySelector('#vb-seg-next').disabled, bad: document.querySelector('#vb-seg-bar i').classList.contains('bad') }));
    check('片段：預設不超過 60 秒', first.t1.startsWith('1:00') && !first.next, JSON.stringify(first));
    check('片段：超過 60 秒時說明並不能繼續', over.next && over.bad && /超過上限 60 秒/.test(over.msg), over.msg);
    check('片段：沒有水平捲動', (await overflow()) <= 0);
    await shot('segment-too-long', false);
    await page.click('#vb-seg-cancel');
    await page.waitForSelector('#view-home:not([hidden])');
  } else log('NOTE  沒有 ffmpeg：略過 60 秒上限的檢查');

  // ---------- 示範 ----------
  const t0 = Date.now();
  await page.click('#btn-demo');
  await page.waitForSelector('#view-vb:not([hidden])', { timeout: 60000 });
  await page.waitForFunction(() => window.__motionlab.state.volleyball?.results?.state?.res?.ok, null, { timeout: 60000 });
  log(`示範開啟 ${Date.now() - t0} ms`);
  await page.waitForTimeout(500);
  const sim = await R(() => ({
    notice: document.querySelector('#vb-notices').textContent.includes('模擬資料'),
    eyebrow: document.querySelector('#vb-eyebrow').textContent.includes('模擬資料'),
    videoBadge: !document.querySelector('#vb-video-badge').hidden && document.querySelector('#vb-video-badge').textContent.includes('模擬資料'),
    badge3d: !document.querySelector('#vb-3d-badge').hidden && document.querySelector('#vb-3d-badge').textContent.includes('模擬資料'),
  }));
  check('示範：各處標示「模擬資料」', sim.notice && sim.eyebrow && sim.videoBadge && sim.badge3d, JSON.stringify(sim));
  const base = await R(() => { const r = window.__motionlab.state.volleyball.results.state.res; return { events: r.events.length, rallies: r.rallies.length, players: r.stats.players.length }; });
  check('示範：有事件、回合與球員', base.events > 0 && base.rallies > 0 && base.players > 0, JSON.stringify(base));
  check('示範：事件時間軸有標記', (await page.$$('#vb-timeline .vb-tl-ev')).length === base.events);
  // 模擬的真值：回合數，以及每個回合都從發球開始（模擬器每個回合都有發球）
  const truthCmp = await R(() => {
    const s = window.__motionlab.state.volleyball.results.state, r = s.res, tr = s.session.truth;
    const first = r.rallies.map(ra => r.events.filter(e => e.rally === ra.index && e.type !== 'toss' && e.kind !== 'entry').sort((a, b) => a.t - b.t)[0]?.type || null);
    return { truth: tr.rallies.length, got: r.rallies.length, truthFirst: tr.rallies.map(ra => tr.contacts[ra.contacts[0]]?.type), first };
  });
  checkCore('示範：回合數和模擬真值相同', truthCmp.got === truthCmp.truth, JSON.stringify(truthCmp));
  checkCore('示範：每個回合都從發球開始（和模擬真值一樣）', truthCmp.truthFirst.every(t => t === 'serve') && truthCmp.first.length === truthCmp.truth && truthCmp.first.every(t => t === 'serve'), JSON.stringify(truthCmp.first));
  check('示範：沒有水平捲動', (await overflow()) <= 0, `${await overflow()} px`);
  const side = await R(() => { const a = document.querySelector('.vb-video-card').getBoundingClientRect(), b = document.querySelector('.vb-3d-card').getBoundingClientRect(); return { sideBySide: Math.abs(a.top - b.top) < 2 && b.left > a.right - 1 }; });
  check(W >= 1000 ? '版面：桌機影片與 3D 並排' : '版面：手機上下排列', side.sideBySide === (W >= 1000));
  await shot('demo');

  // 疊圖畫布不是空白
  const ovStd = await R(() => { const c = document.querySelector('#vb-overlay'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n / (d.length / 4); });
  check('疊圖：有畫出內容', ovStd > 0.005, `覆蓋 ${(ovStd * 100).toFixed(2)}%`);

  // 疊圖的腳點：在畫布上，校正相機投影的地面位置那一格要是該隊的顏色（像素級對位）
  const foot = await R(async () => {
    const { project } = await import('./js/sports/volleyball/calib.js');
    const s = window.__motionlab.state.volleyball.results.state, rp = s.replay, T = rp.times;
    let i = 0; while (i + 1 < T.length && T[i + 1] <= s.t + 1e-6) i++;
    const j = Math.min(T.length - 1, i + 1), a = T[j] > T[i] ? Math.max(0, Math.min(1, (s.t - T[i]) / (T[j] - T[i]))) : 0;
    const c = document.querySelector('#vb-overlay'), g = c.getContext('2d');
    const col = { A: [0xEE, 0x6C, 0x4D], B: [0x2F, 0xAF, 0xC0] };
    let n = 0, ok = 0;
    for (const p of rp.players) {
      let x = p.x[i], y = p.y[i]; if (!Number.isFinite(x)) continue;
      if (Number.isFinite(p.x[j])) { x += (p.x[j] - x) * a; y += (p.y[j] - y) * a; }
      const q = project(s.res.calib, [x, y, 0]); if (!q || q[0] < 2 || q[1] < 2 || q[0] > c.width - 2 || q[1] > c.height - 2) continue;
      n++;
      const d = g.getImageData(Math.round(q[0]), Math.round(q[1]), 1, 1).data, k = col[p.team];
      if (d[3] > 200 && Math.abs(d[0] - k[0]) + Math.abs(d[1] - k[1]) + Math.abs(d[2] - k[2]) < 60) ok++;
    }
    return { n, ok };
  });
  check('疊圖：球員腳點畫在校正相機投影的位置', foot.n > 3 && foot.ok >= 0.8 * foot.n, JSON.stringify(foot));
  // 時間軸：點事件 → 跳到該時間
  const ev0 = await R(() => window.__motionlab.state.volleyball.results.state.res.events[1] || window.__motionlab.state.volleyball.results.state.res.events[0]);
  await page.click(`#vb-timeline .vb-tl-ev[data-key="${ev0.key}"]`);
  const tAfter = await R(() => window.__motionlab.state.volleyball.results.state.t);
  check('時間軸：點事件會跳到該時間', Math.abs(tAfter - ev0.t) < 0.02, `${tAfter} vs ${ev0.t}`);

  // ---------- 3D 與鏡頭預設 ----------
  const hasGL = await R(() => !!window.__motionlab.state.volleyball.results.state.viewer);
  if (!hasGL) {
    log('NOTE  這次執行沒有 WebGL：3D 檢查略過');
    check('沒有 WebGL 時顯示說明', await page.isVisible('#vb-3d-msg'));
  } else {
    // 找一個有球的時間（跟球需要球）
    await R(() => { const s = window.__motionlab.state.volleyball.results.state; const b = s.replay.ball; for (let i = 0; i < b.x.length; i++) if (Number.isFinite(b.x[i])) { window.__motionlab.state.volleyball.results.seek(s.replay.times[i] + 0.5); break; } });
    const pdb = await R(() => { const c = document.querySelector('#vb-3d canvas'); const g = c.getContext('webgl2') || c.getContext('webgl'); return g?.getContextAttributes()?.preserveDrawingBuffer; });
    check('3D：一般使用不開 preserveDrawingBuffer', pdb === false, String(pdb));
    const hashes = {};
    for (const p of ['orbit', 'top', 'end', 'side', 'follow', 'camera']) {
      await page.click(`#vb-presets [data-preset="${p}"]`);
      await page.waitForTimeout(700);
      const r = await R(async () => {
        // 渲染器沒有 preserveDrawingBuffer：在同一個工作裡重畫並讀出
        const img = new Image(); img.src = window.__motionlab.state.volleyball.results.state.viewer.snapshot(); await img.decode();
        const k = document.createElement('canvas'); k.width = 96; k.height = 64; const g = k.getContext('2d'); g.drawImage(img, 0, 0, 96, 64);
        const d = g.getImageData(0, 0, 96, 64).data; let s = 0, s2 = 0, n = 0, hsh = 0;
        for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; s += l; s2 += l * l; n++; hsh = (hsh * 31 + (l >> 4)) >>> 0; }
        const m = s / n; return { std: Math.sqrt(Math.max(0, s2 / n - m * m)), hsh, preset: window.__motionlab.state.volleyball.results.state.viewer.info().preset };
      });
      hashes[p] = r.hsh;
      check(`3D 預設「${p}」：畫面不是空白`, r.std > 6 && r.preset === p, `std ${r.std.toFixed(1)}`);
      await page.locator('.vb-3d-card').screenshot({ path: path.join(OUT, `${tag}-3d-${p}.png`) });
    }
    check('3D：各預設的畫面彼此不同', new Set(Object.values(hashes)).size === 6, JSON.stringify(hashes));
    // 原機位：3D 的投影要和校正相機的投影一致（依畫布等比縮放、置中）
    const camErr = await R(async () => {
      const { project } = await import('./js/sports/volleyball/calib.js');
      const s = window.__motionlab.state.volleyball.results.state, cam = s.res.calib, v = s.viewer;
      const host = document.querySelector('#vb-3d'), hw = host.clientWidth, hh = host.clientHeight;
      const k = Math.min(hw / cam.width, hh / cam.height), ox = (hw - cam.width * k) / 2, oy = (hh - cam.height * k) / 2;
      let worst = 0;
      for (const X of [[-9, -4.5, 0], [-9, 4.5, 0], [9, -4.5, 0], [9, 4.5, 0], [0, 4.5, 2.43], [-3, 0, 0]]) {
        const q = project(cam, X); if (!q) continue;
        const a = v.projectToCanvas(...X), b = [ox + q[0] * k, oy + q[1] * k];
        worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
      }
      return worst;
    });
    check('3D 原機位：和校正相機的投影一致', camErr < 1.5, `最大差 ${camErr.toFixed(2)} px`);
    // 從 3D 畫面點選球員
    await page.click('#vb-presets [data-preset="top"]');
    await page.waitForTimeout(500);
    const target = await R(() => {
      const s = window.__motionlab.state.volleyball.results.state, i = s.replay.times.findIndex(t => t >= s.t - 1e-6);
      const p = s.replay.players.find(p => Number.isFinite(p.x[i]));
      const [x, y] = s.viewer.projectToCanvas(p.x[i], p.y[i], 0.9); const r = document.querySelector('#vb-3d').getBoundingClientRect();
      return { id: p.id, x: r.left + x, y: r.top + y };
    });
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(200);
    check('3D：點球員會選取他', await R(() => window.__motionlab.state.volleyball.results.state.sel) === target.id, `目標 #${target.id}`);
  }
  // 從疊圖點選球員
  await R(() => window.__motionlab.state.volleyball.results.select(null));
  await page.locator('#vb-overlay').scrollIntoViewIfNeeded();
  const hit = await R(() => { const s = window.__motionlab.state.volleyball.results.state, h = s.hits.find(h => h.id != null); const c = document.querySelector('#vb-overlay'), r = c.getBoundingClientRect(); return h && { id: h.id, x: r.left + h.foot[0] / c.width * r.width, y: r.top + (h.foot[1] - 2) / c.height * r.height }; });
  if (check('疊圖：有可點選的球員', !!hit)) {
    await page.mouse.click(hit.x, hit.y);
    await page.waitForTimeout(200);
    check('疊圖：點球員會選取他', await R(() => window.__motionlab.state.volleyball.results.state.sel) === hit.id);
  }

  // ---------- 核心少見的情況：空值、負值、未完回合、球回到畫面、被剪掉的追蹤 ----------
  {
    const RS = (fn, arg) => R(fn, arg);
    const before = await RS(() => {
      const s = window.__motionlab.state.volleyball.results.state, r = s.res;
      return { touches: r.events.length, tl: document.querySelectorAll('#vb-timeline .vb-tl-ev').length, rows: document.querySelectorAll('#vb-events-table tbody tr').length };
    });
    const info = await RS(async () => {
      const { analyzeVolleyball } = await import('./js/sports/volleyball/session.js');
      const vb = window.__motionlab.state.volleyball, s = vb.results.state, ss = s.session;
      const r = analyzeVolleyball(ss.raw, ss.cam || { points: ss.calibPoints }, s.history.opts);
      // 1) 最後一個回合：片段結束時還在進行（核心若給了得分方，介面也不能算分）
      const last = r.rallies[r.rallies.length - 1]; last.endReason = 'clip_end'; last.winner = 'A';
      const scoreTruth = { A: r.rallies.filter(x => x !== last && x.winner === 'A').length, B: r.rallies.filter(x => x !== last && x.winner === 'B').length };
      // 2) 球回到畫面（entry）不是觸球
      const e0 = r.events[0];
      r.events.push({ ...e0, key: 'entry-test', kind: 'entry', type: 'entry', t: e0.t + 0.2 });
      // 3) 空值與負值
      r.events[1].p = [r.events[1].p[0], r.events[1].p[1], null];
      r.events[2].p = [r.events[2].p[0], r.events[2].p[1], -0.4];
      const b = r.stats.ball;
      if (b.serves[0]) b.serves[0].speed = null;
      b.setApex.push({ key: 'neg', t: e0.t, team: 'A', player: null, apex: -1.2, confidence: 'high' });
      b.netCrossings.push({ t: e0.t + 0.1, toward: 'B', clearance: -0.3, confidence: 'high' });
      b.netCrossings.push({ t: e0.t + 0.15, toward: 'B', clearance: null, confidence: 'medium' });
      const p0 = r.stats.players[0]; p0.distance = null; p0.contactHeightMean = -0.2;
      // 4) 沒顯示的追蹤：太短；顯示中的追蹤：中間一段被剪掉（洞裡不畫）
      const hidden = r.tracks.find(t => !t.visible) || r.tracks[r.tracks.length - 1];
      hidden.visible = false; hidden.short = true; hidden.offCourt = false; hidden.extra = false; hidden.hidden = false;
      const vis = r.tracks.find(t => t.visible && t.n > 20);
      const tm = vis.t[Math.floor(vis.n / 2)];
      vis.holes = [...(vis.holes || []), [tm - 0.8, tm + 0.8]];
      vb.results.showResult(r);
      vb.results.seek(tm);
      return { scoreTruth, hiddenId: hidden.id, visId: vis.id, tm };
    });
    await page.waitForTimeout(300);
    const got = await RS(({ hiddenId, visId, tm }) => {
      const vb = window.__motionlab.state.volleyball, s = vb.results.state;
      const tag = (k) => [...document.querySelectorAll('#vb-tags .tn-tag')].find(x => x.firstChild.textContent === k)?.querySelector('i')?.textContent || null;
      const cellTexts = (sel) => [...document.querySelectorAll(sel)].map(td => td.textContent);
      const evRows = [...document.querySelectorAll('#vb-events-table tbody tr')];
      const heightCol = evRows.map(tr => tr.children[5].textContent);
      const ballRows = [...document.querySelectorAll('#vb-ball-table tbody tr')];
      const negInBall = ballRows.some(tr => /−\d/.test(tr.children[4].textContent));
      const nullRowsGrey = ballRows.filter(tr => tr.children[4].textContent === '—').every(tr => tr.classList.contains('low')) && ballRows.some(tr => tr.children[4].textContent === '—');
      const pRow = document.querySelector('#vb-players-table tbody tr');
      const i = s.replay.times.findIndex(t => t >= tm);
      const rp = s.replay.players.find(p => p.id === visId);
      const rallies = [...document.querySelectorAll('#vb-timeline .vb-tl-rally')];
      const hiddenLi = [...document.querySelectorAll('.vb-hidden li')].find(li => li.querySelector(`[data-restore="${hiddenId}"]`));
      return {
        touchesTag: tag('觸球'), score: tag('得分 A : B'), open: tag('未完'),
        tl: document.querySelectorAll('#vb-timeline .vb-tl-ev').length, rows: evRows.length, entryRow: !!document.querySelector('#vb-events-table tr[data-key="entry-test"]'), entryMark: !!document.querySelector('#vb-timeline [data-key="entry-test"]'),
        lastRally: rallies[rallies.length - 1]?.textContent || '', heights: heightCol.slice(0, 3), greyNullHeight: evRows[1]?.classList.contains('low') && evRows[2]?.classList.contains('low'),
        negInBall, nullRowsGrey, tileText: document.querySelector('#vb-ball .tiles').textContent,
        pRowLow: pRow?.classList.contains('low'), pCells: pRow ? [pRow.children[2].textContent, pRow.children[11].textContent] : null,
        holeNaN: rp ? Number.isNaN(rp.x[i]) : null, ovHasVis: s.hits.some(h => h.id === visId), view3d: s.viewer ? s.viewer.info().visiblePlayers : null, replayVisible: s.replay.players.filter(p => Number.isFinite(p.x[i])).length,
        hiddenReason: hiddenLi?.textContent || '',
        allHiddenHaveReason: [...document.querySelectorAll('.vb-hidden li .why')].every(x => x.textContent.length > 3),
      };
    }, info);
    const tdn = before.touches;
    check('未完回合：標示「未完」、不算得分方', got.open === '1 回合' && got.score === `${info.scoreTruth.A} : ${info.scoreTruth.B}` && /未完/.test(got.lastRally) && !/得分/.test(got.lastRally), JSON.stringify({ open: got.open, score: got.score, last: got.lastRally }));
    check('球回到畫面（entry）：不出現在時間軸、事件表、觸球數', got.tl === tdn && got.rows === tdn && got.touchesTag === String(tdn) && !got.entryRow && !got.entryMark, JSON.stringify({ tl: got.tl, rows: got.rows, tag: got.touchesTag, tdn }));
    check('空值：觸球高度 null 或負的顯示「—」並變灰', got.heights[1] === '—' && got.heights[2] === '—' && got.greyNullHeight, JSON.stringify(got.heights));
    check('空值：球速與高度表不印負數、量不到的列變灰並註明不列入平均', !got.negInBall && got.nullRowsGrey && /量不到/.test(got.tileText), got.tileText.slice(0, 120));
    check('空值：球員表的 null 與負值顯示「—」並變灰', got.pRowLow && got.pCells[0] === '—' && got.pCells[1] === '—', JSON.stringify(got.pCells));
    check('被剪掉的追蹤：洞裡不畫（重播、疊圖、3D）', got.holeNaN === true && !got.ovHasVis && (got.view3d == null || got.view3d === got.replayVisible), JSON.stringify({ holeNaN: got.holeNaN, ov: got.ovHasVis, v3d: got.view3d, rv: got.replayVisible }));
    check('沒顯示的追蹤：每個都有原因（太短）', /出現時間太短/.test(got.hiddenReason) && got.allHiddenHaveReason, got.hiddenReason.slice(0, 80));
    await shot('rare-cases', false);
    await R(() => { const d = document.querySelector('.vb-hidden'); if (d) d.open = true; });
    for (const [n, sel] of [['timeline', '#vb-timeline'], ['events', '#vb-events'], ['ball', '#vb-ball'], ['players', '#vb-players']]) await page.locator(sel).screenshot({ path: path.join(OUT, `${tag}-rare-${n}.png`) });
    // 還原成真正的結果
    await RS(() => { const s = window.__motionlab.state.volleyball.results.state; window.__motionlab.state.volleyball.results.showResult(s.cache.get(JSON.stringify(s.history.opts))); });
    check('還原後和原本相同', (await RS(() => document.querySelectorAll('#vb-events-table tbody tr').length)) === before.rows);
  }

  // ---------- 寬表格：右邊還有欄位時邊緣淡出，捲到底時消失（真的觸控捲動） ----------
  {
    const cue = () => R(() => [...document.querySelectorAll('.vb-scroll')].map(w => ({ id: w.querySelector('table')?.id, over: w.scrollWidth - w.clientWidth, sl: w.scrollLeft, right: w.classList.contains('more-right'), left: w.classList.contains('more-left'), mask: getComputedStyle(w).webkitMaskImage || getComputedStyle(w).maskImage })));
    const c0 = await cue();
    check('寬表格：有隱藏欄位的才有右邊淡出', c0.length >= 3 && c0.every(w => w.right === (w.over > 2)), JSON.stringify(c0.map(w => [w.id, w.over, w.right])));
    const wide = c0.find(w => w.id === 'vb-events-table' && w.over > 2);
    if (W < 1000) check('手機：事件表比螢幕寬（需要捲動提示）', !!wide, JSON.stringify(c0.map(w => [w.id, w.over])));
    if (wide) {
      await page.locator('#vb-events-table').scrollIntoViewIfNeeded();
      const box = await page.locator('#vb-events .vb-scroll').boundingBox();
      const cdp = await page.context().newCDPSession(page);
      // 真的觸控事件（touchStart → 多次 touchMove → touchEnd），由瀏覽器自己捲動；桌機用滑鼠滾輪的水平捲動
      const x0 = Math.round(box.x + box.width * 0.85), y0 = Math.round(box.y + 20);
      for (let k = 0; k < 8; k++) {
        if (W < 1000) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
          for (let j = 1; j <= 10; j++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 - j * 25, y: y0 }] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else { await page.mouse.move(x0, y0); await page.mouse.wheel(250, 0); }
        await page.waitForTimeout(250);
        const now = (await cue()).find(w => w.id === 'vb-events-table');
        if (!now.right) break;
      }
      await page.waitForTimeout(150);
      const c1 = (await cue()).find(w => w.id === 'vb-events-table');
      check(`寬表格：${W < 1000 ? '觸控' : '滑鼠'}捲到最右邊 → 右邊淡出消失、左邊出現`, c1.sl > 0 && !c1.right && c1.left, JSON.stringify(c1));
      await cdp.detach();
      await R(() => { const w = document.querySelector('#vb-events .vb-scroll'); w.scrollLeft = 0; });
    }
  }

  // ---------- 修正與復原 ----------
  const clearCache = () => R(() => window.__motionlab.state.volleyball.results.state.cache.clear());
  async function correction(name, act) {
    const before = await fp();
    const ok = await act();
    await idle();
    const after = await fp();
    const changed = ok !== false && after !== before;
    await clearCache();                       // 復原也要真的重算，不靠快取
    await page.click('#vb-undo');
    await idle();
    const back = await fp();
    check(`修正「${name}」：改變結果`, changed);
    check(`修正「${name}」：復原後完全相同`, back === before, back === before ? '' : `長度 ${back.length} vs ${before.length}`);
  }
  const selectFirst = async (filter = '') => {
    const id = await R((f) => { const s = window.__motionlab.state.volleyball.results.state; const p = s.res.stats.players.find(p => !f || p.team === f) || s.res.stats.players[0]; return p.id; }, filter);
    await page.click(`#vb-players-table tr[data-id="${id}"] td.name`);
    await page.waitForSelector('#vb-hide');
    return id;
  };
  await correction('隱藏追蹤', async () => { await selectFirst(); await page.click('#vb-hide'); });
  await correction('顯示被排除的追蹤', async () => {
    const b = await page.$('[data-restore]'); if (!b) return false;
    await page.click('#vb-players details.vb-hidden summary'); await b.click();
  });
  await correction('合併兩段追蹤', async () => {
    await selectFirst('A');
    const v = await R(() => [...document.querySelectorAll('#vb-merge-target option')].map(o => o.value).filter(Boolean)[0]);
    await page.selectOption('#vb-merge-target', v); await page.click('#vb-merge');
  });
  await correction('換隊', async () => {
    const id = await selectFirst();
    const team = await R((id) => window.__motionlab.state.volleyball.results.state.res.tracks.find(t => t.id === id).team, id);
    await page.click(`#vb-edit [data-team="${team === 'A' ? 'B' : 'A'}"]`);
  });
  const longName = '背號 12 號・非常長的名字用來測試版面會不會被撐開ABCDEFGHIJ';
  await correction('改名（長名稱）', async () => {
    await selectFirst(); await page.fill('#vb-name', longName); await page.click('#vb-rename');
    await idle();
    check('長名稱：沒有水平捲動', (await overflow()) <= 0, `${await overflow()} px`);
  });
  await correction('改事件類型', async () => {
    const k = await R(() => window.__motionlab.state.volleyball.results.state.res.events.find(e => e.type === 'set' || e.type === 'attack' || e.type === 'reception')?.key);
    const cur = await page.$eval(`#vb-events-table select[data-key="${k}"]`, s => s.value);
    await page.selectOption(`#vb-events-table select[data-key="${k}"]`, cur === 'dig' ? 'set' : 'dig');
  });
  await correction('刪除觸球', async () => {
    const k = await R(() => window.__motionlab.state.volleyball.results.state.res.events[2].key);
    await page.click(`#vb-events-table [data-del="${k}"]`);
  });
  await correction('在目前時間新增觸球', async () => {
    await R(() => { const s = window.__motionlab.state.volleyball.results.state, e = s.res.events; window.__motionlab.state.volleyball.results.seek((e[0].t + e[1].t) / 2); });
    await page.click('#vb-add-contact');
  });
  await correction('點球的位置', async () => {
    await R(() => { const s = window.__motionlab.state.volleyball.results.state, e = s.res.events; window.__motionlab.state.volleyball.results.seek(e[1].t + 0.3); });
    await page.click('#vb-ball-tool');
    const p = await R(() => { const s = window.__motionlab.state.volleyball.results.state, i = s.replay.times.findIndex(t => t >= s.t - 1e-6); const c = document.querySelector('#vb-overlay'), r = c.getBoundingClientRect(); const u = Number.isFinite(s.ov.bu[i]) ? s.ov.bu[i] + 6 : c.width / 2, v = Number.isFinite(s.ov.bv[i]) ? s.ov.bv[i] - 4 : c.height / 3; return { x: r.left + u / c.width * r.width, y: r.top + v / c.height * r.height }; });
    await page.mouse.click(p.x, p.y);
    await idle();
    const n = await R(() => (window.__motionlab.state.volleyball.results.state.history.opts.ballPoints || []).length);
    await page.click('#vb-ball-tool');
    return n === 1;
  });
  await correction('設定回合結束', async () => {
    await R(() => { const s = window.__motionlab.state.volleyball.results.state, e = s.res.events; window.__motionlab.state.volleyball.results.seek(e[3].t + 0.4); });
    await page.selectOption('#vb-end-winner', 'A');
    await page.click('#vb-rally-end');
  });
  // 清除回合結束：先設定，再用清單的「取消」清掉，結果要回到設定前
  {
    const before = await fp();
    await R(() => { const s = window.__motionlab.state.volleyball.results.state, e = s.res.events; window.__motionlab.state.volleyball.results.seek(e[3].t + 0.4); });
    await page.click('#vb-rally-end'); await idle();
    const mid = await fp();
    await clearCache();
    await page.click('#vb-edit .vb-manual button.ghost'); await idle();
    check('修正「清除回合結束」：設定後改變、清除後回到原樣', mid !== before && (await fp()) === before);
    await page.click('#vb-undo'); await idle(); await page.click('#vb-undo'); await idle();
    check('修正「清除回合結束」：兩次復原回到原樣', (await fp()) === before);
  }
  // 重做
  {
    const before = await fp();
    await selectFirst(); await page.click('#vb-hide'); await idle();
    const after = await fp();
    await page.click('#vb-undo'); await idle();
    await clearCache();
    await page.click('#vb-redo'); await idle();
    check('重做：回到修正後的結果', (await fp()) === after && after !== before);
    await page.click('#vb-undo'); await idle();
  }
  await shot('edited');

  // ---------- 匯出／匯入 ----------
  await selectFirst(); await page.fill('#vb-name', '7 號'); await page.click('#vb-rename'); await idle();
  const k2 = await R(() => window.__motionlab.state.volleyball.results.state.res.events[1].key);
  await page.selectOption(`#vb-events-table select[data-key="${k2}"]`, 'dig'); await idle();
  const fpExport = await fp();
  const optsExport = await R(() => JSON.stringify(window.__motionlab.state.volleyball.results.state.history.opts));
  const names = {};
  const dl = async (sel, ext) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click(sel)]); names[sel] = d.suggestedFilename(); const f = path.join(OUT, `${tag}-${sel.slice(4)}.${ext}`); await d.saveAs(f); return f; };
  const jsonFile = await dl('#vb-dl-json', 'json');
  const posFile = await dl('#vb-dl-pos', 'csv');
  const evFile = await dl('#vb-dl-ev', 'csv');
  check('匯出：檔名各自不同且副檔名正確', /\.json$/.test(names['#vb-dl-json']) && /\.csv$/.test(names['#vb-dl-pos']) && /\.csv$/.test(names['#vb-dl-ev']) && names['#vb-dl-pos'] !== names['#vb-dl-ev'], JSON.stringify(names));
  const exp = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  check('匯出 JSON：包含 raw、校正點、opts、版本', !!(exp.raw?.frames?.length && exp.calib?.points?.length && exp.opts && exp.appVersion), Object.keys(exp).join(','));
  const posRows = fs.readFileSync(posFile, 'utf8').trim().split('\n');
  const evRows = fs.readFileSync(evFile, 'utf8').trim().split('\n');
  const counts = await R(() => { const s = window.__motionlab.state.volleyball.results.state; return { frames: s.replay.times.length, events: s.res.events.length }; });
  check('匯出 CSV：逐格位置每格一列', posRows.length === counts.frames + 1, `${posRows.length - 1} 列 / ${counts.frames} 格`);
  check('匯出 CSV：事件表每個事件一列', evRows.length === counts.events + 1, `${evRows.length - 1} 列 / ${counts.events} 個`);
  await page.setInputFiles('#vb-import2', jsonFile);
  await page.waitForFunction(() => window.__motionlab.state.volleyball.results.state.session?.source?.includes('.json'), null, { timeout: 60000 });
  await idle();
  check('匯入：結果和匯出前完全相同', (await fp()) === fpExport);
  check('匯入：修正（opts）一併還原', (await R(() => JSON.stringify(window.__motionlab.state.volleyball.results.state.history.opts))) === optsExport);
  check('匯入：沒有影片也能開啟、仍標示模擬資料', await R(() => document.querySelector('#vb-notices').textContent.includes('模擬資料') && !!document.querySelector('#vb-overlay')));
  // 匯入的分析可以繼續修正
  await correction('匯入後隱藏追蹤', async () => { await selectFirst(); await page.click('#vb-hide'); });

  // 匯入：沒有觸球的結果（刪掉所有事件之外的方式：把所有觸球都標成刪除）
  {
    const zero = JSON.parse(JSON.stringify(exp));
    zero.raw.frames.forEach(f => { f.balls = []; });
    zero.opts = {};
    const f = path.join(OUT, `${tag}-zero.json`); fs.writeFileSync(f, JSON.stringify(zero));
    await page.setInputFiles('#vb-import2', f);
    await page.waitForFunction(() => window.__motionlab.state.volleyball.results.state.session?.source?.includes('zero'), null, { timeout: 60000 });
    const z = await R(() => ({ ev: window.__motionlab.state.volleyball.results.state.res.events.length, notice: document.querySelector('#vb-notices').textContent.includes('沒有找到觸球'), tl: !!document.querySelector('#vb-timeline .vb-tl-empty') }));
    check('零事件：顯示空狀態說明', z.ev === 0 && z.notice && z.tl, JSON.stringify(z));
    check('零事件：沒有水平捲動', (await overflow()) <= 0);
    await shot('zero-events', false);
  }
  // 匯入：壞掉的檔案
  {
    const f = path.join(OUT, `${tag}-bad.json`); fs.writeFileSync(f, '{"kind":"something-else"}');
    await page.setInputFiles('#vb-import2', f);
    await page.waitForSelector('#view-home:not([hidden])', { timeout: 10000 }).catch(() => {});
    const msg = await R(() => document.querySelector('#home-error')?.textContent || '');
    check('匯入壞檔：回到首頁並說明', await page.isVisible('#view-home') && await page.isVisible('#home-error') && msg.length > 4, msg);
  }

  // ---------- 練習校正（用模擬相機的地標投影點） ----------
  // 疊圖線的獨立真值：直接用核心的場線 3D 座標（加上網柱）和真實相機投影，不經過介面的 projectCourt
  const installLineErr = () => page.evaluate(() => {
    window.__vbLineErr = async (lines, cam, nh) => {
      const { project } = await import('./js/sports/volleyball/calib.js');
      const { courtLines, HALF_WID } = await import('./js/sports/volleyball/court.js');
      const segs = [...courtLines(nh), { a: [0, -HALF_WID - 1, 0], b: [0, -HALF_WID - 1, nh] }, { a: [0, HALF_WID + 1, 0], b: [0, HALF_WID + 1, nh] }];
      const truth = segs.map(s => [project(cam, s.a), project(cam, s.b)]).filter(q => q[0] && q[1]);
      const d = (l, q) => Math.max(Math.hypot(l.a[0] - q[0][0], l.a[1] - q[0][1]), Math.hypot(l.b[0] - q[1][0], l.b[1] - q[1][1]));
      if (truth.length !== lines.length) return Infinity;
      let worst = 0;
      for (const q of truth) worst = Math.max(worst, Math.min(...lines.map(l => d(l, q))));
      for (const l of lines) worst = Math.max(worst, Math.min(...truth.map(q => d(l, q))));
      return worst;
    };
  });
  await installLineErr();
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.volleyball?.results?.state?.res?.ok, null, { timeout: 60000 });
  async function practice(mirror) {
    await page.click('#vb-practice');
    await page.waitForSelector('#vb-calib-card:not([hidden]) .vb-lm');
    const truth = await R(async () => {
      const { project } = await import('./js/sports/volleyball/calib.js');
      const { landmarks } = await import('./js/sports/volleyball/court.js');
      const d = window.__motionlab.state.volleyball.practice.demo;
      const cam = d.truth.camera;
      return landmarks(d.truth.netHeight).map(l => ({ id: l.id, p: project(cam, l.p) })).filter(x => x.p && x.p[0] >= 0 && x.p[1] >= 0 && x.p[0] <= cam.width && x.p[1] <= cam.height);
    });
    // mirror：使用者把左右（±）想反了，照反的標籤一直點，直到介面說「已經自動對調」為止；
    // 之後照示意圖（已改正的標籤）把剩下的點完。回傳 { n, fixedAt }。
    let fixedAt = 0, k = 0;
    const placedIds = async () => R(() => window.__motionlab.state.volleyball.calibUI.getState().points.map(q => q.id));
    for (const { id, p } of truth) {
      k++;
      const flipped = mirror && !fixedAt;
      const target = flipped ? id.replace(/[+-]$/, s => (s === '+' ? '-' : '+')) : id;
      if (!flipped && (await placedIds()).includes(id)) continue;
      await page.click(`.vb-lm[data-lm="${target}"]`);
      const [x, y] = await R(([u, v]) => window.__motionlab.state.volleyball.calibUI.imageToClient(u, v), p);
      await page.mouse.click(x, y);
      if (mirror && !fixedAt && await R(() => !!window.__motionlab.state.volleyball.calibUI.getState().autoFix)) {
        fixedAt = k;
        mirrorAtFix = await mirState();
        await shot('calib-mirrored');
      }
    }
    await page.waitForTimeout(200);
    return { n: truth.length, fixedAt };
  }
  let mirrorAtFix = null;
  const mirState = async () => R(async () => {
    const { project } = await import('./js/sports/volleyball/calib.js');
    const { landmarks } = await import('./js/sports/volleyball/court.js');
    const vb = window.__motionlab.state.volleyball, s = vb.calibUI.getState(), d = vb.practice.demo;
    const lm = new Map(landmarks(d.truth.netHeight).map(l => [l.id, l.p]));
    // 每個存下來的點，標籤對應的真實投影要和點的位置相同（標籤已被改正）
    let worstLabel = 0;
    for (const q of s.points) { const t = project(d.truth.camera, lm.get(q.id)); worstLabel = Math.max(worstLabel, t ? Math.hypot(t[0] - q.u, t[1] - q.v) : 1e9); }
    const placed = [...document.querySelectorAll('.vb-lm.placed')].map(b => b.dataset.lm).sort();
    return { level: s.assessment.level, relabeled: s.relabeled || null, autoFix: s.autoFix || '', rms: s.assessment.cam?.rmsPx, worstLabel, n: s.points.length, placedOk: JSON.stringify(placed) === JSON.stringify(s.points.map(q => q.id).sort()), text: document.querySelector('.vb-verdict').textContent, goDisabled: document.querySelector('#vb-calib-go').disabled };
  });
  // 1) 左右點反：核心自動改正標籤 → 判定可用、說明已對調、點的標籤改回真實、可以開始分析
  const pm = await practice(true);
  const mir = mirrorAtFix || {};
  check('校正：左右點反 → 自動對調、說明已對調、標籤改正、可以開始分析', pm.fixedAt > 0 && (mir.level === 'good' || mir.level === 'ok') && mir.relabeled === 'mirrorY' && /自動幫你左右對調/.test(mir.text) && mir.worstLabel < 1 && mir.placedOk && mir.goDisabled === false,
    `第 ${pm.fixedAt} 點時自動對調 ${JSON.stringify({ ...mir, text: (mir.text || '').slice(0, 50), autoFix: (mir.autoFix || '').slice(0, 30) })}`);
  const mirEnd = await mirState();
  check('校正：自動對調後照示意圖補完 → 全部標籤正確、RMS < 1 px', mirEnd.n === pm.n && mirEnd.worstLabel < 1 && mirEnd.rms < 1 && mirEnd.level === 'good' && mirEnd.goDisabled === false, JSON.stringify({ ...mirEnd, text: mirEnd.text.slice(0, 40) }));
  await page.click('#vb-calib-swap');
  await page.waitForTimeout(200);
  const sw = await mirState();
  check('校正：自動對調後再手動「左右對調」→ 說明會改回去、點維持正確', /自動改回原來的左右/.test(sw.text) && sw.worstLabel < 1 && sw.rms < 1 && sw.goDisabled === false, JSON.stringify({ ...sw, text: sw.text.slice(0, 50) }));
  await page.click('#vb-calib-back');
  await page.waitForFunction(() => window.__motionlab.state.volleyball.results.state.res?.ok, null, { timeout: 60000 });
  // 2) 正確點
  const nOk = (await practice(false)).n;
  const cal = await R(async () => {
    const vb = window.__motionlab.state.volleyball, s = vb.calibUI.getState(), d = vb.practice.demo;
    const worst = await window.__vbLineErr(vb.calibUI.lines, d.truth.camera, d.truth.netHeight);
    const cam = s.assessment.cam, tc = d.truth.camera;
    return { level: s.assessment.level, rms: cam.rmsPx, worst, n: vb.calibUI.lines.length, dC: Math.hypot(cam.C[0] - tc.C[0], cam.C[1] - tc.C[1], cam.C[2] - tc.C[2]), dF: Math.abs(cam.f - tc.f) / tc.f };
  });
  check('校正：點在地標投影位置 → 還原相機（RMS < 1 px）', cal.rms < 1 && cal.level === 'good', `${nOk} 點 RMS ${cal.rms.toExponential(2)} px，位置差 ${cal.dC.toFixed(4)} m，焦距差 ${(cal.dF * 100).toFixed(3)}%`);
  check('校正：疊圖線和真實投影重合', cal.worst < 1, `${cal.n} 條線，最大差 ${cal.worst.toFixed(3)} px`);
  await shot('calib-good');
  await page.click('#vb-calib-go');
  await page.waitForFunction(() => window.__motionlab.state.volleyball.results.state.session?.practice, null, { timeout: 60000 });
  const pr = await R(async () => {
    const s = window.__motionlab.state.volleyball.results.state;
    const worst = await window.__vbLineErr(s.ov.lines, s.session.truth.camera, s.session.netHeight);
    return { ok: s.session.practice.ok, worst, notice: document.querySelector('#vb-notices').textContent.includes('練習校正的結果') };
  });
  check('練習校正：結果頁說明並用新校正重算（疊圖線與真實重合）', pr.ok && pr.notice && pr.worst < 1, JSON.stringify(pr));

  // ---------- 大小改變、離開再進入 ----------
  await page.setViewportSize({ width: H > W ? 860 : 700, height: H > W ? 400 : 900 });
  await page.waitForTimeout(600);
  check('大小改變後：沒有水平捲動', (await overflow()) <= 0, `${await overflow()} px`);
  await page.setViewportSize({ width: W, height: H });
  await page.waitForTimeout(400);
  const glBefore = await R(() => document.querySelectorAll('#vb-3d canvas').length);
  await page.click('#btn-home');
  await pickSport(page, 'tennis');
  await page.waitForTimeout(300);
  const left = await R(() => ({ viewer: window.__motionlab.state.volleyball.results.state.viewer, canvases: document.querySelectorAll('#vb-3d canvas').length, res: window.__motionlab.state.volleyball.results.state.res }));
  check('離開排球：釋放 3D 與結果', left.viewer === null && left.canvases === 0 && left.res === null, JSON.stringify({ glBefore, ...left, viewer: !!left.viewer, res: !!left.res }));
  await pickSport(page, 'volleyball');
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.volleyball?.results?.state?.res?.ok, null, { timeout: 60000 });
  await page.waitForTimeout(300);
  check('再次進入：示範正常、只有一個 3D 畫布', await R(() => document.querySelectorAll('#vb-3d canvas').length) === (hasGL ? 1 : 0));

  // ---------- 運科規格 A.3、B.4：事件軸、播放標註、接發評分（教練／練習）、外部負荷、總結卡 ----------
  await scienceChecks(page, { R, check, idle, overflow, shot, W });

  check('沒有主控台錯誤或未處理的例外', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
}


async function scienceChecks(page, { R, check, idle, overflow, shot, W }) {
  const RS = 'window.__motionlab.state.volleyball.results';
  const edits = async (fn) => { await fn(); await page.waitForTimeout(80); await idle(); await page.waitForTimeout(80); };
  // 事件軸：上方固定的草稿說明；目前回合的事件；未確認的標「建議」；信心低的虛線；點了跳過去、目前事件高亮
  const ax0 = await R(() => ({ draft: document.querySelector('#vb-axis-draft')?.textContent || '', chips: [...document.querySelectorAll('#vb-axis-chips .chip')].map(c => ({ key: c.dataset.key, sug: !!c.querySelector('.matchov-suggest'), conf: c.dataset.conf, dashed: getComputedStyle(c).borderTopStyle === 'dashed' })) }));
  const evR0 = await R(() => { const s = window.__motionlab.state.volleyball.results.state; return s.res.events.filter(e => e.rally === 0 && e.kind !== 'entry' && e.type !== 'entry').length; });
  check('事件軸：上方固定一行「自動結果是草稿，請先修正」', /自動結果是草稿，請先修正/.test(ax0.draft), ax0.draft.slice(0, 30));
  check('事件軸：第 1 回合的每個事件一顆、未確認都標「建議」、信心低的虛線框', ax0.chips.length === evR0 && ax0.chips.every(c => c.sug) && ax0.chips.every(c => (c.conf === 'low') === c.dashed), JSON.stringify(ax0.chips));
  const k2 = ax0.chips[Math.min(1, ax0.chips.length - 1)]?.key;
  await page.click(`#vb-axis-chips .chip[data-key="${k2}"]`);
  await page.waitForTimeout(200);
  const ax1 = await R((k) => ({ t: window.__motionlab.state.volleyball.results.state.t, et: window.__motionlab.state.volleyball.results.state.res.events.find(e => String(e.key) === k)?.t, cur: document.querySelector('#vb-axis-chips .chip[aria-current="true"]')?.dataset.key }), k2);
  check('事件軸：點事件跳到那一刻，那一顆高亮', Math.abs(ax1.t - ax1.et) < 1e-6 && ax1.cur === k2, JSON.stringify(ax1));
  // 播放標註：match-overlay 的畫布在影片上；標籤是剛剛那個事件、標「建議」；角落有草稿說明；面板的觸球數到目前為止
  const ov = await R(() => { const l = window.__motionlab.state.volleyball.results.science.state.overlay.last; return { drawn: l?.drawn, label: l?.label ? true : false, sug: l?.st?.label?.suggested, notice: !!l?.notice, canvas: !!document.querySelector('#vb-video-stage canvas.matchov-canvas') }; });
  check('播放標註：影片上有標註層、事件標籤標「建議」、角落有草稿說明', ov.canvas && ov.drawn && ov.label && ov.sug === true && ov.notice, JSON.stringify(ov));
  await R(() => { const s = window.__motionlab.state.volleyball.results; s.seek(s.state.replay.t1); });
  await page.waitForTimeout(300);
  const panel = await R(() => { const s = window.__motionlab.state.volleyball.results.state; const n = [...document.querySelectorAll('#vb-live-host [data-k="shots"]')].reduce((a, td) => a + +td.textContent, 0); const tot = s.res.events.filter(e => e.kind !== 'entry' && e.type !== 'entry' && e.player != null).length; return { n, tot, rows: document.querySelectorAll('#vb-live-host tbody tr').length, players: s.replay.players.length }; });
  check('播放面板：播到最後，每位球員的觸球數加起來＝有觸球者的事件數', panel.n === panel.tot && panel.rows === panel.players, JSON.stringify(panel));
  // 總結卡：還沒確認時不能產生，說明原因
  const c0 = await R(() => ({ dis: document.querySelector('#vb-card-make').disabled, why: document.querySelector('#vb-card-reason').textContent, xp: document.querySelector('#vb-xp-start').disabled, xpWhy: document.querySelector('#vb-xp-reason')?.textContent || '' }));
  check('總結卡：一個回合都沒確認時按鈕停用並說明原因', c0.dis && /還沒有確認任何回合/.test(c0.why), c0.why.slice(0, 30));
  check('標註影片：示範沒有影片 → 停用並說明', c0.xp && /沒有影片/.test(c0.xpWhy), c0.xpWhy);
  // 確認第 1 回合 → 可以產生；卡片只算確認的回合；可以復原
  await R(() => window.__motionlab.state.volleyball.results.seek(window.__motionlab.state.volleyball.results.state.res.rallies[0].start + 0.01));
  await page.waitForTimeout(150);
  await edits(() => page.click('#vb-axis-confirm'));
  const c1 = await R(() => ({ pressed: document.querySelector('#vb-axis-confirm').getAttribute('aria-pressed'), sug: document.querySelectorAll('#vb-axis-chips .matchov-suggest').length, dis: document.querySelector('#vb-card-make').disabled, conf: window.__motionlab.state.volleyball.results.state.history.opts.confirmed }));
  check('確認回合：按鈕變成已確認、這個回合的事件不再標「建議」、總結卡可以產生', c1.pressed === 'true' && c1.sug === 0 && !c1.dis && Object.keys(c1.conf || {}).length === 1, JSON.stringify(c1));
  await page.click('#vb-card-make');
  await page.waitForSelector('#vb-card-img', { timeout: 20000 });
  const card = await R(() => window.__motionlab.state.volleyball.results.science.state.card);
  check('總結卡：1080×1350、只放 1 個確認的回合', card && card.width === 1080 && card.height === 1350 && card.rallies === 1 && card.size > 20000, JSON.stringify(card));
  // 確認之後改了這個回合的內容（刪一個觸球 → 事件重新判斷）：回到未確認、提示重新確認、總結卡不能產生；復原之後又是已確認
  const rk = await R(() => { const s = window.__motionlab.state.volleyball.results.state; return s.res.events.filter(e => e.rally === 0 && e.kind !== 'entry' && e.type !== 'entry')[1]?.key; });
  await edits(() => R((k) => window.__motionlab.state.volleyball.results.edit({ type: 'contactRemove', key: k }), rk));
  await R(() => window.__motionlab.state.volleyball.results.seek(window.__motionlab.state.volleyball.results.state.res.rallies[0].start + 0.01));
  await page.waitForTimeout(150);
  const chg = await R(() => ({ state: document.querySelector('#vb-axis-confirm').dataset.state, text: document.querySelector('#vb-axis-confirm').textContent, note: !!document.querySelector('#vb-axis-changed'), sug: document.querySelectorAll('#vb-axis-chips .matchov-suggest').length, chips: document.querySelectorAll('#vb-axis-chips .chip').length, card: document.querySelector('#vb-card-make').disabled }));
  check('確認回合：之後回合的內容變了 → 回到「建議」、提示重新確認、總結卡不能產生', chg.state === 'changed' && chg.note && chg.sug === chg.chips && chg.chips > 0 && chg.card && /重新確認/.test(chg.text), JSON.stringify(chg));
  await edits(() => page.click('#vb-undo'));
  await R(() => window.__motionlab.state.volleyball.results.seek(window.__motionlab.state.volleyball.results.state.res.rallies[0].start + 0.01));
  await page.waitForTimeout(150);
  check('確認回合：復原那一步之後又是已確認', await R(() => document.querySelector('#vb-axis-confirm').dataset.state === 'sure' && !document.querySelector('#vb-card-make').disabled));
  // 比分：還有沒確認的得分方時，標頭不把比分當成事實
  await R(() => { const s = window.__motionlab.state.volleyball.results; s.seek(s.state.replay.t1); });
  await page.waitForTimeout(200);
  const sc = await R(() => window.__motionlab.state.volleyball.results.science.state.overlay.last?.header);
  check('播放標註：有沒確認的得分方時，標頭寫「比分未記錄」', sc && sc.hasScore && sc.known === false, JSON.stringify(sc));
  await R(() => window.__motionlab.state.volleyball.results.seek(window.__motionlab.state.volleyball.results.state.res.rallies[0].start + 0.01));
  await page.waitForTimeout(150);
  // 接發評分：教練模式記分、改分、復原、清除
  const recvKeys = await R(() => [...document.querySelectorAll('#vb-rate-table tbody tr')].map(tr => tr.dataset.key));
  check('接發評分：每一次接發球一列', recvKeys.length >= 1, JSON.stringify(recvKeys));
  const k0 = recvKeys[0], k1 = recvKeys[1];
  await edits(() => page.click(`#vb-rate-table tr[data-key="${k0}"] [data-score="2"]`));
  await edits(() => page.selectOption(`#vb-rate-table tr[data-key="${k0}"] select`, 'off'));
  await edits(() => page.click(`#vb-rate-table tr[data-key="${k0}"] [data-score="3"]`));
  const r1 = await R((k) => ({ o: window.__motionlab.state.volleyball.results.state.history.opts.recvRatings?.[k], avg: document.querySelector('#vb-rate-avg tr[data-player="all"]')?.textContent }), k0);
  check('接發評分：記分、選原因、改分都留下來（3 分、偏離舉球員）；平均表逐球更新', r1.o?.s === 3 && r1.o?.r === 'off' && /3\.00/.test(r1.avg || ''), JSON.stringify(r1));
  await edits(() => page.click('#vb-undo'));
  const r2 = await R((k) => window.__motionlab.state.volleyball.results.state.history.opts.recvRatings?.[k], k0);
  check('接發評分：可以復原（回到 2 分）', r2?.s === 2 && r2?.r === 'off', JSON.stringify(r2));
  await edits(() => page.click('#vb-redo'));
  if (k1) await edits(() => page.click(`#vb-rate-table tr[data-key="${k1}"] [data-score="0"]`));
  if (k1) await edits(() => page.selectOption(`#vb-rate-table tr[data-key="${k1}"] select`, 'error'));
  // 匯出分析檔保留評分與確認
  const ex = await R(() => JSON.parse(window.__motionlab.state.volleyball.results.exportJson()).opts);
  check('接發評分：分析檔（JSON）保留評分與回合確認', ex.recvRatings?.[k0]?.s === 3 && (!k1 || ex.recvRatings?.[k1]?.s === 0) && Object.keys(ex.confirmed || {}).length === 1, JSON.stringify(ex.recvRatings));
  // 修正紀錄的文字不帶分數
  const hist = await R(() => document.querySelector('.vb-hist')?.textContent || '');
  check('接發評分：修正紀錄只寫「記一次接發球評分」，不帶分數', /記一次接發球評分/.test(hist) && !/[0-3] 分/.test(hist), hist.slice(0, 80));
  // 練習模式：揭曉前 DOM 裡沒有教練的分數與原因
  await page.click('#vb-rate-mode [data-mode="practice"]');
  await page.waitForTimeout(150);
  const leak = () => R(() => { const v = document.querySelector('#view-vb'); return { coachNodes: v.querySelectorAll('[data-coach]').length, off: v.innerHTML.includes('偏離舉球員'), err: v.innerHTML.includes('直接失誤'), avg: !!document.querySelector('#vb-practice-avg'), sel: document.querySelectorAll('#vb-rate select').length }; });
  const p0 = await leak();
  check('練習模式：揭曉前 DOM 裡沒有教練的分數或原因', p0.coachNodes === 0 && !p0.off && !p0.err && !p0.avg && p0.sel === 0, JSON.stringify(p0));
  const rev0 = await R((k) => document.querySelector(`#vb-practice-table [data-reveal="${k}"]`).disabled, k0);
  check('練習模式：沒有自評之前不能揭曉', rev0 === true);
  await page.click(`#vb-practice-table tr[data-key="${k0}"] [data-score="1"]`);
  await page.waitForTimeout(80);
  await page.click(`#vb-practice-table [data-reveal="${k0}"]`);
  await page.waitForTimeout(120);
  const p1 = await R((k) => ({ coach: document.querySelector(`#vb-practice-table tr[data-key="${k}"] [data-coach]`)?.dataset.coach, txt: document.querySelector(`#vb-practice-table tr[data-key="${k}"]`)?.textContent, avg: document.querySelector('#vb-practice-avg tr[data-player="all"]')?.textContent }), k0);
  const p1b = await leak();
  check('練習模式：揭曉後才看到教練的分數與原因、差距；平均表只算揭曉的球', p1.coach === '3' && /偏離舉球員/.test(p1.txt) && /差 2/.test(p1.txt) && /1\.00.*3\.00/.test(p1.avg || ''), JSON.stringify(p1));
  check('練習模式：還沒揭曉的那一球照樣看不到', !k1 || (!p1b.err && p1b.coachNodes === 1), JSON.stringify(p1b));
  // 練習模式時總結卡不放教練的接發評分
  const cr = await R(() => document.querySelector('#vb-card-reason').textContent);
  check('練習模式：總結卡說明不放教練的接發評分', /練習模式中，卡上不放教練的接發評分/.test(cr), cr);
  await page.click('#vb-rate-mode [data-mode="coach"]');
  await page.waitForTimeout(100);
  // 外部負荷：每位顯示中的球員一列、遠端不列入加總、估計值帶「估計」與 ±、沒有 NaN
  const ld = await R(() => { const t = document.querySelector('#vb-load-table'); const rows = [...t.querySelectorAll('tbody tr[data-id]')]; return { n: rows.length, players: window.__motionlab.state.volleyball.results.state.replay.players.length, far: rows.filter(r => r.dataset.side === 'far').map(r => r.dataset.total), est: t.querySelectorAll('.est-estimate .est-tag').length, nan: /NaN|Infinity/.test(document.querySelector('#vb-load').textContent), team: !!t.querySelector('tr[data-team="A"] .est'), wr: document.querySelectorAll('#vb-load-wr .tile').length, hidden: /加減速|跳躍/.test(t.textContent) }; });
  check('外部負荷：每位球員一列、遠端球員不列入全隊加總、估計值有「估計」標籤、沒有 NaN', ld.n === ld.players && ld.far.every(x => x === 'false') && ld.est > 0 && !ld.nan && ld.team && ld.wr === 5 && !ld.hidden, JSON.stringify(ld));
  await R(() => document.querySelector('#vb-load-card').scrollIntoView());
  await shot('science-load', false);
  check('運科區塊：沒有水平捲動', (await overflow()) <= 0, `${await overflow()} px`);
}

(async () => {
  const t0 = Date.now();
  for (const [W, H] of VIEWPORTS) await run(W, H);
  log(`\n${failures ? `${failures} 項失敗${coreWait ? `（其中 ${coreWait} 項是示範資料和模擬真值不一致）` : ''}` : '全部通過'}（${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
