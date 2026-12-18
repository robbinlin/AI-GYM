// 羽球「自動分析影片」端對端測試（Playwright，規格 11.9 B）。
// 用法：node tools/e2e_badminton_auto.cjs [輸出資料夾]
//   需要先啟動靜態伺服器：node tools/serve.mjs 8772 .（或設定 URL 環境變數）；需要 ffmpeg。
//   預設跑 400×860 與 1280×900；VIEWPORTS="1280x900" 可只跑一種。
// 合成影片：在瀏覽器裡依模擬相機畫出綠色球場與白線（球場投影由核心的 court.js 算），用 ffmpeg 加上會動的色塊（當成球員）
// 與每 0.9 秒一下的「擊球聲」（衰減的正弦波）；另一支沒有聲軌。偵測器不一定把色塊當成人，所以這裡測的是流程與沒有結果時的說明；
// 有真實感的資料用核心的 sim.js 產生觀測，經測試入口（auto.inject）送進核心，測檢查畫面、接受、標記畫面、分析頁的「移動」、3D 重播。
// 涵蓋：首頁按鈕、選片段（預設整段、超過 5 分鐘要選、估計時間）、校正（點一個點、傳入整組點、近端切換、疊線、判定）、
// 比賽設定（沿用設定畫面、雙打）、分析（進度、已用時間、剩餘時間、停止保留已分析的部分）、檢查畫面（沒有結果的說明、
// 聲音有沒有用到、回合列表、點回合列出各拍、疊圖、目前擊球者）、接受、標記畫面的「自動」「建議」與修改後移除＋復原、
// 分析頁「移動」、3D 重播用量到的位置、排球校正的「像羽球場」提示、沒有主控台錯誤、沒有水平捲動。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const URL0 = process.env.URL || 'http://localhost:8772/index.html';
const OUT = process.argv[2] || path.join(require('os').tmpdir(), 'e2e-badminton-auto');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });

const NOISE = [/GL Driver Message/i, /GPU stall/i, /XNNPACK/i, /WebGL: INVALID_/i, /Automatic fallback to software WebGL/i, /fonts\.g(oogleapis|static)/i, /net::ERR_/i];
const GL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'];
const NO_AUDIO_MSG = '這段影片讀不到聲音，擊球時刻只用動作判斷，準確度會比較低。';
const VW = 640, VH = 360, DUR = 12;
let failures = 0, passes = 0;
const log = (...a) => console.log(...a);
function check(name, ok, detail = '') {
  if (ok) passes++; else failures++;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}

