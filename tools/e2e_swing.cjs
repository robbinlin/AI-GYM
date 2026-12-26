// 端對端：三個揮擊運動（docs/swing-sports/SPEC.md 12.3 的 E1–E14）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_swing.cjs <golf|basketball|baseball> [demo|video] [輸出資料夾]
//   video 模式另外要 CLIPS=<資料夾>：kin30.webm（30 fps 的揮桿）、kin_slow4.webm（同一批影格、時間軸拉長 4 倍）、noperson.webm、squat.webm。
//   影片只在本機測試用，不放進版本庫（docs/PLATFORM.md 第 11 節）。VIEWPORTS 預設 "400x860,1280x900"。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const [SPORT = 'golf', MODE = 'demo', OUT0] = process.argv.slice(2);
const OUT = OUT0 || fs.mkdtempSync(path.join(os.tmpdir(), `e2e-${SPORT}-`));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
const CLIPS = process.env.CLIPS || '';
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };
const VIEWS = { golf: ['front', 'side'], basketball: ['side', 'front'], baseball: ['front'] };
const MAIN = { golf: 'IMP', basketball: 'REL', baseball: 'CT' };

async function waitState(page, pred, ms = 60000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await page.evaluate(pred, SPORT); if (v) return v; await page.waitForTimeout(250); } return null; }

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, reducedMotion: 'reduce', acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  // 高爾夫已經是 beta（這段對它沒有作用）；籃球投籃還是 planned（不上線），測試時把 manifest 的回應改成 beta
  // （和 tools/e2e_platform.cjs 的做法一樣）。設 NO_BETA_OVERRIDE=1 可以關掉
  if (!process.env.NO_BETA_OVERRIDE) await ctx.route(`**/js/sports/${SPORT}/manifest.js`, async (route) => { const res = await route.fetch(); route.fulfill({ response: res, body: (await res.text()).replace("status: 'planned'", "status: 'beta'") }); });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errors.push('console: ' + m.text()); });
  const R = (fn, arg) => page.evaluate(fn, arg);
  const tag = `${SPORT} ${W}×${H}`;
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  const st = () => R((id) => { const s = window.__motionlab.state[id]; return s ? { view: s.view, n: s.res?.reps?.length, ok: s.res?.ok, error: s.error } : null; }, SPORT);
  await page.goto(`${URL0}?sport=${SPORT}`);
  await page.waitForSelector(`#${SPORT}-settings`, { timeout: 20000 });
  // E1：只顯示這個運動的設定；重新整理後記得上次的運動與設定
  const v2 = VIEWS[SPORT][VIEWS[SPORT].length - 1];
  await page.selectOption(`#${SPORT}-settings [data-swing-field=view]`, v2);
  await page.reload();
  await page.waitForSelector(`#${SPORT}-settings`);
  const kept = await R((id) => ({ view: document.querySelector(`#${id}-settings [data-swing-field=view]`).value, others: [...document.querySelectorAll('#sport-home form')].length, url: new URL(location.href).searchParams.get('sport') }), SPORT);
  check(`${tag} E1 重新整理後記得運動與設定`, kept.view === v2 && kept.others === 1 && kept.url === SPORT, JSON.stringify(kept));
  await page.selectOption(`#${SPORT}-settings [data-swing-field=view]`, VIEWS[SPORT][0]);
  check(`${tag} E1 首頁不溢出`, (await overflow()) <= 0);
  if (MODE === 'demo') await demoFlow(page, tag, R, st, overflow, W);
  else await videoFlow(page, tag, R, st);
  check(`${tag} 沒有主控台錯誤`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
}

