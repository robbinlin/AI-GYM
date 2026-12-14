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
function check(name, ok, detail = '') {
  if (!ok) failures++;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1, acceptDownloads: true });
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
  await page.waitForSelector('[data-sport-btn="volleyball"]');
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
    const hashes = {};
    for (const p of ['orbit', 'top', 'end', 'side', 'follow', 'camera']) {
      await page.click(`#vb-presets [data-preset="${p}"]`);
      await page.waitForTimeout(700);
      const r = await R(async () => {
        const c = document.querySelector('#vb-3d canvas');
        const img = new Image(); img.src = c.toDataURL('image/png'); await img.decode();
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
    for (const { id, p } of truth) {
      const target = mirror ? id.replace(/[+-]$/, s => (s === '+' ? '-' : '+')) : id;
      await page.click(`.vb-lm[data-lm="${target}"]`);
      const [x, y] = await R(([u, v]) => window.__motionlab.state.volleyball.calibUI.imageToClient(u, v), p);
      await page.mouse.click(x, y);
    }
    await page.waitForTimeout(200);
    return truth.length;
  }
  // 1) 左右點反
  const nMir = await practice(true);
  const mir = await R(() => { const s = window.__motionlab.state.volleyball.calibUI.getState(); return { level: s.assessment.level, mirrored: !!s.assessment.mirrored, text: document.querySelector('.vb-verdict').textContent, swapHot: document.querySelector('#vb-calib-swap').classList.contains('primary'), go: document.querySelector('#vb-calib-go').disabled }; });
  check('校正：左右點反 → 判定不能用並建議左右對調', mir.level === 'bad' && mir.mirrored && /左右對調/.test(mir.text) && mir.swapHot && mir.go, `${nMir} 點 ${JSON.stringify({ ...mir, text: mir.text.slice(0, 60) })}`);
  await shot('calib-mirrored');
  await page.click('#vb-calib-swap');
  await page.waitForTimeout(200);
  const sw = await R(() => { const s = window.__motionlab.state.volleyball.calibUI.getState(); return { level: s.assessment.level, rms: s.assessment.cam?.rmsPx }; });
  check('校正：按「左右對調」一次修好', sw.level === 'good' && sw.rms < 1, JSON.stringify(sw));
  await page.click('#vb-calib-back');
  await page.waitForFunction(() => window.__motionlab.state.volleyball.results.state.res?.ok, null, { timeout: 60000 });
  // 2) 正確點
  const nOk = await practice(false);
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
  await page.click('[data-sport-btn="tennis"]');
  await page.waitForTimeout(300);
  const left = await R(() => ({ viewer: window.__motionlab.state.volleyball.results.state.viewer, canvases: document.querySelectorAll('#vb-3d canvas').length, res: window.__motionlab.state.volleyball.results.state.res }));
  check('離開排球：釋放 3D 與結果', left.viewer === null && left.canvases === 0 && left.res === null, JSON.stringify({ glBefore, ...left, viewer: !!left.viewer, res: !!left.res }));
  await page.click('[data-sport-btn="volleyball"]');
  await page.click('#btn-demo');
  await page.waitForFunction(() => window.__motionlab.state.volleyball?.results?.state?.res?.ok, null, { timeout: 60000 });
  await page.waitForTimeout(300);
  check('再次進入：示範正常、只有一個 3D 畫布', await R(() => document.querySelectorAll('#vb-3d canvas').length) === (hasGL ? 1 : 0));

  check('沒有主控台錯誤或未處理的例外', errors.length === 0, errors.slice(0, 5).join(' | '));
  await browser.close();
}

(async () => {
  const t0 = Date.now();
  for (const [W, H] of VIEWPORTS) await run(W, H);
  log(`\n${failures ? `${failures} 項失敗` : '全部通過'}（${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
