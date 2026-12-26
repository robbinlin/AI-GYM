// 羽球「觀看與分享」端對端測試（Playwright）：播放時的標註、即時數據、總結卡、匯出標註影片。
// 用法：node tools/e2e_badminton_share.cjs [輸出資料夾]
//   需要先啟動靜態伺服器：node tools/serve.mjs 8773 .（或設定 URL 環境變數）；需要 ffmpeg／ffprobe。
//   預設跑 400×860 與 1280×900；VIEWPORTS="1280x900" 可只跑一種。
// 資料：核心的 sim.js（simulateObservations）產生有真實感的觀測，經自動分析的測試入口（auto.inject）送進核心；
// 影片：ffmpeg 產生一支和模擬時間一樣長的測試影片（彩色測試圖＋每 0.9 秒一下的聲音），走真的媒體路徑（播放、錄製、聲音）。
// 涵蓋：擊球時刻出現球種標籤、1 秒後消失；標頭的回合／拍數／比分等於核心的 statsUpTo；回合結束的得分橫幅；
// 即時數據的數字等於核心的值；「顯示標註」可以關；總結卡下載、是 1080×1350 的 PNG；匯出標註影片（直式、橫式）
// 檔案不是空的、長度（ffprobe）接近選的範圍、第一格不是空白、有聲音；取消可以用；手動標記（沒有量到位置）的比賽用固定位置；
// 不支援 MediaRecorder 時按鈕停用並說明；沒有主控台錯誤；沒有水平捲動。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const URL0 = process.env.URL || 'http://localhost:8773/index.html';
const OUT = process.argv[2] || path.join(require('os').tmpdir(), 'e2e-badminton-share');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });

const NOISE = [/GL Driver Message/i, /GPU stall/i, /XNNPACK/i, /WebGL: INVALID_/i, /Automatic fallback to software WebGL/i, /fonts\.g(oogleapis|static)/i, /net::ERR_/i];
const ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'];
const SIM = { seed: 4, rallies: 4, discipline: 'WD', camera: 'broadcast', nearTeam: 'Us' };
let failures = 0, passes = 0;
const log = (...a) => console.log(...a);
function check(name, ok, detail = '') {
  if (ok) passes++; else failures++;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  return ok;
}