async function demoFlow(page, tag, R, st, overflow, W) {
  await page.click('#btn-demo');
  const s = await waitState(page, (id) => window.__motionlab.state[id]?.view === 'result' && window.__motionlab.state[id]);
  const info = await st();
  check(`${tag} E2 看示範 → 結果頁`, !!s && info.ok && info.n >= 3, JSON.stringify(info));
  const counts = await R((id) => ({ ev: document.querySelectorAll(`#view-${id}-result [data-swing-ev]:not([disabled])`).length, rows: document.querySelectorAll(`#view-${id}-result [data-swing-metric]`).length, num: [...document.querySelectorAll(`#view-${id}-result [data-swing-metric] td.mono`)].filter(td => !td.textContent.startsWith('量不到')).length }), SPORT);
  check(`${tag} E2 事件與指標表都有內容`, counts.ev >= 3 && counts.rows >= 5 && counts.num >= 3, JSON.stringify(counts));
  check(`${tag} E2 結果頁不溢出`, (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: path.join(OUT, `${SPORT}-result-${W}.png`), fullPage: true });
  // E14：減少動態效果時不自動播放
  check(`${tag} E14 不自動播放`, await R(() => !document.querySelector('.pplayer video') || document.querySelector('.pplayer video').paused) && (await R(() => document.querySelector('[data-pp=play]').getAttribute('aria-pressed'))) === 'false');
  if (SPORT === 'golf') await golfScience(page, tag, R, overflow);
  // E6：示範資料的指標和答案（truth）差在容許值內
  const e6 = await R(async (id) => {
    const st = window.__motionlab.state[id];
    const res = st.res;
    if (id === 'golf') {
      const m = await import('./js/sports/golf/demo.js');
      const spec = { view: res.view.declared, fps: 120, noisePx: 1.2, noise: 0.01, seed: 5, swings: [{}, { tBack: 0.92, tDown: 0.27, shTurn: 95, hipTurn: 48 }, { tBack: 0.70, tDown: 0.30, shTurn: 78, hipTurn: 50, hipSwayTop: 0.07 }, { tBack: 0.88, tDown: 0.29, shTurn: 92, hipTurn: 44, spineImpD: -9, hipToBall: 0.06 }, { tBack: 0.80, tDown: 0.26, shTurn: 88, hipTurn: 42 }] };
      const T = m.golfTruth(spec);
      const keys = res.view.declared === 'side' ? ['tDown', 'spineAD', 'spineImp'] : ['tDown', 'shTurn', 'hipTurn', 'sideTiltImp'];
      let worst = 0; for (const [k, r] of res.reps.entries()) for (const key of keys) { const v = r.mq[key].raw; const tol = key === 'tDown' ? 2.5 / 120 : key.endsWith('Turn') ? 8 : 5; worst = Math.max(worst, Math.abs(v - T[k][key]) / tol); }
      return worst;
    }
    if (id === 'basketball') {
      const m = await import('./js/sports/basketball/demo.js');
      const spec = { view: res.view.declared, fps: 120, noisePx: 1.2, noise: 0.01, seed: 8, shots: [{}, { dtApex: 0.0 }, { dtApex: -0.06, relElev: 58 }, { jump: 0.22 }, { dtApex: 0.05, spUp: 0.25 }, { relElev: 65 }, { hold: 0, jump: 0.2 }, { dtApex: -0.02 }] };
      const T = m.shotTruth(spec);
      // 示範資料有 1.2 px 雜訊：dtApex 用單元測試「有雜訊」的容許值（2 格以上）
      let worst = 0; for (const [k, r] of res.reps.entries()) for (const key of ['dtApex', 'jumpH', 'relKnee']) { const v = r.mq[key].raw, t = T[k][key]; if (t == null) continue; const tol = key === 'dtApex' ? 0.03 : key === 'jumpH' ? 3 : 5; worst = Math.max(worst, Math.abs(v - t) / tol); }
      return worst;
    }
    return 0;
  }, SPORT);
  check(`${tag} E6 示範資料的指標和答案的差在容許值內`, e6 <= 1, `最差 ${e6.toFixed(2)} 倍容許值`);
  // E4：逐格、點事件、點指標列
  const t0 = await R(() => Number(document.querySelector('.pplayer-seek').value));
  await page.click('[data-pp=next]'); await page.waitForTimeout(150);
  const t1 = await R(() => Number(document.querySelector('.pplayer-seek').value));
  await page.click('[data-pp=prev]'); await page.waitForTimeout(150);
  const t2 = await R(() => Number(document.querySelector('.pplayer-seek').value));
  check(`${tag} E4 下一格／上一格`, t1 > t0 && t2 < t1 && Math.abs(t2 - t0) < 0.02, `${t0} ${t1} ${t2}`);
  const evKey = await R(() => [...document.querySelectorAll('[data-swing-ev]:not([disabled])')][1].dataset.swingEv);
  await page.click(`[data-swing-ev="${evKey}"]`); await page.waitForTimeout(200);
  const evOk = await R(([id, k]) => { const s = window.__motionlab.state[id]; const r = s.res.reps[s.sel?.rep ?? 0]; return Math.abs(Number(document.querySelector('.pplayer-seek').value) - r.events[k].t) < 0.01; }, [SPORT, evKey]);
  check(`${tag} E4 點事件跳到那一格`, evOk);
  const mk = await R(() => [...document.querySelectorAll('[data-swing-metric].swing-ok')][0]?.dataset.swingMetric);
  await page.click(`[data-swing-metric="${mk}"]`); await page.waitForTimeout(200);
  const mOk = await R(([id, k]) => { const s = window.__motionlab.state[id]; const r = s.res.reps[s.sel?.rep ?? 0]; const q = r.mq[k], S = s.res.segments[r.seg].S; return Math.abs(Number(document.querySelector('.pplayer-seek').value) - (S.t0 + q.frame / S.fps)) < 0.01; }, [SPORT, mk]);
  check(`${tag} E4 點指標列跳到量測格`, mOk, mk);
  // E5：移除、補回、移格、還原
  const n0 = (await st()).n;
  const tMain = await R((id) => { const s = window.__motionlab.state[id]; return s.res.reps[0].t; }, SPORT);
  await page.click('[data-swing-rep="0"]'); await page.click('[data-swing="remove"]'); await page.waitForTimeout(300);
  const n1 = (await st()).n;
  await R((t) => window.__motionlab.state, null);
  // 補回：把播放位置移到原本的主要事件，按「在目前時間補一次」
  await page.evaluate((t) => { const s = document.querySelector('.pplayer-seek'); s.value = String(t); s.dispatchEvent(new Event('input')); }, tMain);
  await page.click('[data-swing="add"]'); await page.waitForTimeout(300);
  const n2 = (await st()).n;
  check(`${tag} E5 移除一次、補回`, n1 === n0 - 1 && n2 === n0, `${n0} → ${n1} → ${n2}`);
  await page.click('[data-swing-rep="1"]');
  const ev2 = MAIN[SPORT];
  const before = await R(([id, k]) => window.__motionlab.state[id].res.reps[1].events[k].t, [SPORT, ev2]);
  await page.click(`[data-swing-ev="${ev2}"]`); await page.click('[data-swing="ev-next"]'); await page.waitForTimeout(300);
  const after = await R(([id, k]) => { const r = window.__motionlab.state[id].res.reps[1]; return { t: r.events[k].t, manual: r.manual, label: document.querySelector('[data-swing-rep="1"]').textContent }; }, [SPORT, ev2]);
  check(`${tag} E5 事件往後移一格（標手動）`, after.t > before && after.manual && after.label.includes('手動'), JSON.stringify(after));
  await page.click('[data-swing="reset-all"]'); await page.waitForTimeout(300);
  const reset = await R((id) => { const r = window.__motionlab.state[id].res; return { manual: r.reps.some(x => x.manual), n: r.reps.length }; }, SPORT);
  check(`${tag} E5 還原全部手動修正`, !reset.manual && reset.n === n0, JSON.stringify(reset));
  if (SPORT === 'golf') {
    // 起桿只能手動確認：確認之後節奏才有數字
    await page.click('[data-swing-rep="0"]'); await page.click('[data-swing-ev="TA"]');
    const tBefore = await R(() => document.querySelector('[data-swing-metric="tempo"] td.mono').textContent);
    await page.click('[data-swing="ev-confirm"]'); await page.waitForTimeout(300);
    const tAfter = await R(() => document.querySelector('[data-swing-metric="tempo"] td.mono').textContent);
    check(`${tag} 起桿確認之後才算節奏`, tBefore.startsWith('量不到') && /: 1/.test(tAfter), `${tBefore} → ${tAfter}`);
  }
  if (SPORT === 'basketball') {
    // E12：手動標進球，一致性區塊出現分組
    for (let i = 0; i < 8; i++) { await page.click(`[data-swing-rep="${i}"]`); await page.click(`[data-swing-made="${i < 4 ? 'true' : 'false'}"]`); await page.waitForTimeout(150); }
    const g = await R(() => ({ note: document.querySelector('[data-swing=made-note]')?.textContent || '', groups: !!document.querySelector('[data-swing=made-groups]') }));
    check(`${tag} E12 進球標記：每邊不到 5 球時不分組、有說明`, !g.groups && /進 4 球、沒進 4 球/.test(g.note), g.note);
  }
  // E3：切換視角，指標表只列該視角的指標
  await page.click('#btn-home');
  const v2 = VIEWS[SPORT][1];
  if (v2) {
    await page.selectOption(`#${SPORT}-settings [data-swing-field=view]`, v2);
    await page.click('#btn-demo');
    await waitState(page, (id) => window.__motionlab.state[id]?.view === 'result' && window.__motionlab.state[id].res?.view.declared !== window.__motionlab.state[id].res?.foo);
    const rows = await R((id) => { const s = window.__motionlab.state[id]; const shown = [...document.querySelectorAll('[data-swing-metric]')].map(e => e.dataset.swingMetric); return { declared: s.res.view.declared, shown, keys: s.res.metricKeys }; }, SPORT);
    check(`${tag} E3 換視角：指標表只列這個視角的指標`, rows.declared === v2 && rows.shown.join() === rows.keys.join(), JSON.stringify(rows).slice(0, 200));
  }
  if (SPORT === 'golf') {
    // G7b：後方視角＋填了身高，展開所有「公式」，整個新區塊與定格仍然沒有評價字眼；後方的 3D 轉角在定格上標「參考」；公分數帶 ±
    await page.click('#btn-home');
    await page.fill('#golf-settings [data-swing-field=heightCm]', '172'); await page.dispatchEvent('#golf-settings [data-swing-field=heightCm]', 'change');
    await page.selectOption('#golf-settings [data-swing-field=view]', 'side');
    await page.click('#btn-demo');
    await waitState(page, (id) => window.__motionlab.state[id]?.view === 'result' && window.__motionlab.state[id].res?.view.declared === 'side');
    await page.waitForTimeout(300);
    const sv = await R(() => {
      for (const d of document.querySelectorAll('#view-golf-result details')) d.open = true;
      const gv = window.__motionlab.state.golf.golfView;
      const top = gv.freeze.show(0) && [...document.querySelectorAll('.freeze-box')].map(e => e.textContent);
      const imp = gv.freeze.show(1) && [...document.querySelectorAll('.freeze-box')].map(e => e.textContent);
      gv.freeze.hide();
      const text = ['#golf-summary', '#golf-numbers', '#golf-3d', '#golf-kinseq', '#golf-history'].map(s => document.querySelector(s)?.innerText || '').join('\n');
      return { top, imp, text, cm: [...document.querySelectorAll('[data-golf-num] .est-estimate')].length, hand: document.querySelector('[data-golf=hand-speed]')?.textContent || '' };
    });
    check(`${tag} G7b 後方：頂點定格的 3D 轉角標「參考」`, sv.top.length >= 2 && sv.top.every(t => /（參考）/.test(t)), sv.top.join(' | '));
    check(`${tag} G7b 填了身高：公分數與手速帶 ±（估計）`, sv.cm >= 1 && /±/.test(sv.hand), `${sv.cm} ${sv.hand.slice(0, 60)}`);
    const hits2 = (sv.text + sv.top.join(' ') + sv.imp.join(' ')).replace(/幀率不足/g, '').match(/矯正|建議|太|不足/g);
    check(`${tag} G7b 後方＋身高＋展開：沒有評價字眼`, !hits2, (hits2 || []).join());
    await page.click('#btn-home');
    await page.fill('#golf-settings [data-swing-field=heightCm]', ''); await page.dispatchEvent('#golf-settings [data-swing-field=heightCm]', 'change');
    await page.click('#btn-demo');
    await waitState(page, (id) => window.__motionlab.state[id]?.view === 'result');
  }
  // E11：CSV 下載、複製文字摘要
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }).catch(() => null), page.click('[data-swing="csv"]')]);
  let csv = '';
  if (dl) { const p = path.join(OUT, `${SPORT}.csv`); await dl.saveAs(p); csv = fs.readFileSync(p, 'utf8'); }
  check(`${tag} E11 下載 CSV`, /^\uFEFF"次","時間\(秒\)"/.test(csv) && csv.split('\r\n').length >= 4, csv.slice(0, 60));
  await page.click('[data-swing="copy"]'); await page.waitForTimeout(200);
  const copied = await R((id) => window.__motionlab.state[id].lastCopy || '', SPORT);
  check(`${tag} E11 複製文字摘要`, copied.includes('第 1 次'), copied.slice(0, 60));
  // 全部移除之後還有「還原全部手動修正」（第一輪審查：移除唯一的一次會卡住）
  for (let k = 0; k < 12; k++) { const n = (await st()).n; if (!n) break; await page.click('[data-swing-rep="0"]'); await page.click('[data-swing="remove"]'); await page.waitForTimeout(250); }
  const empty = await R(() => !!document.querySelector('[data-swing="reset-all"]'));
  if (empty) { await page.click('[data-swing="reset-all"]'); await page.waitForTimeout(300); }
  const restored = (await st()).n;
  check(`${tag} 全部移除後可以還原`, empty && restored >= 3, `${empty} ${restored}`);
  // 切到別的運動再切回來
  await page.click('#btn-home');
  await R(() => window.__motionlab.setSport('tennis')); await page.waitForTimeout(500);
  await R((id) => window.__motionlab.setSport(id), SPORT); await page.waitForTimeout(500);
  await page.click('#btn-demo');
  const back = await waitState(page, (id) => window.__motionlab.state[id]?.view === 'result' && window.__motionlab.state[id].res?.reps?.length);
  check(`${tag} 切到別的運動再切回來，示範照常`, !!back && !!(await R((id) => document.querySelector(`#view-${id}-result`) && !document.querySelector(`#view-${id}-result`).hidden, SPORT)));
}