/** 合成影片：球場背景在瀏覽器裡畫（投影用核心的 court.js），ffmpeg 疊上會動的色塊與擊球聲。回傳 { withAudio, noAudio, points（校正點）, vbPoints }。 */
async function makeVideos(browser) {
  const page = await browser.newPage();
  await page.goto(URL0);
  const scene = await page.evaluate(async ({ VW, VH }) => {
    const court = await import('./js/sports/badminton/auto/court.js');
    const sim = await import('./js/sports/badminton/auto/sim.js');
    const { project } = await import('./js/sports/volleyball/calib.js');
    const cam = sim.simCamera('high', { width: VW, height: VH });
    const c = document.createElement('canvas'); c.width = VW; c.height = VH;
    const g = c.getContext('2d');
    g.fillStyle = '#a8324e'; g.fillRect(0, 0, VW, VH);
    const P = (x, y) => project(cam, [x, y, 0]);
    const W = court.HALF_W + 0.4, L = court.HALF_LEN + 0.6;
    g.fillStyle = '#1f7a4c'; g.beginPath();
    for (const [x, y] of [[-W, -L], [W, -L], [W, L], [-W, L]]) { const q = P(x, y); g.lineTo(q[0], q[1]); }
    g.fill();
    g.strokeStyle = '#f2f5f2'; g.lineWidth = 2;
    for (const s of court.projectCourtLines(cam)) { if (s.kind === 'net') { g.strokeStyle = '#e8e8e8'; g.lineWidth = 1.5; } else { g.strokeStyle = '#f2f5f2'; g.lineWidth = 2; } g.beginPath(); g.moveTo(...s.a); g.lineTo(...s.b); g.stroke(); }
    const points = court.landmarks().map(l => { const q = project(cam, l.p); return q && q[0] >= 0 && q[0] <= VW && q[1] >= 0 && q[1] <= VH ? { id: l.id, u: +q[0].toFixed(1), v: +q[1].toFixed(1) } : null; }).filter(Boolean);
    // 排球的點：羽球地標換成排球的 id（VOLLEY_TO_BADMINTON 的反向）
    const inv = Object.fromEntries(Object.entries(court.VOLLEY_TO_BADMINTON).map(([a, b]) => [b, a]));
    // 用斜一點的機位（排球的校正在這裡「對得不太準」），看排球畫面會不會提示改用羽球
    const cam2 = sim.simCamera('angled', { width: VW, height: VH });
    const toVb = (cm) => court.landmarks().map(l => { const q = project(cm, l.p); return q && inv[l.id] && q[0] >= 0 && q[0] <= VW && q[1] >= 0 && q[1] <= VH ? { id: inv[l.id], u: +q[0].toFixed(1), v: +q[1].toFixed(1) } : null; }).filter(Boolean);
    const vbPointsHigh = toVb(cam);   // 合成影片本身的機位（排球的校正在這裡判為「可以用」）
    const vbPoints = court.landmarks().map(l => { const q = project(cam2, l.p); return q && inv[l.id] && q[0] >= 0 && q[0] <= VW && q[1] >= 0 && q[1] <= VH ? { id: inv[l.id], u: +q[0].toFixed(1), v: +q[1].toFixed(1) } : null; }).filter(Boolean);
    // 四個「球員」：腳點與身高（像素）
    const players = [[-1.2, -3.5], [1.3, -2.2], [-1.0, 3.0], [1.1, 4.4]].map(([x, y]) => { const f = P(x, y), hd = project(cam, [x, y, 1.8]); return { u: f[0], v: f[1], h: f[1] - hd[1] }; });
    return { png: c.toDataURL('image/png'), points, vbPoints, vbPointsHigh, players };
  }, { VW, VH });
  await page.close();
  const bg = path.join(OUT, 'bma-bg.png');
  fs.writeFileSync(bg, Buffer.from(scene.png.split(',')[1], 'base64'));
  const colors = ['0xE0453A', '0xD03A30', '0xF4F4F4', '0xE8E8E8'];
  const inputs = ['-loop', '1', '-framerate', '25', '-i', bg];
  const chain = [];
  scene.players.forEach((p, i) => {
    const w = Math.max(6, Math.round(p.h * 0.35)), hh = Math.max(14, Math.round(p.h));
    inputs.push('-f', 'lavfi', '-i', `color=c=${colors[i]}:s=${w}x${hh}:r=25`);
    const prev = i === 0 ? '[0:v]' : `[v${i}]`;
    chain.push(`${prev}[${i + 1}:v]overlay=x='${(p.u - w / 2).toFixed(1)}+${(8 + 4 * i)}*sin(t*${(1.1 + 0.3 * i).toFixed(1)})':y='${(p.v - hh).toFixed(1)}+${2 + i}*sin(t*${(0.7 + 0.2 * i).toFixed(1)})':shortest=1[v${i + 1}]`);
  });
  const vf = chain.join(';');
  const withAudio = path.join(OUT, 'bma-court-audio.mp4'), noAudio = path.join(OUT, 'bma-court-silent.mp4');
  const base = ['-v', 'error', '-y', ...inputs];
  execFileSync('ffmpeg', [...base, '-f', 'lavfi', '-i', `aevalsrc=exprs='0.9*sin(2*PI*2600*t)*exp(-260*mod(t\\,0.9))':s=44100:d=${DUR}`,
    '-filter_complex', vf, '-map', '[v4]', '-map', '5:a', '-t', String(DUR), '-r', '25', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', withAudio]);
  execFileSync('ffmpeg', [...base, '-filter_complex', vf, '-map', '[v4]', '-t', String(DUR), '-r', '25', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-an', noAudio]);
  return { withAudio, noAudio, points: scene.points, vbPoints: scene.vbPoints, vbPointsHigh: scene.vbPointsHigh };
}

async function run(browser, W, H, vids, { audio, full }) {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000 });
  const page = await context.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' && !NOISE.some(r => r.test(m.text()))) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(`pageerror: ${e.message} ${(e.stack || '').split('\n')[1] || ''}`));
  page.on('dialog', d => d.accept());
  const tag = `${W}x${H}`;
  const shot = (n, fullPage = false) => page.screenshot({ path: path.join(OUT, `${tag}-${n}.png`), fullPage });
  const R = (fn, arg) => page.evaluate(fn, arg);
  const noOverflow = async (where) => {
    const o = await R(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${where}：沒有水平捲動`, o <= 0, `${o} px`);
    const junk = await R(() => { const t = document.querySelector('main').innerText; const m = t.match(/.{0,12}\b(null|undefined|NaN)\b.{0,12}/i); return m ? m[0] : ''; });
    check(`${where}：畫面上沒有 null／undefined／NaN`, !junk, junk);
  };
  const auto = 'window.__motionlab.state.badminton.ui.auto';
  log(`\n== ${tag}（${audio ? '有聲音' : '沒有聲軌'}）==`);

  // ---------- 首頁 ----------
  await page.goto(`${URL0}?sport=badminton`);
  await R(() => localStorage.clear());
  await page.goto(`${URL0}?sport=badminton`);
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  check('首頁：有「自動分析影片」按鈕', await R(() => { const e = document.querySelector('label[for="bm-auto-input"]'); return !!e && !e.hidden && !!e.offsetParent && e.textContent.trim() === '自動分析影片'; }));
  await noOverflow('首頁');

  // ---------- 1. 選片段 ----------
  await page.setInputFiles('#bm-auto-input', audio ? vids.withAudio : vids.noAudio);
  await page.waitForSelector('#bma-seg-card:not([hidden])');
  await page.waitForFunction(() => /分析整段/.test(document.querySelector('#bma-seg-msg').textContent), null, { timeout: 30000 });
  const seg = await R(() => ({ msg: document.querySelector('#bma-seg-msg').textContent, eta: document.querySelector('#bma-seg-eta').textContent, next: document.querySelector('#bma-seg-next').disabled, t0: document.querySelector('#bma-seg-t0').textContent, t1: document.querySelector('#bma-seg-t1').textContent }));
  check('選片段：預設整段、可以下一步', !seg.next && seg.t0.startsWith('0:00'), JSON.stringify(seg));
  check('選片段：顯示估計時間', /估計分析時間：約 .+/.test(seg.eta), seg.eta);
  await R((a) => eval(a).setSegment(0, 301), auto);
  const tooLong = await R(() => ({ msg: document.querySelector('#bma-seg-msg').textContent, next: document.querySelector('#bma-seg-next').disabled }));
  check('選片段：超過 5 分鐘不能下一步並說明', tooLong.next && /最多分析 5 分鐘/.test(tooLong.msg), tooLong.msg);
  await R((a) => eval(a).setSegment(0, 4), auto);
  check('選片段：改成 4 秒後可以下一步', await R(() => !document.querySelector('#bma-seg-next').disabled));
  await noOverflow('選片段');
  await shot('segment');

  // ---------- 2. 校正 ----------
  await page.click('#bma-seg-next');
  await page.waitForSelector('#bma-calib-card:not([hidden]) .vb-calib-canvas', { timeout: 30000 });
  await page.waitForTimeout(300);
  check('校正：示意圖有全部 20 個地標', await R(() => document.querySelectorAll('#bma-calib-host .vb-lm').length) === 20);
  // 在畫面上點目前選取的地標（建議順序裡第一個在畫面內的；看不到的先按「跳過」）
  const ORDER = await R(async () => (await import('./js/sports/badminton/auto/court.js')).CLICK_ORDER);
  for (const id of ORDER) { if (vids.points.some(p => p.id === id)) break; await page.click('#bma-calib-skip'); }
  const p0 = vids.points.find(p => p.id === ORDER.find(id => vids.points.some(q => q.id === id)));
  const xy = await R(([a, u, v]) => eval(a).calibUI.imageToClient(u, v), [auto, p0.u, p0.v]);
  await page.mouse.click(xy[0], xy[1]);
  await page.waitForTimeout(200);
  const placed = await R((a) => eval(a).calibUI.getState().points, auto);
  const pp = placed.find(p => p.id === p0.id);
  check('校正：點畫面放下第一個點（位置對）', !!pp && Math.hypot(pp.u - p0.u, pp.v - p0.v) < 3, JSON.stringify(pp));
  check('校正：點不夠時不能下一步', await R(() => document.querySelector('#bma-calib-go').disabled));
  await R(([a, pts]) => eval(a).calibUI.setPoints(pts), [auto, vids.points]);
  await page.waitForTimeout(200);
  const cal = await R((a) => { const s = eval(a).calibUI.getState(); return { level: s.assessment.level, rms: s.assessment.cam?.rmsPx, lines: eval(a).calibUI.lines.length, go: document.querySelector('#bma-calib-go').disabled, verdict: document.querySelector('#bma-verdict').textContent }; }, auto);
  check('校正：傳入的點校正成功、疊上球場線、可以下一步', ['good', 'ok'].includes(cal.level) && cal.lines >= 12 && !cal.go, JSON.stringify({ ...cal, verdict: cal.verdict.slice(0, 60) }));
  await page.click('#bma-near [data-near="Opp"]');
  check('校正：可以切換近端是哪一隊', await R((a) => eval(a).state.nearTeam === 'Opp' && document.querySelector('#bma-near [data-near="Opp"]').getAttribute('aria-pressed') === 'true', auto));
  await page.click('#bma-near [data-near="Us"]');
  const ink = await R(() => { const c = document.querySelector('#bma-calib-host canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 200 && d[i + 1] > 180 && d[i] < 140) n++; return n; });
  check('校正：畫面上有疊上去的青色球場線', ink > 200, String(ink));
  await noOverflow('校正');
  await shot('calib', true);

  // ---------- 3. 比賽設定 ----------
  await page.click('#bma-calib-go');
  await page.waitForSelector('#view-bm-setup:not([hidden]) #bm-setup-save');
  const setupUi = await R(() => ({ btn: document.querySelector('#bm-setup-save').textContent, note: !!document.querySelector('#bm-setup-auto-note'), mode: !!document.querySelector('#bm-setup-host input[name="mode"]') }));
  check('比賽設定：沿用設定畫面，按鈕是「開始分析」、不問標記方式', setupUi.btn === '開始分析' && setupUi.note && !setupUi.mode, JSON.stringify(setupUi));
  await page.selectOption('#bm-setup-host select[name="discipline"]', 'MD');
  await page.fill('#bm-setup-host input[name="title"]', '自動分析測試');
  await noOverflow('比賽設定');

  // ---------- 4. 分析 ----------
  await page.click('#bm-setup-save');
  await page.waitForSelector('#bma-run-card:not([hidden])');
  await page.waitForFunction(() => /逐格分析中/.test(document.querySelector('#bma-run-status').textContent), null, { timeout: 120000 });
  const prog = await R(() => ({ bar: parseFloat(document.querySelector('#bma-run-progress i').style.width), el: document.querySelector('#bma-run-elapsed').textContent }));
  check('分析：有進度條與已用時間', prog.bar > 0 && /\d+:\d\d/.test(prog.el), JSON.stringify(prog));
  await page.waitForFunction(() => document.querySelector('#bma-run-eta').textContent !== '—', null, { timeout: 120000 }).catch(() => {});
  check('分析：顯示估計剩餘時間', await R(() => /約 /.test(document.querySelector('#bma-run-eta').textContent)), await R(() => document.querySelector('#bma-run-eta').textContent));
  await noOverflow('分析中');
  await shot('run');
  await page.waitForSelector('#bma-review:not([hidden])', { timeout: 240000 });
  await page.waitForTimeout(300);
  const rv = await R(() => ({ report: document.querySelector('#bma-rv-report').innerText, accept: document.querySelector('#bma-rv-accept').disabled, empty: !!document.querySelector('#bma-rv-empty'), audio: document.querySelector('#bma-rv-audio')?.textContent || '' }));
  const noResult = /找不到球員|判斷不出完整的回合|找不到和校正畫面一樣/.test(rv.report);
  const st0 = await R((a) => { const r = eval(a).state.result; return { rallies: r.match.rallies.length, frames: r.frames.length, persons: r.frames.reduce((s, f) => s + f.persons.length, 0), timing: r.observeMeta?.timing }; }, auto);
  check('檢查：合成影片分析完成（逐格觀測有輸出）', st0.frames >= 40, JSON.stringify({ frames: st0.frames, persons: st0.persons, ms: st0.timing?.msPerVideoSec }));
  if (st0.rallies === 0) check('檢查：沒有找到回合時說明原因、不能接受', noResult && rv.accept && rv.empty, rv.report.replace(/\s+/g, ' ').slice(-90));
  else check('檢查：合成影片找到回合（色塊被當成球員）', !rv.accept, `${st0.rallies} 回合`);
  if (audio) check('檢查：有聲音的影片有用到聲音', /有用到聲音|找不到擊球聲/.test(rv.audio) && !rv.report.includes(NO_AUDIO_MSG), rv.audio);
  else check('檢查：沒有聲軌時顯示「讀不到聲音」那一行', rv.report.includes(NO_AUDIO_MSG) && /沒有聲音/.test(rv.audio), rv.audio);
  check('檢查：摘要列出分析速度', /每 1 秒影片 .+ 秒/.test(rv.report));
  await noOverflow('檢查（沒有結果）');
  await shot('review-empty', true);

  // ---------- 停止：保留已分析的部分 ----------
  if (full) {
    await page.click('#bma-rv-recalib');
    await page.waitForSelector('#bma-calib-card:not([hidden])');
    await page.waitForTimeout(300);
    check('重新校正：校正點還在', await R((a) => eval(a).calibUI.getState().points.length, auto) === vids.points.length);
    await page.click('#bma-calib-go');
    await page.waitForSelector('#view-bm-setup:not([hidden]) #bm-setup-save');
    check('重新校正：比賽設定保留上次填的', await R(() => document.querySelector('#bm-setup-host input[name="title"]').value) === '自動分析測試');
    await page.click('#bm-setup-save');
    await page.waitForFunction(() => parseFloat(document.querySelector('#bma-run-progress i').style.width) > 25, null, { timeout: 180000 });
    await page.click('#bma-run-stop');
    await page.waitForSelector('#bma-review:not([hidden])', { timeout: 60000 });
    const part = await R((a) => { const r = eval(a).state.result; return { aborted: r.aborted, last: r.frames.at(-1)?.t, text: document.querySelector('#bma-rv-report').innerText }; }, auto);
    check('停止：保留已分析的部分並說明', part.aborted && part.last < 3.9 && part.last > 0.5 && /分析中途停止/.test(part.text), JSON.stringify({ aborted: part.aborted, last: part.last }));
  }

  // ---------- 模擬資料：檢查、接受 ----------
  // 第二種畫面大小用「轉播在發球後才切回主鏡頭」的模擬（lateViewProb），測沒看到發球的說明
  const late = full ? 0 : 0.7;
  const inj = await R(async ([a, late]) => {
    const sim = await import('./js/sports/badminton/auto/sim.js');
    const o = sim.simulateObservations({ seed: 4, rallies: 5, discipline: 'MD', camera: 'broadcast', nearTeam: 'Us', lateViewProb: late });
    await eval(a).inject(o);
    const r = eval(a).state.result;
    return { rallies: r.match.rallies.length, shots: r.match.rallies.reduce((s, x) => s + x.shots.length, 0), track: Object.keys(r.match.track?.players || {}).length, title: r.match.meta.title, truth: o.truth.rallies.length };
  }, [auto, late]);
  await page.waitForTimeout(300);
  check('模擬資料：送進核心後檢查畫面有回合、擊球與球員位置', inj.rallies > 0 && inj.shots > inj.rallies && inj.track === 4, JSON.stringify(inj));
  check('模擬資料：保留比賽設定填的名稱', inj.title === '自動分析測試', inj.title);
  const list = await R(() => [...document.querySelectorAll('#bma-rv-rallies .bma-rally')].map(li => ({ cls: li.className, text: li.innerText })));
  check('檢查：回合列表每一列有時間、拍數、得分方與信心顏色', list.length === inj.rallies && list.every(x => /\d:\d\d\.\d–\d:\d\d\.\d/.test(x.text) && /\d+ 拍/.test(x.text) && /(得分|得分方未知)/.test(x.text) && /\b(good|warn|bad)\b/.test(x.cls)), JSON.stringify(list[0]));
  const ns = await R(async (a) => {
    const { noServeSeen } = await import('./js/app/badminton-auto-review.js');
    const r = eval(a).state.result, m = r.match;
    const idx = m.rallies.map((x, i) => (noServeSeen(x, r.report, i) && x.shots.length ? i : -1)).filter(i => i >= 0);
    const rows = [...document.querySelectorAll('#bma-rv-rallies .bma-rally')];
    return { n: idx.length, total: m.rallies.length, atLeastOk: idx.every(i => rows[i].querySelector('.bma-nshots').textContent === `至少 ${m.rallies[i].shots.length} 拍`) && rows.every((li, i) => idx.includes(i) || !/至少/.test(li.querySelector('.bma-nshots').textContent)), note: !!document.querySelector('.bma-noserve') };
  }, auto);
  check('檢查：沒看到發球的回合拍數寫「至少 N 拍」，多的時候有一行總說明', ns.atLeastOk && ns.note === (ns.n >= 2 && ns.n >= 0.25 * ns.total) && (!late || ns.note), JSON.stringify(ns));
  const iShots = await R((a) => eval(a).state.result.match.rallies.findIndex(r => r.shots.length >= 3), auto);
  await page.click(`#bma-rv-rallies [data-i="${iShots}"] .bma-rally-main`);
  await page.waitForTimeout(200);
  const rows = await R((i) => document.querySelectorAll(`#bma-rv-rallies [data-i="${i}"] .bma-shots tbody tr`).length, iShots);
  const nShots = await R(([a, i]) => eval(a).state.result.match.rallies[i].shots.length, [auto, iShots]);
  check('檢查：點回合列出各拍', rows === nShots && rows > 0, `${rows}/${nShots}`);
  await page.click(`#bma-rv-rallies [data-i="${iShots}"] .bma-shots tbody tr:nth-child(2) button`);
  await page.waitForTimeout(250);
  const ov = await R(() => {
    const c = document.querySelector('#bma-rv-overlay'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return { ink: n, hitter: document.querySelector('#bma-rv-hitter').textContent, legend: document.querySelectorAll('#bma-rv-legend .lg').length };
  });
  check('檢查：影片上疊了球場線與球員', ov.ink > 500 && ov.legend === 4, JSON.stringify(ov));
  const sh2 = await R(([a, i]) => { const s = eval(a).state.result.match.rallies[i].shots[1]; return `${s.team}_${s.player}`; }, [auto, iShots]);
  check('檢查：點一拍顯示目前的擊球者', /第 2 拍・擊球：/.test(ov.hitter) && ov.hitter.includes(sh2.replace('_', ' ')), `${ov.hitter}（應為 ${sh2}）`);
  check('檢查：摘要說明有用到聲音與時間差', await R(() => /有用到聲音/.test(document.querySelector('#bma-rv-audio').textContent) && !!document.querySelector('#bma-rv-offset')));
  await noOverflow('檢查（模擬資料）');
  await shot('review', true);

  await page.click('#bma-rv-accept');
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  await page.waitForTimeout(300);
  const tg = await R(() => { const s = window.__motionlab.state.badminton; return { n: s.match.rallies.length, auto: s.match.rallies.filter(r => r.auto).length, track: !!s.match.track, stored: !!localStorage.getItem(`motionlab.badminton.match.${s.match.id}`) }; });
  check('接受：進入標記畫面，紀錄存在這台裝置、帶著 auto 與 track', tg.n === inj.rallies && tg.auto === tg.n && tg.track && tg.stored, JSON.stringify(tg));
  // 找一拍有建議球種的
  const target = await R(() => { const m = window.__motionlab.state.badminton.match; for (let i = 0; i < m.rallies.length; i++) { const k = m.rallies[i].shots.findIndex(s => s.type && s.auto?.fields?.includes('type') && s.auto?.fields?.includes('player')); if (k >= 0) return { i, k }; } return null; });
  check('接受：有自動建議球種的拍子', !!target, JSON.stringify(target));
  if (target) {
    await page.click(`#bm-rally-list [data-i="${target.i}"] .bm-rally-main`);
    await page.waitForTimeout(150);
    await page.click(`.bm-shot-chip[data-k="${target.k}"]`);
    await page.waitForTimeout(150);
    const tags = await R(() => ({ suggest: [...document.querySelectorAll('#bm-tag-panel .bm-src.suggest')].map(e => e.textContent), auto: [...document.querySelectorAll('#bm-tag-panel .bm-src.auto')].length, conf: !!document.querySelector('.bm-auto-conf') }));
    check('標記畫面：球種顯示「建議」、自動欄位顯示「自動」、有信心', tags.suggest.includes('建議') && tags.auto >= 3 && tags.conf, JSON.stringify(tags));
    const before = await R((t) => window.__motionlab.state.badminton.match.rallies[t.i].shots[t.k], target);
    // 換一個球種
    await page.click('#bm-tag-panel .bm-types .bm-choice:not(.on)');
    await page.waitForTimeout(150);
    const after = await R((t) => window.__motionlab.state.badminton.match.rallies[t.i].shots[t.k], target);
    check('標記畫面：改球種後從 auto.fields 移除、標成手動', after.type !== before.type && !after.auto.fields.includes('type') && after.auto.fields.includes('player') && await R(() => !document.querySelector('#bm-tag-panel .bm-src.suggest')), JSON.stringify(after.auto));
    // 擊球者
    await page.click('#bm-tag-panel .bm-players .bm-choice:not(.on)');
    await page.waitForTimeout(150);
    const after2 = await R((t) => window.__motionlab.state.badminton.match.rallies[t.i].shots[t.k], target);
    check('標記畫面：改擊球者後從 auto.fields 移除', after2.player !== before.player && !after2.auto.fields.includes('player'), JSON.stringify(after2.auto));
    await page.click('#bm-undo'); await page.waitForTimeout(100);
    await page.click('#bm-undo'); await page.waitForTimeout(150);
    const undone = await R((t) => window.__motionlab.state.badminton.match.rallies[t.i].shots[t.k], target);
    check('標記畫面：復原兩步後球種、擊球者與 auto.fields 都回來', undone.type === before.type && undone.player === before.player && JSON.stringify(undone.auto) === JSON.stringify(before.auto));
    check('標記畫面：復原後又顯示「建議」', await R(() => !!document.querySelector('#bm-tag-panel .bm-src.suggest')));
  }
  check('標記畫面：回合列表標出自動分析的回合', await R(() => document.querySelectorAll('#bm-rally-list .bm-auto-badge').length) > 0);
  await noOverflow('標記畫面（自動）');
  await shot('tag', true);

  // ---------- 分析頁：移動 ----------
  await page.click('#view-bm-tag .bm-tabs [data-go="bmanalysis"]');
  await page.waitForSelector('#view-bm-analysis:not([hidden])');
  await page.waitForTimeout(300);
  const mv = await R(() => { const s = document.querySelector('#bm-sec-move'); return s ? { rows: s.querySelectorAll('.bm-move-table tbody tr').length, heats: s.querySelectorAll('.bm-heat').length, cells: s.querySelectorAll('.bm-heat-cell').length, text: s.innerText, note: !!document.querySelector('#bm-auto-stat-note'), jump: !!document.querySelector('.bm-jump [data-jump="move"]:not([hidden])') } : null; });
  check('分析頁：有「移動」區塊（每位球員的距離、速度、熱區）', mv && mv.rows === 4 && mv.heats === 4 && mv.cells === 36 && /m\b/.test(mv.text), JSON.stringify(mv && { ...mv, text: undefined }));
  check('分析頁：說明紀錄來自自動分析、跳到「移動」', mv && mv.note && mv.jump);
  await noOverflow('分析頁（移動）');
  await page.locator('#bm-sec-move').screenshot({ path: path.join(OUT, `${tag}-move.png`) });

  // ---------- 3D 重播 ----------
  await R((i) => window.__motionlab.state.badminton.ui.openReplay(i), iShots);
  await page.waitForSelector('#view-bm-replay:not([hidden])');
  await page.waitForTimeout(600);
  const rp = await R(() => ({ cap: document.querySelector('#bm-rp-caption').textContent, canvas: !!document.querySelector('#bm-3d canvas'), shots: document.querySelectorAll('#bm-rp-shots .chip').length }));
  check('3D 重播：用量到的球員位置（說明文字）、可以播放', /量到/.test(rp.cap) && rp.canvas && rp.shots > 0, JSON.stringify(rp));
  await page.click('#bm-rp-back');
  await page.waitForTimeout(200);

  // ---------- 排球：校正不能用但像羽球場時的提示 ----------
  if (full) {
    await page.goto(`${URL0}?sport=volleyball`);
    await page.setInputFiles('#file-input', vids.noAudio);
    await page.waitForSelector('#vb-seg-card:not([hidden])');
    await page.waitForFunction(() => !document.querySelector('#vb-seg-next').disabled, null, { timeout: 30000 });
    await page.click('#vb-seg-next');
    await page.waitForSelector('#vb-calib-card:not([hidden]) .vb-calib-canvas', { timeout: 30000 });
    await page.waitForTimeout(300);
    await R((pts) => window.__motionlab.state.volleyball.calibUI.setPoints(pts), vids.vbPoints);
    await page.waitForTimeout(300);
    const vb = await R(() => ({ hint: document.querySelector('.vb-bd-hint')?.textContent || '', title: document.querySelector('.vb-verdict-title')?.textContent || '' }));
    check('排球：羽球場的點在排球校正裡對不準時，提示改用羽球', vb.hint === '這看起來是羽球場，請改用羽球的自動分析。', JSON.stringify(vb));
    await shot('vb-hint', true);
    // 合成影片本身的機位：排球的校正判為「可以用」，但羽球對得好很多，一樣要提示
    await R((pts) => window.__motionlab.state.volleyball.calibUI.setPoints(pts), vids.vbPointsHigh);
    await page.waitForTimeout(300);
    const vb2 = await R(() => ({ hint: document.querySelector('.vb-bd-hint')?.textContent || '', title: document.querySelector('.vb-verdict-title')?.textContent || '' }));
    check('排球：排球校正判為可以用、但羽球場對得好很多時，也提示改用羽球', vb2.hint === '這看起來是羽球場，請改用羽球的自動分析。' && vb2.title !== '這個校正不能用', JSON.stringify(vb2));
    // 真的排球場的點：不提示
    const vbReal = await R(async ([w, h]) => { const { cameraFromPose, project } = await import('./js/sports/volleyball/calib.js'); const { landmarks } = await import('./js/sports/volleyball/court.js');
      const cm = cameraFromPose({ position: [-14, 1, 5], lookAt: [0, 0, 0.5], hfovDeg: 60, width: w, height: h });
      return landmarks().map(l => { const q = project(cm, l.p); return q && q[0] >= 0 && q[0] <= w && q[1] >= 0 && q[1] <= h ? { id: l.id, u: q[0], v: q[1] } : null; }).filter(Boolean); }, [VW, VH]);
    await R((pts) => window.__motionlab.state.volleyball.calibUI.setPoints(pts), vbReal);
    await page.waitForTimeout(300);
    const vb3 = await R(() => ({ hint: !!document.querySelector('.vb-bd-hint'), title: document.querySelector('.vb-verdict-title')?.textContent || '' }));
    check('排球：真的排球場不會出現羽球的提示', !vb3.hint && vbReal.length >= 6, JSON.stringify({ ...vb3, n: vbReal.length }));
  }

  check('沒有主控台錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ args: GL_ARGS });
  const vids = await makeVideos(browser);
  log(`合成影片：${vids.withAudio}、${vids.noAudio}；校正點 ${vids.points.length} 個`);
  for (const [i, [W, H]] of VIEWPORTS.entries()) await run(browser, W, H, vids, { audio: i % 2 === 0, full: i === 0 });
  await browser.close();
  log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