/** ffprobe：長度、寬高、有沒有聲軌。 */
function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', file]).toString());
  const v = j.streams.find(s => s.codec_type === 'video'), a = j.streams.find(s => s.codec_type === 'audio');
  let dur = parseFloat(j.format?.duration);
  if (!Number.isFinite(dur)) {
    // WebM 從瀏覽器錄出來常沒有寫長度：解碼一遍取最後的時間
    const err = execFileSync('ffmpeg', ['-v', 'info', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    const m = [...String(err).matchAll(/time=(\d+):(\d+):([\d.]+)/g)].at(-1);
    dur = m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : NaN;
  }
  return { duration: dur, width: v?.width, height: v?.height, vcodec: v?.codec_name, audio: a?.codec_name || null };
}
/** 第一格的灰階統計（整張，或一塊區域 [x, y, w, h]）。 */
function firstFrameStats(file, crop = null) {
  const args = ['-v', 'error', '-i', file, '-vframes', '1'];
  if (crop) args.push('-vf', `crop=${crop[2]}:${crop[3]}:${crop[0]}:${crop[1]}`);
  args.push('-f', 'rawvideo', '-pix_fmt', 'gray', '-');
  const buf = execFileSync('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 });
  let s = 0, s2 = 0; for (const v of buf) { s += v; s2 += v * v; }
  const n = buf.length || 1, mean = s / n;
  return { mean, sd: Math.sqrt(Math.max(0, s2 / n - mean * mean)), n };
}
/** 聲音的平均音量（dB）；沒有聲音時 null。 */
function volumeDb(file) {
  const r = require('child_process').spawnSync('ffmpeg', ['-v', 'info', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = /mean_volume:\s*(-?[\d.]+) dB/.exec(r.stderr || '');
  return m ? +m[1] : null;
}
/** PNG 的寬高（IHDR）。 */
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length };
}

async function makeVideo(browser) {
  const page = await browser.newPage();
  await page.goto(URL0);
  const dur = await page.evaluate(async (o) => { const sim = await import('./js/sports/badminton/auto/sim.js'); const r = sim.simulateObservations(o); return r.duration || r.frames.at(-1).t; }, SIM);
  await page.close();
  const D = Math.ceil(dur) + 2;
  const file = path.join(OUT, 'bms-test.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=25:d=${D}`, '-f', 'lavfi', '-i', `aevalsrc=exprs='0.8*sin(2*PI*2600*t)*exp(-200*mod(t\\,0.9))':s=44100:d=${D}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
  return { file, duration: D };
}

async function run(browser, W, H, vid, { full }) {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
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
    const junk = await R(() => { const t = document.querySelector('main').innerText + (document.querySelector('dialog.bm-xp')?.innerText || ''); const m = t.match(/.{0,12}\b(null|undefined|NaN)\b.{0,12}/i); return m ? m[0] : ''; });
    check(`${where}：畫面上沒有 null／undefined／NaN`, !junk, junk);
  };
  const UI = 'window.__motionlab.state.badminton.ui';
  log(`\n== ${tag} ==`);

  await page.goto(`${URL0}?sport=badminton`);
  await R(() => localStorage.clear());
  await page.goto(`${URL0}?sport=badminton`);
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  await page.waitForFunction(() => !!window.__motionlab?.state?.badminton?.ui); // 線上網站載入較慢：等羽球模組初始化完

  // ---------- 自動分析（模擬觀測＋測試影片）→ 檢查畫面 ----------
  await R(() => { const i = document.createElement('input'); i.type = 'file'; i.id = '__vid'; i.hidden = true; document.body.append(i); });
  await page.setInputFiles('#__vid', vid.file);
  // 比賽設定填「影片開始時的比分」＝模擬的片段在示範比賽裡真正開始的比分（模擬的比賽不是從 0-0 開始）
  const inj = await R(async ([ui, o]) => {
    const sim = await import('./js/sports/badminton/auto/sim.js');
    const { makeDemoMatch } = await import('./js/sports/badminton/demo.js');
    const { scoreTimeline, setScoreStr } = await import('./js/sports/badminton/rules.js');
    const { createMatch } = await import('./js/sports/badminton/model.js');
    const obs = sim.simulateObservations(o);
    const e = scoreTimeline(makeDemoMatch({ seed: 100 + o.seed }))[obs.truth.matchSlice.start];
    const auto = await eval(ui).getAuto();
    auto.state.setup = createMatch({ discipline: o.discipline, title: '自動分析（模擬資料）', mode: 'shot', startScore: { game: e.game, games: e.gamesBefore, points: e.scoreBefore } });
    await auto.inject({ ...obs, file: document.querySelector('#__vid').files[0] });
    // 切走的畫面（view 低）：找一段至少 0.6 秒的，取中間
    const runs = []; let cur = null;
    for (const f of obs.frames) { if (f.view < 0.5) { if (!cur) cur = [f.t, f.t]; else cur[1] = f.t; } else if (cur) { runs.push(cur); cur = null; } }
    const cut = runs.find(([a, b]) => b - a >= 0.6);
    return { want: setScoreStr(e), score: e.scoreBefore, cutT: cut ? (cut[0] + cut[1]) / 2 : null, cut };
  }, [UI, SIM]);
  await page.waitForSelector('#bma-review:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#bma-rv-video').readyState >= 2, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  const RV = `${UI}.auto.review.state`;
  const base = await R(() => ({ toggle: document.querySelector('#bma-rv-share-ov')?.checked, live: !!document.querySelector('#bma-live[open]'), canvas: !!document.querySelector('#bma-rv-stage canvas.bm-share-overlay'), exp: document.querySelector('#bma-rv-export')?.disabled }));
  check('檢查畫面：有「顯示標註」（預設打開）、即時數據、標註層、匯出按鈕可以按', base.toggle === true && base.live && base.canvas && base.exp === false, JSON.stringify(base));

  /** 跳到 t 並等標註畫好；回傳那一層畫的內容。 */
  async function seekAndRead(videoSel, layer, t) {
    await R(async ([sel, t]) => { const v = document.querySelector(sel); v.pause(); if (Math.abs(v.currentTime - t) < 1e-3) return; await new Promise(r => { v.addEventListener('seeked', r, { once: true }); v.currentTime = t; }); }, [videoSel, t]);
    await page.waitForTimeout(120);
    return R(([layer]) => { const l = eval(layer).last; return l ? { t: l.t, drawn: l.drawn, label: l.label, banner: l.banner, header: l.header, lab: l.ov?.label, ban: l.ov?.banner, markers: l.markers, inView: l.inView } : null; }, [layer]);
  }
  /** 一塊區域（CSS px）裡標註層不透明的像素數。 */
  const inkIn = (canvasSel, box) => R(([sel, b]) => {
    const c = document.querySelector(sel); const k = c.width / c.getBoundingClientRect().width;
    const x = Math.max(0, Math.floor(b.x * k)), y = Math.max(0, Math.floor(b.y * k)), w = Math.max(1, Math.floor(b.w * k)), hh = Math.max(1, Math.floor(b.h * k));
    const d = c.getContext('2d').getImageData(x, y, w, hh).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n;
  }, [canvasSel, box]);
  /** 核心算的 statsUpTo（同一場、同一刻）＋畫面上的即時數據。 */
  const coreAndPanel = (matchExpr, t, panelSel) => R(async ([mx, t, ps]) => {
    const { statsUpTo } = await import('./js/sports/badminton/stats.js');
    const m = eval(mx); const st = statsUpTo(m, t);
    const rows = [...document.querySelectorAll(`${ps} .bm-live-players tbody tr`)].map(tr => ({ code: tr.dataset.code, shots: +tr.querySelector('[data-k="shots"]').textContent, smashes: +tr.querySelector('[data-k="smashes"]').textContent, last: tr.querySelector('[data-k="last"]').firstChild?.textContent }));
    const mix = Object.fromEntries([...document.querySelectorAll(`${ps} .bm-mix-row`)].map(r => [r.dataset.g, [+r.querySelector('[data-k="us"]').textContent, +r.querySelector('[data-k="opp"]').textContent]]));
    return { st: { rally: st.rally, score: st.score, players: Object.fromEntries(Object.entries(st.players).map(([k, v]) => [k, { shots: v.shots, smashes: v.smashes, last: v.last }])), teams: st.teams }, rows, mix };
  }, [matchExpr, t, panelSel]);
  const panelMatches = (cp) => cp.rows.length === Object.keys(cp.st.players).length && cp.rows.every(r => { const v = cp.st.players[r.code]; return v && v.shots === r.shots && v.smashes === r.smashes && r.last === (v.shots ? (v.last || '擊球') : '—'); })
    && ['smash', 'drop', 'net', 'lift', 'drive', 'push', 'serveShort'].every(g => cp.mix[g] && cp.mix[g][0] === cp.st.teams.Us.groups[g] && cp.mix[g][1] === cp.st.teams.Opp.groups[g]);
  const headerMatches = (hd, st) => !!st.rally && hd.left[0] === `第 ${st.rally.no} 回合` && hd.left[1] === `${st.rally.shots} 拍` && hd.score[0] === st.score.us && hd.score[1] === st.score.opp && hd.game === `第 ${st.score.game} 局`;

  // ---------- 開始比分（自動分析）----------
  const firstSS = await R(async (mx) => { const { scoreTimeline, setScoreStr } = await import('./js/sports/badminton/rules.js'); return setScoreStr(scoreTimeline(eval(mx))[0]); }, `${UI}.auto.state.result.match`);
  check('開始比分（自動分析）：第一回合的 Set_Score 從設定的比分開始', firstSS === inj.want && inj.want !== '1_0-0', `${firstSS}（應為 ${inj.want}）`);

  // 找一拍：有球種、之後 1.1 秒內沒有別的拍子（標籤 1 秒後應該消失）
  const MX = `${UI}.auto.state.result.match`;
  const pick = await R((mx) => {
    const m = eval(mx); const all = m.rallies.flatMap((r, i) => r.shots.map((s, k) => ({ i, k, t: s.t, type: s.type, team: s.team, player: s.player }))).filter(x => Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
    for (let j = 1; j < all.length; j++) { const x = all[j]; if (!x.type) continue; const nx = all[j + 1]; if (!nx || nx.t > x.t + 1.15) return x; }
    return null;
  }, MX);
  check('資料：模擬的比賽有可以檢查的拍子', !!pick, JSON.stringify(pick));
  const at = await seekAndRead('#bma-rv-video', RV + '.share', pick.t + 0.05);
  check('標註：擊球時刻出現球種標籤（在擊球者的位置）', at?.drawn && at.lab && at.lab.text === pick.type && at.lab.code === `${pick.team}_${pick.player}` && at.label?.measured === true, JSON.stringify(at?.lab && { text: at.lab.text, code: at.lab.code, measured: at.label?.measured }));
  const ink = at?.label ? await inkIn('#bma-rv-stage canvas.bm-share-overlay', at.label) : 0;
  check('標註：標籤真的畫在畫面上', ink > at.label.w * at.label.h * 0.3, `${ink} px`);
  const cp1 = await coreAndPanel(MX, pick.t + 0.05, '#bma-live');
  check('標註：標頭的回合、拍數、局與比分等於核心的 statsUpTo', headerMatches(at.header, cp1.st), JSON.stringify({ header: at.header, core: { rally: cp1.st.rally && { no: cp1.st.rally.no, shots: cp1.st.rally.shots }, score: cp1.st.score } }));
  check('即時數據：每位球員的擊球、殺球、最後一拍與兩隊球種分布等於核心的值', panelMatches(cp1), JSON.stringify({ rows: cp1.rows, core: cp1.st.players }).slice(0, 300));
  await page.locator('#bma-rv-stage').screenshot({ path: path.join(OUT, `${tag}-review-label.png`) });
  const later = await seekAndRead('#bma-rv-video', RV + '.share', pick.t + 1.05);
  check('標註：1 秒後標籤消失', later?.drawn && !later.lab, JSON.stringify(later?.lab || null));
  // 回合時間：同一回合晚一點，回合時間變長、等於核心
  const cp2 = await coreAndPanel(MX, pick.t + 1.05, '#bma-live');
  check('標註：1 秒後標頭仍等於核心（回合時間跟著走）', headerMatches(later.header, cp2.st) && later.header.left[2] === `${(Math.round(cp2.st.rally.elapsed * 10) / 10)} 秒`, JSON.stringify(later.header.left));

  // 得分橫幅：一個得分方已知的回合結束時
  const endR = await R((mx) => { const { rallies } = eval(mx); const i = rallies.findIndex(r => r.winner && Number.isFinite(r.tEnd)); return i < 0 ? null : { i, tEnd: rallies[i].tEnd, w: rallies[i].winner }; }, MX);
  const bn = await seekAndRead('#bma-rv-video', RV + '.share', endR.tEnd + 0.1);
  check('標註：回合結束出現得分橫幅（我方得分／對方得分）', bn?.ban && bn.ban.winner === endR.w && !!bn.banner, JSON.stringify({ ban: bn?.ban, want: endR.w }));
  const bnInk = bn?.banner ? await inkIn('#bma-rv-stage canvas.bm-share-overlay', bn.banner) : 0;
  check('標註：橫幅畫在畫面上', bnInk > bn.banner.w * bn.banner.h * 0.5, `${bnInk} px`);
  await page.locator('#bma-rv-stage').screenshot({ path: path.join(OUT, `${tag}-review-banner.png`) });
  const bn2 = await seekAndRead('#bma-rv-video', RV + '.share', endR.tEnd + 1.35);
  check('標註：橫幅約 1.2 秒後消失', bn2 && !bn2.ban);
  const unknown = await R((mx) => { const r = eval(mx).rallies.find(r => !r.winner && Number.isFinite(r.tEnd)); return r ? r.tEnd : null; }, MX);
  if (unknown != null) { const u = await seekAndRead('#bma-rv-video', RV + '.share', unknown + 0.1); check('標註：得分方未知的回合結束時沒有橫幅', u && !u.ban); }
  // 「顯示標註」關掉
  await page.click('#bma-rv-share-ov');
  await page.waitForTimeout(100);
  check('標註：取消「顯示標註」後標註層隱藏', await R(() => document.querySelector('#bma-rv-stage canvas.bm-share-overlay').hidden));
  await page.click('#bma-rv-share-ov');
  await noOverflow('檢查畫面（標註）');
  await shot('review', true);

  // 播放：標註跟著時間更新（不只在 seek 時）
  await R(async (t) => { const v = document.querySelector('#bma-rv-video'); await new Promise(r => { v.addEventListener('seeked', r, { once: true }); v.currentTime = t; }); await v.play(); }, Math.max(0, pick.t - 1.2));
  await page.waitForTimeout(1500);
  const playing = await R(([rv]) => { const v = document.querySelector('#bma-rv-video'); const l = eval(rv).share.last; v.pause(); return { vt: v.currentTime, lt: l.t, paused: v.paused }; }, [RV]);
  check('播放中：標註的時間跟著影片走', Math.abs(playing.vt - playing.lt) < 0.25 && playing.vt > pick.t - 0.2, JSON.stringify(playing));

  // ---------- 切到特寫、重播的畫面：不畫球場線、球員代號與球種標籤 ----------
  check('資料：模擬裡有切走的畫面', inj.cutT != null, JSON.stringify(inj.cut));
  const rvInk = () => R(() => { const c = document.querySelector('#bma-rv-overlay'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  const cutR = await seekAndRead('#bma-rv-video', RV + '.share', inj.cutT);
  const cutInk = await rvInk();
  check('切走的畫面（檢查畫面）：沒有球場線與球員代號、沒有球種標籤，標頭照常', cutInk === 0 && cutR.inView === false && !cutR.label && cutR.header?.left?.length >= 1, JSON.stringify({ cutInk, inView: cutR.inView, label: !!cutR.label }));
  await page.locator('#bma-rv-stage').screenshot({ path: path.join(OUT, `${tag}-review-cut.png`) });
  const mainR = await seekAndRead('#bma-rv-video', RV + '.share', pick.t + 0.05);
  check('回到主鏡頭（檢查畫面）：球場線、球員代號與標籤又出現', (await rvInk()) > 500 && mainR.inView === true && !!mainR.label);
  // 不勾「疊上球場線與球員」時，標註層自己畫球員代號：主鏡頭有、切走沒有
  await page.click('#bma-rv-ov');
  const mk1 = await seekAndRead('#bma-rv-video', RV + '.share', pick.t + 0.05);
  const mk0 = await seekAndRead('#bma-rv-video', RV + '.share', inj.cutT);
  check('切走的畫面（標註層）：球員代號只畫在主鏡頭', mk1.markers >= 3 && mk0.markers === 0, `${mk1.markers} → ${mk0.markers}`);
  await page.click('#bma-rv-ov');
  // 最後一拍之後很快切走：標籤在切走的那一刻就消失（不等 0.8 秒）
  const early = await R(([mx, cut]) => { const m = eval(mx); const segs = m.track.segments; for (const r of m.rallies) { const s = r.shots.at(-1); if (!s || !Number.isFinite(s.t)) continue; const seg = segs.find(([a, b]) => s.t >= a && s.t <= b); if (seg && seg[1] - s.t < 0.6) return { t: seg[1] + 0.06, shot: s.t, end: seg[1] }; } return null; }, [MX, inj.cut]);
  if (early) {
    const er = await seekAndRead('#bma-rv-video', RV + '.share', early.t);
    check('切走的畫面：最後一拍的標籤在切鏡頭時就消失', er.lab && !er.label && er.inView === false, JSON.stringify({ ...early, lab: !!er.lab, label: !!er.label }));
  }
  // 匯出的合成畫面：同一套規則
  const comp = await R(async ([mx, cutT, mainT, ov]) => {
    const { drawComposite, layoutFor } = await import('./js/app/badminton-share-export.js');
    const st = eval(ov); const m = eval(mx);
    const c = document.createElement('canvas'), v = document.createElement('video');
    const out = {};
    for (const kind of ['portrait', 'landscape']) {
      const L = layoutFor(kind, 640, 360); c.width = L.W; c.height = L.H;
      const o = { match: m, cam: st.data.result.cam, nearTeam: st.data.nearTeam, layout: L, kind };
      const a = drawComposite(c.getContext('2d'), v, cutT, o), b = drawComposite(c.getContext('2d'), v, mainT, o);
      out[kind] = { cut: { markers: a.markers, label: !!a.label, inView: a.inView }, main: { markers: b.markers, label: !!b.label, inView: b.inView } };
    }
    return out;
  }, [MX, inj.cutT, pick.t + 0.05, RV]);
  check('切走的畫面（匯出的合成畫面）：直式與橫式都不畫球員代號與標籤，主鏡頭有', ['portrait', 'landscape'].every(k => comp[k].cut.markers === 0 && !comp[k].cut.label && comp[k].main.markers >= 3 && comp[k].main.label), JSON.stringify(comp));

  // ---------- 匯出標註影片（檢查畫面，直式） ----------
  const ranges = await R(async ([mx, d]) => { const { exportRanges } = await import('./js/sports/badminton/share.js'); return exportRanges(eval(mx), { duration: d }); }, [MX, vid.duration]);
  // 一個一般長度的回合（約 4–10 秒，錄製是即時的）
  const rr = ranges.filter(x => x.kind === 'rally').sort((a, b) => Math.abs(a.t1 - a.t0 - 6) - Math.abs(b.t1 - b.t0 - 6))[0];
  await page.click('#bma-rv-export');
  await page.waitForSelector('dialog.bm-xp #bm-xp-start');
  await page.selectOption('#bm-xp-range', rr.id);
  await page.click('#bm-xp-layout [data-layout="portrait"]');
  const dl0 = await R(() => ({ eta: document.querySelector('#bm-xp-eta')?.textContent || '', fmt: document.querySelector('#bm-xp-format')?.textContent || '' }));
  check('匯出：先說明錄製是即時的、預計多久、什麼格式', /錄製約需 .+秒/.test(dl0.eta) && /即時/.test(dl0.eta) && /MP4|WebM/.test(dl0.fmt), dl0.eta.slice(0, 40));
  await noOverflow('匯出對話框');
  await shot('export-dialog');
  const len = rr.t1 - rr.t0;
  const dlP = page.waitForEvent('download', { timeout: (len + 40) * 1000 });
  await page.click('#bm-xp-start');
  await page.waitForTimeout(1200);
  const mid = await R(() => ({ bar: parseFloat(document.querySelector('#bm-xp-progress i')?.style.width || '0'), status: document.querySelector('#bm-xp-status')?.textContent, cancel: !!document.querySelector('#bm-xp-cancel') }));
  check('匯出：錄製中有進度與取消按鈕', mid.bar > 0 && /錄製中/.test(mid.status) && mid.cancel, JSON.stringify(mid));
  await shot('export-running');
  const dl = await dlP;
  log(`      下載的檔名：${dl.suggestedFilename()}`);
  check('匯出：下載的檔名有正確的副檔名', /\.(mp4|webm)$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  const f1 = path.join(OUT, `${tag}-review-portrait${path.extname(dl.suggestedFilename())}`);
  await dl.saveAs(f1);
  await page.waitForSelector('#bm-xp-done');
  const p1 = probe(f1);
  log(`      直式檔案：${path.basename(f1)}，${fs.statSync(f1).size} bytes，${JSON.stringify(p1)}`);
  check('匯出（直式）：檔案不是空的、1080×1920', fs.statSync(f1).size > 20000 && p1.width === 1080 && p1.height === 1920, JSON.stringify(p1));
  check('匯出（直式）：長度接近選的範圍', Math.abs(p1.duration - len) < 0.8, `${p1.duration?.toFixed(2)} 秒，範圍 ${len.toFixed(2)} 秒`);
  const ff = firstFrameStats(f1), fv = firstFrameStats(f1, [0, 190, 1080, 600]);
  check('匯出（直式）：第一格不是空白（影片區有畫面）', ff.sd > 15 && fv.mean > 40 && fv.sd > 20, JSON.stringify({ all: { mean: +ff.mean.toFixed(1), sd: +ff.sd.toFixed(1) }, video: { mean: +fv.mean.toFixed(1), sd: +fv.sd.toFixed(1) } }));
  const vol = volumeDb(f1);
  check('匯出（直式）：有影片原本的聲音', !!p1.audio && vol != null && vol > -60, `${p1.audio} ${vol} dB`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(Math.min(len - 0.3, 1.6)), '-i', f1, '-vframes', '1', path.join(OUT, `${tag}-export-portrait-frame.png`)]);
  check('匯出：完成後說明檔名、長度與大小', await R(() => /已錄好/.test(document.querySelector('#bm-xp-done').textContent) && /MB/.test(document.querySelector('#bm-xp-done').textContent)));

  // 取消
  await page.click('#bm-xp-again');
  await page.selectOption('#bm-xp-range', 'all');
  let gotDl = false; const onDl = () => { gotDl = true; }; page.on('download', onDl);
  await page.click('#bm-xp-start');
  await page.waitForFunction(() => parseFloat(document.querySelector('#bm-xp-progress i')?.style.width || '0') > 0, null, { timeout: 20000 });
  await page.waitForTimeout(800);
  await page.click('#bm-xp-cancel');
  await page.waitForSelector('#bm-xp-cancelled', { timeout: 10000 });
  await page.waitForTimeout(1500);
  page.off('download', onDl);
  check('匯出：取消後停止錄製、沒有下載', !gotDl && await R(() => !!document.querySelector('#bm-xp-again')), String(gotDl));
  await page.click('#bm-xp-close');
  check('匯出：關閉對話框', await R(() => !document.querySelector('dialog.bm-xp')));

  // ---------- 接受 → 標記畫面 ----------
  await page.click('#bma-rv-accept');
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#bm-video').readyState >= 2, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  const TM = `window.__motionlab.state.badminton.match`;
  const tg = await R(() => ({ toggle: document.querySelector('#bm-share-ov').checked, near: document.querySelector('#bm-share-near').hidden, exp: document.querySelector('#bm-share-export').disabled, canvas: !!document.querySelector('#bm-video-stage canvas.bm-share-overlay') }));
  check('標記畫面：有「顯示標註」（預設打開）、量到位置時不問畫面下方是哪一隊、匯出可以按', tg.toggle && tg.near && !tg.exp && tg.canvas, JSON.stringify(tg));
  const at2 = await seekAndRead('#bm-video', `${UI}.share`, pick.t + 0.05);
  check('標記畫面：擊球時刻出現球種標籤（用量到的位置）', at2?.lab?.text === pick.type && at2.label?.measured === true, JSON.stringify(at2?.lab && { text: at2.lab.text, measured: at2.label?.measured }));
  const cp3 = await coreAndPanel(TM, pick.t + 0.05, '#bm-live');
  check('標記畫面：標頭與即時數據等於核心', headerMatches(at2.header, cp3.st) && panelMatches(cp3));
  await page.locator('#bm-video-card').screenshot({ path: path.join(OUT, `${tag}-tag-video.png`) });
  // 運科規格 A.4：角落常駐「自動結果為估計，可能有誤」；即時數據多一欄「移動」（估計，只算近端時段）
  const sci = await R(() => { const l = window.__motionlab.state.badminton.ui.share.last; const cells = [...document.querySelectorAll('#bm-live [data-k="dist"]')].map(td => td.textContent); return { notice: !!l?.notice, head: [...document.querySelectorAll('#bm-live thead th')].map(t => t.textContent), cells, load: !!window.__motionlab.state.badminton.match.track?.load }; });
  check('標記畫面：自動分析的比賽，影片角落常駐「自動結果為估計」', sci.notice, JSON.stringify(sci));
  // 這裡注入的是模擬的真實相機（沒有校正的誤差資訊），所以紀錄裡沒有 track.load：即時數據不多「移動」欄（有的情況在 e2e_badminton_auto.cjs 與單元測試）
  check('標記畫面：紀錄有校正資訊時才多「移動（估計）」一欄', sci.load ? (sci.head.some(t => /移動/.test(t)) && sci.cells.length === 4 && sci.cells.every(c => /^\d+±\d+$|^—$|^0$/.test(c))) : (sci.cells.length === 0 && !sci.head.some(t => /移動/.test(t))), JSON.stringify(sci));
  const later2 = await seekAndRead('#bm-video', `${UI}.share`, pick.t + 1.05);
  check('標記畫面：1 秒後標籤消失', later2 && !later2.lab);
  const tcut = await seekAndRead('#bm-video', `${UI}.share`, inj.cutT);
  check('標記畫面：切走的畫面不畫球員代號與標籤（主鏡頭時有）', tcut.inView === false && tcut.markers === 0 && !tcut.label && at2.markers >= 3, JSON.stringify({ cut: tcut.markers, main: at2.markers }));
  check('標記畫面：比分列與紀錄帶著影片開始時的比分', await R(([w]) => { const { meta } = window.__motionlab.state.badminton.match; return !!meta.startScore && document.querySelector('#bm-scorebar').textContent.length > 0; }, [inj.want]));
  // 「顯示標註」關掉後重新整理也記得
  await page.click('#bm-share-ov');
  check('標記畫面：取消「顯示標註」後標註層隱藏、即時數據還在', await R(() => document.querySelector('#bm-video-stage canvas.bm-share-overlay').hidden && document.querySelectorAll('#bm-live .bm-live-players tbody tr').length === 4));
  await page.click('#bm-share-ov');
  await noOverflow('標記畫面（標註）');
  await shot('tag', true);

  // 橫式匯出（標記畫面）
  if (full || W >= 1000) {
    await page.click('#bm-share-export');
    await page.waitForSelector('dialog.bm-xp #bm-xp-start');
    await page.selectOption('#bm-xp-range', rr.id);
    await page.click('#bm-xp-layout [data-layout="landscape"]');
    const dlP2 = page.waitForEvent('download', { timeout: (len + 40) * 1000 });
    await page.click('#bm-xp-start');
    const dl2 = await dlP2;
    check('匯出（橫式）：檔名有副檔名', /\.(mp4|webm)$/.test(dl2.suggestedFilename()), dl2.suggestedFilename());
    const f2 = path.join(OUT, `${tag}-tag-landscape${path.extname(dl2.suggestedFilename())}`);
    await dl2.saveAs(f2);
    await page.waitForSelector('#bm-xp-done');
    const p2 = probe(f2);
    log(`      橫式檔案：${path.basename(f2)}，${fs.statSync(f2).size} bytes，${JSON.stringify(p2)}`);
    check('匯出（橫式）：檔案不是空的、和影片同比例（1280×720）', fs.statSync(f2).size > 20000 && p2.width === 1280 && p2.height === 720, JSON.stringify(p2));
    check('匯出（橫式）：長度接近選的範圍', Math.abs(p2.duration - len) < 0.8, `${p2.duration?.toFixed(2)} / ${len.toFixed(2)}`);
    const fl = firstFrameStats(f2);
    check('匯出（橫式）：第一格不是空白', fl.mean > 40 && fl.sd > 20, JSON.stringify({ mean: +fl.mean.toFixed(1), sd: +fl.sd.toFixed(1) }));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(Math.min(len - 0.3, 1.6)), '-i', f2, '-vframes', '1', path.join(OUT, `${tag}-export-landscape-frame.png`)]);
    await page.click('#bm-xp-close');
  }

  // ---------- 分析頁：總結卡、匯出按鈕 ----------
  await page.click('#view-bm-tag .bm-tabs [data-go="bmanalysis"]');
  await page.waitForSelector('#view-bm-analysis:not([hidden]) #bm-sec-share');
  const an = await R(() => ({ make: !!document.querySelector('#bm-card-make'), xp: document.querySelector('#bm-xp-open')?.disabled, jump: !!document.querySelector('.bm-jump [data-jump="share"]:not([hidden])') }));
  check('分析頁：有「產生總結卡」與「匯出標註影片」（有影片時可以按）', an.make && an.xp === false && an.jump, JSON.stringify(an));
  const dlC = page.waitForEvent('download', { timeout: 20000 });
  await page.click('#bm-card-make');
  const dc = await dlC;
  check('總結卡：檔名是 .png', /\.png$/.test(dc.suggestedFilename()), dc.suggestedFilename());
  const fc = path.join(OUT, `${tag}-card.png`);
  await dc.saveAs(fc);
  const ps = pngSize(fc);
  check('總結卡：下載的是 1080×1350 的 PNG', ps && ps.width === 1080 && ps.height === 1350 && ps.bytes > 30000, JSON.stringify(ps));
  check('總結卡：畫面上有預覽', await R(() => { const i = document.querySelector('#bm-card-out img'); return !!i && i.naturalWidth === 1080; }));
  const cardTxt = await R(async (mx) => { const { summaryCardData } = await import('./js/sports/badminton/share.js'); const d = summaryCardData(eval(mx)); return { auto: d.hasAuto, rallies: d.rallies }; }, TM);
  check('總結卡：自動分析的比賽標示「球種是建議值」', cardTxt.auto === true);
  await noOverflow('分析頁（分享）');
  await page.locator('#bm-sec-share').screenshot({ path: path.join(OUT, `${tag}-analysis-share.png`) });
  await page.click('#bm-xp-open');
  await page.waitForSelector('dialog.bm-xp #bm-xp-start');
  check('分析頁：「匯出標註影片」打開同一個對話框', await R(() => document.querySelectorAll('#bm-xp-range option').length >= 3));
  await page.click('#bm-xp-close');

  // ---------- 手動標記的比賽（沒有量到位置）：固定位置的標籤 ----------
  const manualJson = await R((mx) => {
    const m = JSON.parse(JSON.stringify(eval(mx)));
    delete m.track; m.id = `${m.id}-manual`; m.meta.title = '手動標記測試';
    for (const r of m.rallies) { delete r.auto; for (const s of r.shots) delete s.auto; }
    return JSON.stringify(m);
  }, TM);
  fs.writeFileSync(path.join(OUT, 'bms-manual.json'), manualJson);
  await page.click('#btn-home');
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  await page.waitForFunction(() => !!window.__motionlab?.state?.badminton?.ui); // 線上網站載入較慢：等羽球模組初始化完
  await page.setInputFiles('#bm-import', path.join(OUT, 'bms-manual.json'));
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  await page.setInputFiles('#bm-video-reattach', vid.file);
  await page.waitForFunction(() => document.querySelector('#bm-video').readyState >= 2, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  const man = await R(() => ({ near: !document.querySelector('#bm-share-near').hidden, btns: document.querySelectorAll('#bm-share-near [data-near]').length, auto: window.__motionlab.state.badminton.match.rallies.some(r => r.auto), track: !!window.__motionlab.state.badminton.match.track }));
  check('手動標記：沒有量到位置時可以選「畫面下方是哪一隊」', man.near && man.btns === 2 && !man.auto && !man.track, JSON.stringify(man));
  const at3 = await seekAndRead('#bm-video', `${UI}.share`, pick.t + 0.05);
  const manSci = await R(() => ({ drawn: !!window.__motionlab.state.badminton.ui.share.last?.drawn, notice: !!window.__motionlab.state.badminton.ui.share.last?.notice, dist: !!document.querySelector('#bm-live [data-k="dist"]') }));
  check('手動標記：沒有自動結果時不畫「自動結果為估計」、即時數據沒有「移動」欄', manSci.drawn && !manSci.notice && !manSci.dist, JSON.stringify(manSci));
  const stageH = await R(() => document.querySelector('#bm-video-stage').getBoundingClientRect().height);
  const cy = at3?.label ? at3.label.y + at3.label.h / 2 : -1;
  const nearIsUs = pick.team === 'Us';
  check('手動標記：標籤放在擊球者那一半場的固定位置（我方在下方）', at3?.lab?.text === pick.type && at3.label.measured === false && (nearIsUs ? cy > stageH / 2 : cy < stageH / 2), JSON.stringify({ team: pick.team, cy, stageH }));
  await page.click('#bm-share-near [data-near="Opp"]');
  await page.waitForTimeout(150);
  const at4 = await R(() => window.__motionlab.state.badminton.ui.share.last);
  const cy4 = at4?.label ? at4.label.y + at4.label.h / 2 : -1;
  check('手動標記：改成「畫面下方是對方」後標籤換到另一半', at4?.label && (nearIsUs ? cy4 < stageH / 2 : cy4 > stageH / 2), JSON.stringify({ cy4 }));
  await page.click('#bm-share-near [data-near="Us"]');
  const bn3 = await seekAndRead('#bm-video', `${UI}.share`, endR.tEnd + 0.1);
  check('手動標記：回合結束一樣有得分橫幅', bn3?.ban?.winner === endR.w);
  await page.locator('#bm-video-card').screenshot({ path: path.join(OUT, `${tag}-manual-video.png`) });
  await noOverflow('標記畫面（手動標記）');

  // ---------- 新比賽：比賽設定填「影片開始時的比分」14:13 ----------
  await page.click('#btn-home');
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  await page.waitForFunction(() => !!window.__motionlab?.state?.badminton?.ui); // 線上網站載入較慢：等羽球模組初始化完
  await page.setInputFiles('#bm-video-input', vid.file);
  await page.waitForSelector('#view-bm-setup:not([hidden]) #bm-startscore');
  check('比賽設定：有「影片開始時的比分」（局數、比分），預設第 1 局 0：0', await R(() => { const f = document.querySelector('#bm-setup-host form'); return f.elements.ssGame.value === '1' && f.elements.ssUs.value === '0' && f.elements.ssOpp.value === '0'; }));
  await page.fill('#bm-setup-host input[name="title"]', '開始比分測試');
  await page.fill('#bm-setup-host input[name="ssUs"]', '22');
  await page.fill('#bm-setup-host input[name="ssOpp"]', '5');
  await page.click('#bm-setup-save');
  await page.waitForTimeout(200);
  const rej = await R(() => ({ still: !document.querySelector('#view-bm-setup').hidden, err: document.querySelector('#bm-setup-host .err')?.textContent || '' }));
  check('比賽設定：不合理的比分（21 分制的 22:5）擋下來並說明', rej.still && /22-5/.test(rej.err), rej.err);
  await page.fill('#bm-setup-host input[name="ssUs"]', '14');
  await page.fill('#bm-setup-host input[name="ssOpp"]', '13');
  check('比賽設定：不是 0：0 時開局改成「影片第一球」並說明奇偶站位', await R(() => [...document.querySelectorAll('#bm-setup-host h3')].some(x => x.textContent === '影片第一球')));
  await noOverflow('比賽設定（開始比分）');
  await page.locator('#bm-setup-host').screenshot({ path: path.join(OUT, `${tag}-setup-startscore.png`) });
  await page.click('#bm-setup-save');
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#bm-video').readyState >= 2, null, { timeout: 20000 });
  const sb = await R(() => document.querySelector('#bm-scorebar').innerText.replace(/\s+/g, ' '));
  check('開始比分：標記畫面的比分列是 14：13、我方從右區發球', /14\s*:\s*13/.test(sb) || /14 13/.test(sb), sb.slice(0, 80));
  await R(async () => { const v = document.querySelector('#bm-video'); await new Promise(r => { v.addEventListener('seeked', r, { once: true }); v.currentTime = 2.0; }); });
  await page.click('#bm-hit');
  await page.waitForTimeout(200);
  const hs = await seekAndRead('#bm-video', `${UI}.share`, 2.1);
  check('開始比分：影片上的標頭是 第 1 局 14：13', hs?.header?.game === '第 1 局' && hs.header.score[0] === 14 && hs.header.score[1] === 13 && hs.header.left[0] === '第 1 回合', JSON.stringify(hs?.header));
  const csv1 = await R(async () => { const { ralliesCsv } = await import('./js/sports/badminton/export.js'); return ralliesCsv(window.__motionlab.state.badminton.match).replace(/^\uFEFF/, '').split('\r\n')[1].split(',')[0]; });
  check('開始比分：第一回合的 Set_Score 是 1_14-13', csv1 === '1_14-13', csv1);
  await page.locator('#bm-video-card').screenshot({ path: path.join(OUT, `${tag}-startscore-video.png`) });

  check('沒有主控台錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

/** 不支援 MediaRecorder 的瀏覽器：按鈕停用並說明。 */
async function runNoRecorder(browser, vid) {
  const context = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 1, hasTouch: true });
  await context.addInitScript(() => { try { delete window.MediaRecorder; } catch { /* 忽略 */ } window.MediaRecorder = undefined; });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !NOISE.some(r => r.test(m.text()))) errors.push(m.text()); });
  log('\n== 不支援 MediaRecorder ==');
  await page.goto(`${URL0}?sport=badminton`);
  await page.waitForSelector('#bm-saved-card:not([hidden])');
  await page.waitForFunction(() => !!window.__motionlab?.state?.badminton?.ui); // 線上網站載入較慢：等羽球模組初始化完
  await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = '__vid'; i.hidden = true; document.body.append(i); });
  await page.setInputFiles('#__vid', vid.file);
  await page.evaluate(async (o) => { const sim = await import('./js/sports/badminton/auto/sim.js'); const auto = await window.__motionlab.state.badminton.ui.getAuto(); await auto.inject({ ...sim.simulateObservations(o), file: document.querySelector('#__vid').files[0] }); }, SIM);
  await page.waitForSelector('#bma-review:not([hidden])');
  const st = await page.evaluate(() => ({ dis: document.querySelector('#bma-rv-export').disabled, note: document.querySelector('#bma-rv-share-note').textContent, hidden: document.querySelector('#bma-rv-share-note').hidden }));
  check('不支援 MediaRecorder：匯出按鈕停用並說明原因', st.dis && !st.hidden && /MediaRecorder/.test(st.note), st.note.slice(0, 50));
  check('不支援 MediaRecorder：其他功能照常（沒有錯誤）', errors.length === 0, errors.slice(0, 2).join(' | '));
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const vid = await makeVideo(browser);
  log(`測試影片：${vid.file}（${vid.duration} 秒）`);
  for (const [i, [W, H]] of VIEWPORTS.entries()) await run(browser, W, H, vid, { full: i === 0 });
  await runNoRecorder(browser, vid);
  await browser.close();
  log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