// 高爾夫的新呈現（docs/SPORTS_SCIENCE_SPEC.md A.7、B.3、D.2 驗收 2–4）：3D 人形、示意球桿、兩次定格、數字總表、動力鏈與手速、紀錄與對照、
// 參考骨架與總評維持隱藏、畫面上沒有評價字眼（「幀率不足」是事實陳述，先拿掉再檢查）。
async function golfScience(page, tag, R, overflow) {
  await R(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('motionlab.golf.history.')) localStorage.removeItem(k); });
  const g = await R(() => {
    const gv = window.__motionlab.state.golf.golfView;
    return { cards: ['numbers', '3d', 'kinseq', 'history'].filter(k => document.querySelector(`#golf-${k}`)), viewer: gv?.viewer?.info?.() || null, legend: document.querySelector('[data-golf=club-legend]')?.textContent || '',
      oneline: document.querySelector('[data-golf=oneline]')?.textContent || '', nums: [...document.querySelectorAll('[data-golf-num]')].map(e => e.dataset.golfNum),
      verdict: !!document.querySelector('[data-golf=verdict]'), kin: !!document.querySelector('#golf-kinseq .kinseq'), hand: document.querySelector('[data-golf=hand-speed]')?.textContent || '',
      gapPm: document.querySelector('[data-golf=gap-pm]')?.textContent || '', demoSeq: document.querySelector('[data-golf=demo-seq]')?.textContent || '' };
  });
  check(`${tag} G1 高爾夫的新區塊都在（數字總表、3D、動力鏈、紀錄）`, g.cards.length === 4, g.cards.join());
  check(`${tag} G2 3D 人形：只有本人（參考骨架隱藏）、示意球桿畫出來`, g.viewer && g.viewer.you && !g.viewer.ref && g.viewer.props[0].visible, JSON.stringify(g.viewer));
  check(`${tag} G2 示意球桿的圖例`, g.legend.includes('示意球桿：依雙手方向畫的，不是偵測到的'), g.legend);
  await page.click('[data-golf=club-toggle]'); await page.waitForTimeout(100);
  const off = await R(() => window.__motionlab.state.golf.golfView.viewer.info().props[0]);
  check(`${tag} G2 示意球桿可以關掉`, off.on === false && off.visible === false, JSON.stringify(off));
  await page.click('[data-golf=club-toggle]');
  await page.click('#golf-3d [data-view="side"]'); await page.waitForTimeout(100);
  check(`${tag} G2 四個視角可以切換`, (await R(() => window.__motionlab.state.golf.golfView.viewer.info().view)) === 'side' && (await R(() => document.querySelectorAll('#golf-3d [data-view]').length)) === 4);
  check(`${tag} G4 數字總表：轉肩、轉髖、頭部位移、上桿、下桿、節奏`, ['shTurn', 'hipTurn', 'headSwayTop', 'tBack', 'tDown', 'tempo'].every(k => g.nums.includes(k)), g.nums.join());
  check(`${tag} G4 一行中性摘要`, /^這一桿：轉肩 \d+°/.test(g.oneline), g.oneline);
  check(`${tag} G4 總評維持隱藏`, !g.verdict);
  check(`${tag} G5 動力鏈時間條；沒填身高時手速寫「填身高後顯示」`, g.kin && /不是拍頭／桿頭速度/.test(g.hand) && /填身高後顯示/.test(g.hand), g.hand);
  check(`${tag} G5 間隔帶 ±（±1 格的毫秒數）；示範資料的順序標「模擬資料」`, /±1 格（這段影片 ±8 毫秒）/.test(g.gapPm) && /^模擬資料/.test(g.demoSeq), `${g.gapPm} | ${g.demoSeq}`);
  // G3：自動定格——播到上桿頂點前一點，按播放，等它停下來
  const tTop = await R(() => { const s = window.__motionlab.state.golf; return s.res.reps[s.sel?.rep ?? 0].events.TOP.t; });
  await page.evaluate((t) => { const s = document.querySelector('.pplayer-seek'); s.value = String(t - 0.08); s.dispatchEvent(new Event('input')); }, tTop);
  await page.click('[data-pp=play]');
  let fr = null;
  for (let k = 0; k < 40 && !fr; k++) { await page.waitForTimeout(100); fr = await R(() => window.__motionlab.state.golf.golfView.freeze.frozen); }
  const boxes = await R(() => [...document.querySelectorAll('.freeze-box')].map(e => e.textContent));
  check(`${tag} G3 播到上桿頂點自動定格`, fr && Math.abs(fr.t - tTop) < 1e-6 && fr.i === 0, JSON.stringify(fr));
  check(`${tag} G3 頂點的標註：轉肩、轉髖，帶「還沒有用實拍影片檢查過」`, boxes.some(b => b.includes('轉肩')) && boxes.some(b => b.includes('轉髖')) && boxes.some(b => b.includes('還沒有用實拍影片檢查過')), boxes.join(' | ').slice(0, 200));
  const lay = await R(() => { const L = window.__motionlab.state.golf.golfView.freeze.last; let clash = false; for (let a = 0; a < L.boxes.length; a++) for (let b = a + 1; b < L.boxes.length; b++) { const p = L.boxes[a], q = L.boxes[b]; if (p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h) clash = true; } return { n: L.boxes.length, clash }; });
  check(`${tag} G3 標註框不重疊`, lay.n >= 2 && !lay.clash, JSON.stringify(lay));
  const fr2 = await R(() => { window.__motionlab.state.golf.golfView.freeze.show(1); return [...document.querySelectorAll('.freeze-box')].map(e => e.textContent).join(' | '); });
  check(`${tag} G3 擊球的定格有標註`, fr2.length > 0, fr2.slice(0, 120));
  const banned1 = await R(() => [...document.querySelectorAll('.freeze-box')].map(e => e.textContent).join(' '));
  await R(() => { const gv = window.__motionlab.state.golf.golfView; gv.freeze.hide(); });
  await page.click('[data-pp=play]').catch(() => {});
  await R(() => { const b = document.querySelector('[data-pp=play]'); if (b.getAttribute('aria-pressed') === 'true') b.click(); });
  // G6：紀錄與對照
  await page.click('[data-golf=save]'); await page.waitForTimeout(150);
  await page.click('[data-golf=save]'); await page.waitForTimeout(150);
  const hist = await R(() => document.querySelectorAll('[data-golf-hist]').length);
  check(`${tag} G6 存兩筆紀錄`, hist === 2, String(hist));
  await page.click('[data-golf-cmp]'); await page.waitForTimeout(400);
  const cmp = await R(() => ({ view: !!document.querySelector('#golf-history .cmpv'), anchors: [...document.querySelectorAll('#golf-history [data-anchor]')].map(b => b.dataset.anchor), verdicts: [...document.querySelectorAll('#golf-history .cmpv-table tbody tr')].map(tr => tr.children[3].firstChild?.textContent || '') }));
  const allowed = new Set(['數字變大', '數字變小', '差不多', '無法判定']);
  check(`${tag} G6 兩次對照：骨架並排、錨點是準備／頂點／擊球`, cmp.view && cmp.anchors.join() === 'AD,TOP,IMP', JSON.stringify(cmp.anchors));
  check(`${tag} G6 結論只有四種中性用語（同一段比自己＝差不多）`, cmp.verdicts.length >= 5 && cmp.verdicts.every(v => allowed.has(v)) && cmp.verdicts.includes('差不多'), cmp.verdicts.join());
  const k0 = await R(() => window.__motionlab.state.golf.golfView.compare.view.state.k);
  await page.click('#golf-history [data-cmpv=next]'); await page.waitForTimeout(100);
  check(`${tag} G6 對照可以一起逐格`, (await R(() => window.__motionlab.state.golf.golfView.compare.view.state.k)) === k0 + 1);
  check(`${tag} G6 對照時沒有水平溢出`, (await overflow()) <= 0, String(await overflow()));
  // G7：沒有評價字眼（新呈現與摘要；「幀率不足」是事實陳述）
  const text = await R(() => ['#golf-summary', '#golf-numbers', '#golf-3d', '#golf-kinseq', '#golf-history'].map(s => document.querySelector(s)?.innerText || '').join('\n'));
  const hits = (text + banned1).replace(/幀率不足/g, '').match(/矯正|建議|太|不足/g);
  check(`${tag} G7 畫面上沒有「矯正」「建議」「太」「不足」`, !hits, (hits || []).join());
  await page.click('[data-golf-del]'); await page.waitForTimeout(150);
  check(`${tag} G6 刪除一筆`, (await R(() => document.querySelectorAll('[data-golf-hist]').length)) === 1);
  await R(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('motionlab.golf.history.')) localStorage.removeItem(k); });
  // 回到最上面的狀態（之後的 E4 從這裡開始）
  await page.click('[data-swing-rep="0"]');
}

async function videoFlow(page, tag, R, st) {
  if (!CLIPS) { check(`${tag} video 模式需要 CLIPS`, false); return; }
  const upload = async (file, slow = '1') => {
    await page.click('#btn-home').catch(() => {});
    await page.selectOption(`#${SPORT}-settings [data-swing-field=slow]`, slow);
    await page.setInputFiles('#file-input', path.join(CLIPS, file));
  };
  const drive = async (ms = 600000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const s = await R((id) => { const vis = (sel) => { const e = document.querySelector(sel); return !!(e && e.offsetParent); }; if (vis('[data-swing="confirm-ok"]')) return 'confirm'; if (vis('[data-swing="reps-go"]')) return 'reps'; if (vis(`#view-${id}-result`)) return 'result'; const he = document.querySelector('#home-error'); if (he && !he.hidden && he.textContent) return 'error'; if (vis('[data-swing="confirm-pick"]') && document.querySelector('[data-swing="confirm-ok"]').disabled) return 'confirm-noperson'; return 'work'; }, SPORT);
      if (s === 'confirm') await page.click('[data-swing="confirm-ok"]');
      else if (s === 'reps') await page.click('[data-swing="reps-go"]');
      else if (s === 'confirm-noperson') await page.click('[data-swing="confirm-cancel"]');
      else if (s !== 'work') return s;
      await page.waitForTimeout(400);
    }
    return 'timeout';
  };
  // E7：30 fps 的影片：確認 → 找動作 → 結果；需要高幀率的指標顯示「影片幀率不夠」
  await upload('kin30.webm');
  const s7 = await drive();
  const r7 = await R((id) => { const s = window.__motionlab.state[id]; const r = s.res?.reps?.[0]; return r ? { fps: s.res.quality.fps, n: s.res.reps.length, main: r.t, fpsVeto: Object.values(r.mq).filter(q => q.reasons.includes('fps')).length, text: [...document.querySelectorAll('[data-swing-metric] td.mono')].map(e => e.textContent).join('|') } : null; }, SPORT);
  check(`${tag} E7 30 fps 影片：確認畫面 → 結果頁`, s7 === 'result' && r7 && r7.n >= 1 && Math.round(r7.fps) === 30, JSON.stringify(r7)?.slice(0, 160));
  if (SPORT === 'baseball') check(`${tag} E7 需要高幀率的指標顯示「量不到：影片幀率不夠」`, r7 && r7.fpsVeto > 0 && r7.text.includes('影片幀率不夠'));
  // E8：同一批影格、時間軸拉長 4 倍的檔，選慢動作 4 倍：實際幀率一樣、事件時刻（實際時間）差 ≤ 1 格
  await upload('kin_slow4.webm', '4');
  const s8 = await drive();
  const r8 = await R((id) => { const s = window.__motionlab.state[id]; return s.res?.reps?.[0] ? { fps: s.res.quality.fps, main: s.res.reps[0].t } : null; }, SPORT);
  check(`${tag} E8 慢動作 4 倍的檔：實際幀率 ${r8?.fps?.toFixed(1)}、主要事件差 ≤ 1 格`, s8 === 'result' && r8 && Math.abs(r8.fps - 30) < 1 && r7 && Math.abs(r8.main - r7.main) <= 1 / 30 + 1e-3, JSON.stringify({ r7: r7?.main, r8 }));
  // E9：取消分析 → 回到首頁，沒有錯誤
  await upload('kin30.webm');
  await page.waitForSelector('[data-swing="confirm-cancel"]', { timeout: 60000 }).catch(() => {});
  await page.click('[data-swing="confirm-cancel"]').catch(() => {});
  await page.waitForTimeout(500);
  check(`${tag} E9 取消 → 首頁`, await R(() => !document.querySelector('#view-home').hidden && document.querySelector('#home-error').hidden));
  await upload('kin30.webm');
  await page.waitForSelector('[data-swing="confirm-ok"]', { timeout: 60000 }).catch(() => {});
  await page.click('[data-swing="confirm-ok"]').catch(() => {});
  await page.waitForTimeout(1500);
  await page.click('#btn-cancel').catch(() => {});
  await page.waitForTimeout(800);
  check(`${tag} E9 分析中取消 → 首頁、沒有錯誤訊息`, await R(() => !document.querySelector('#view-home').hidden && document.querySelector('#home-error').hidden));
  // E10：沒有人的影片、不是這個運動的影片
  await upload('noperson.webm');
  const s10 = await drive(120000);
  const e10 = await R(() => document.querySelector('#home-error').textContent);
  check(`${tag} E10 沒有人的影片 → 錯誤文字`, (s10 === 'error' && /沒有偵測到人/.test(e10)) || s10 === 'home', `${s10} ${e10}`);
  await upload('squat.webm');
  const s10b = await drive(300000);
  const e10b = await R(() => document.querySelector('#home-error').textContent);
  check(`${tag} E10 深蹲影片 → 找不到動作`, s10b === 'error' && /找不到/.test(e10b), `${s10b} ${e10b}`);
}

(async () => {
  for (const [W, H] of VIEWPORTS) await run(W, H);
  console.log(`\n${pass} 通過，${fail} 失敗（截圖：${OUT}）`);
  process.exit(fail ? 1 : 0);
})();
