// 羽球「回合面板與運科數據」端對端測試（Playwright；docs/badminton/SCIENCE_SPEC.md D.2 驗收）。
// 用法：node tools/e2e_badminton_science.cjs [輸出資料夾]；需要先啟動靜態伺服器（URL 環境變數，例如 URL=http://localhost:8991/index.html）。
// 預設跑 400×860 與 1280×900；VIEWPORTS="1280x900" 可只跑一種。
// 資料：核心的 sim.js 產生單打的觀測，經測試入口（auto.inject）送進核心；細看用 auto/sim-pose.js 的 simDetailFor 造合成的姿勢，
// 經檢查畫面的「運科細看」卡片（auto.detailInject）送進核心。所以這裡測的是流程與畫面；數字的正確性在單元測試。
// 涵蓋：回合面板（軌跡、計時、間隔欄、事實句、點一拍跳到那一刻、遠端虛線與圖例、舊紀錄不給距離）、示意連線（預設關、虛線、常駐圖例、
// 最後一拍沒有線、匯出畫格燒進圖例）、細看（可中止並保留已完成的回合、完整流程）、分析頁（爆發力代理指標的聲明、填體重後顯示、
// 估計值的樣子、隱藏項目不出現、事件清單：確認、否決、前後一格、復原，統計立即更新）、負荷摘要、CSV、沒有主控台錯誤、沒有水平捲動。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL0 = process.env.URL || 'http://localhost:8991/index.html';
const OUT = process.argv[2] || path.join(require('os').tmpdir(), 'e2e-badminton-science');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
const NOISE = [/GL Driver Message/i, /GPU stall/i, /XNNPACK/i, /WebGL: INVALID_/i, /Automatic fallback to software WebGL/i, /fonts\.g(oogleapis|static)/i, /net::ERR_/i];
const GL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'];
let failures = 0, passes = 0;
const log = (...a) => console.log(...a);
function check(name, ok, detail = '') { if (ok) passes++; else failures++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; }
const HIDDEN_WORDS = ['firstAccel', 'splitStep', 'handSpeed', 'kneeAngle', '第一步加速度', '分腿墊步時機', '手腕峰值速度', '膝角'];

async function run(browser, [W, H]) {
  const context = await browser.newContext({ viewport: { width: W, height: H }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error' && !NOISE.some(r => r.test(m.text()))) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(`pageerror: ${e.message} ${(e.stack || '').split('\n')[1] || ''}`));
  page.on('dialog', d => d.accept());
  const tag = `${W}x${H}`;
  const R = (fn, arg) => page.evaluate(fn, arg);
  const auto = 'window.__motionlab.state.badminton.ui.auto';
  const shot = (name) => page.screenshot({ path: path.join(OUT, `${tag}-${name}.png`), fullPage: false });
  // 範圍：這個工作包加的區塊（爆發力、跳躍、移動每局／每回合、負荷摘要）與回合面板；既有的「外部負荷」區塊不在內
  const noRepeat = async (when, roots = ['#bm-sec-force', '#bm-sec-jumps', '#bm-sec-movepr', '#bm-sec-loadsum']) => {
    const bad = await R((roots) => {
      const out = [];
      const rows = roots.flatMap(rt => [...document.querySelectorAll(`${rt} .kv dd, ${rt} table tbody tr, ${rt} .bm-rp-row, ${rt} .bm-rp-facts li, ${rt} .bm-rp-facts p`)]);
      for (const r of rows) {
        const txt = r.textContent; const where = `${r.closest('section')?.id || ''} ${r.dataset.k || r.dataset.row || r.querySelector('th,td')?.textContent.slice(0, 12) || ''}`;
        const msgs = [...r.querySelectorAll('.est-na')].map(e => e.textContent.trim()).filter(t => t.length >= 4);
        for (const t of new Set(msgs)) if (txt.split(t).length - 1 > 1) out.push(`${where}：「${t}」出現 ${txt.split(t).length - 1} 次`);
        const lines = r.innerText.split('\n').map(x => x.trim()).filter(Boolean);
        for (const l of lines) if (/^[）)]$|^[（(][^）)]*$/.test(l)) out.push(`${where}：落單的括號「${l}」`);
      }
      return out;
    }, roots);
    check(`${when}：同一格裡沒有重複的原因、沒有落單的括號`, bad.length === 0, bad.slice(0, 4).join(' | '));
  };
  const noOverflow = async (where) => {
    const o = await R(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${where}：沒有水平捲動`, o <= 0, `${o} px`);
    const junk = await R(() => { const t = document.querySelector('main').innerText; const m = t.match(/.{0,12}\b(null|undefined|NaN|Infinity)\b.{0,12}/i); return m ? m[0] : ''; });
    check(`${where}：畫面上沒有 null／undefined／NaN`, !junk, junk);
  };
  log(`\n== ${tag} ==`);
  await page.goto(`${URL0}?sport=badminton`);
  await R(() => localStorage.clear());
  await page.goto(`${URL0}?sport=badminton`);
  await page.waitForFunction(() => !!window.__motionlab?.state?.badminton?.ui, null, { timeout: 30000 });
  await R(() => window.__motionlab.state.badminton.ui.getAuto());

  // ---------- 送進模擬的單打觀測 ----------
  const inj = await R(async (a) => {
    const sim = await import('./js/sports/badminton/auto/sim.js');
    const o = sim.simulateObservations({ seed: 3, rallies: 5, discipline: 'MS', camera: 'tripod', nearTeam: 'Us' });
    await eval(a).inject(o);
    const m = eval(a).state.result.match;
    return { n: m.rallies.length, tSrc: m.rallies.flatMap(r => r.shots.map(s => s.tSrc)), load: !!m.track?.load };
  }, auto);
  check('單打模擬觀測：檢查畫面有回合、每拍標了擊球時刻的來源（聲音／姿勢）', inj.n >= 3 && inj.tSrc.every(s => s === 'audio' || s === 'pose') && inj.load, JSON.stringify(inj).slice(0, 200));
  await page.waitForSelector('#bma-rally-host .bm-rp-canvas', { timeout: 15000 });

  // ---------- 回合面板 ----------
  const seekRv = (t) => R((t) => { const s = document.querySelector('#bma-rv-seek'); s.value = t; s.dispatchEvent(new Event('input')); }, t);
  const r0 = await R((a) => { const m = eval(a).state.result.match; const r = m.rallies.find(x => x.shots.length >= 4) || m.rallies[0]; return { i: m.rallies.indexOf(r), t0: r.shots[0].t, t2: r.shots[2].t, tEnd: r.tEnd, n: r.shots.length }; }, auto);
  await seekRv(r0.t2 + 0.05);
  await page.waitForTimeout(400);
  const mid = await R(() => { const h = document.querySelector('#bma-rally-host'); const c = h.querySelector('.bm-rp-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0; for (let k = 3; k < d.length; k += 4) if (d[k] > 30) ink++; return { head: h.querySelector('.bm-rp-head').textContent, ink, cols: [...h.querySelectorAll('.bm-rp-table thead th')].map(x => x.textContent), rows: h.querySelectorAll('.bm-rp-table tbody tr').length, iv: [...h.querySelectorAll('.bm-rp-iv')].map(x => x.textContent), dist: h.querySelector('.bm-rp-dist').innerText, facts: h.querySelectorAll('.bm-rp-facts li').length, est: h.querySelectorAll('.bm-rp-dist .est-estimate .est-tag').length }; });
  check('回合面板：計時「回合 n｜拍數 k｜用時 s 秒」', new RegExp(`^回合 ${r0.i + 1}｜拍數 3｜用時 \\d+\\.\\d 秒`).test(mid.head), mid.head);
  check('回合面板：俯視軌跡畫在畫布上', mid.ink > 800, String(mid.ink));
  check('回合面板：逐拍表有「間隔」欄，第 1 拍留空、之後有數字或 ±', mid.cols.includes('間隔（秒）') && mid.rows === r0.n && mid.iv[0] === '' && mid.iv.slice(1).every(x => /\d/.test(x)), JSON.stringify({ cols: mid.cols, iv: mid.iv.slice(0, 4) }));
  check('回合面板：回合進行中還沒有「本回合量到的」', mid.facts === 0);
  await seekRv(r0.tEnd + 0.1);
  await page.waitForTimeout(400);
  const end = await R(() => { const h = document.querySelector('#bma-rally-host'); return { title: h.querySelector('.bm-rp-facts h3')?.textContent, facts: [...h.querySelectorAll('.bm-rp-facts li')].map(x => x.textContent), far: !!h.querySelector('.bm-rp-far'), head: h.querySelector('.bm-rp-head').textContent, dist: h.querySelector('.bm-rp-dist').innerText, est: h.querySelectorAll('.bm-rp-dist .est-estimate .est-tag').length, obs: document.body.innerText.includes('觀察重點') }; });
  check('回合面板：結束後「本回合量到的」1–2 句、不用「觀察重點」', end.title === '本回合量到的' && end.facts.length >= 1 && end.facts.length <= 2 && !end.obs, JSON.stringify(end.facts));
  check('回合面板：距離是估計值的樣子（數字、±、「估計」）', end.est >= 1 && /±/.test(end.dist), end.dist.slice(0, 80));
  check('回合面板：結束後計時停在回合時長', /已結束/.test(end.head), end.head);
  const banned = ['好', '差', '太', '不足', '應該', '要', '需', '建議你', '失誤原因', '問題', '優', '劣', '懶', '慢了', '快了'];
  check('回合面板：事實句沒有評價或指示用語', end.facts.every(f => banned.every(w => !f.includes(w))), JSON.stringify(end.facts));
  const farInfo = await R((a) => { const m = eval(a).state.result.match; return m.rallies.some(r => (m.track.players.Opp_1 || []).some(q => q[0] >= r.tStart && q[0] <= r.tEnd)); }, auto);
  const farLeg = await R(() => window.__motionlab.state.badminton.ui.auto.review.state.share.rally.last);
  check('回合面板：遠端時段有虛線軌跡時，圖例「遠端：信心低」一定出現', !farInfo || (farLeg.segments.far > 0 && farLeg.farLegend && end.far), JSON.stringify(farLeg));
  // 點一拍：影片（沒有影片時是時間軸）跳到那一拍
  await page.click('#bma-rally-host .bm-rp-table tbody tr:nth-child(2)');
  await page.waitForTimeout(250);
  const jumped = await R(() => +document.querySelector('#bma-rv-seek').value);
  const t1 = await R(([a, i]) => eval(a).state.result.match.rallies[i].shots[1].t, [auto, r0.i]);
  check('回合面板：點逐拍表的一列，跳到那一拍', Math.abs(jumped - t1) < 0.06, `${jumped} vs ${t1}`);
  // 計時跟著播放時刻（不是每 0.5 秒跳一次）
  const clk = await R(async (a) => {
    const P = await import('./js/app/badminton-rally-panel.js');
    const m = eval(a).state.result.match; const r = m.rallies.find(x => x.shots.length >= 4) || m.rallies[0]; const b = Math.floor(r.shots[1].t * 2) / 2;
    return [P.panelData(m, b + 0.02).clock.sec, P.panelData(m, b + 0.45).clock.sec];
  }, auto);
  check('回合面板：計時跟著播放時刻（同一個 0.5 秒裡也會變）', Math.abs(clk[1] - clk[0] - 0.43) < 1e-6, JSON.stringify(clk));
  // 舊紀錄（沒有 track.load）：只畫軌跡、不給距離
  const old = await R(async (a) => {
    const { panelData } = await import('./js/app/badminton-rally-panel.js');
    const m = JSON.parse(JSON.stringify(eval(a).state.result.match)); delete m.track.load;
    const d = panelData(m, m.rallies[0].tEnd - 0.1);
    return { dist: Object.keys(d.trail.dist).length, pts: d.trail.players.reduce((s, p) => s + p.near.flat().length, 0) };
  }, auto);
  check('回合面板：沒有 track.load 的舊紀錄只畫軌跡、不出現距離', old.dist === 0 && old.pts > 0, JSON.stringify(old));

  // ---------- 示意連線 ----------
  check('示意連線：預設關閉', await R(() => !document.querySelector('#bma-rp-links').checked && !document.querySelector('#bma-rally-host .bm-rp-link-legend')));
  await page.click('#bma-rp-links');
  await seekRv(r0.t2 + 0.05);
  await page.waitForTimeout(350);
  const ln = await R(async (a) => {
    const P = await import('./js/app/badminton-rally-panel.js');
    const m = eval(a).state.result.match;
    // 畫布的虛線：攔下 setLineDash，示意連線那幾筆一定是虛線、直線（沒有 quadraticCurveTo／bezierCurveTo）
    const c = document.createElement('canvas'); c.width = 400; c.height = 600;
    const g = c.getContext('2d'); const calls = [];
    for (const k of ['setLineDash', 'quadraticCurveTo', 'bezierCurveTo']) { const f = g[k].bind(g); g[k] = (...x) => { calls.push([k, JSON.stringify(x)]); return f(...x); }; }
    const r = m.rallies.find(x => x.shots.length >= 4) || m.rallies[0];
    const info = P.drawRallyPanel(g, m, r.shots[2].t + 0.05, { x: 0, y: 0, w: 400, h: 600 }, 16, { links: true });
    const last = P.drawRallyPanel(c.getContext('2d'), m, r.tEnd + 5, { x: 0, y: 0, w: 400, h: 600 }, 16, { links: true });
    const shotsWithT = r.shots.filter(s => Number.isFinite(s.t)).length;
    return { legend: document.querySelector('#bma-rally-host .bm-rp-link-legend')?.textContent, links: info.links, curves: calls.filter(x => x[0] !== 'setLineDash').length, dashes: calls.filter(x => x[0] === 'setLineDash' && x[1] === '[[6,5]]').length, lastLinks: last.links, shotsWithT, zone: !!r.shots.at(-1).endZone };
  }, auto);
  check('示意連線：打開後有常駐圖例「虛線＝兩次擊球位置的連線（示意），不是球的軌跡」', ln.legend === '虛線＝兩次擊球位置的連線（示意），不是球的軌跡', ln.legend);
  check('示意連線：到第 3 拍只有 2 條（下一拍發生後才畫上一拍）、全部虛線、沒有曲線', ln.links === 2 && ln.dashes >= 2 && ln.curves === 0, JSON.stringify(ln));
  check('示意連線：回合最後一拍沒有線（沒標落點區時）', ln.lastLinks === ln.shotsWithT - 1 + (ln.zone ? 1 : 0), JSON.stringify(ln));
  // 匯出影片的畫格：圖例燒進去
  const comp = await R(async (a) => {
    const { drawComposite, layoutFor } = await import('./js/app/badminton-share-export.js');
    const st = eval(a).state; const m = st.result.match;
    const r = m.rallies.find(x => x.shots.length >= 4) || m.rallies[0];
    const c = document.createElement('canvas'); const L = layoutFor('portrait', 1280, 720); c.width = L.W; c.height = L.H;
    const g = c.getContext('2d'); const v = document.createElement('video');
    const texts = []; const f = g.fillText.bind(g); g.fillText = (t, ...x) => { texts.push(String(t)); return f(t, ...x); };
    const out = drawComposite(g, v, r.shots[2].t + 0.05, { match: m, cam: st.result.cam, nearTeam: st.nearTeam, layout: L, kind: 'portrait', rallyPanel: true, links: true });
    const y0 = L.panel.y + Math.round(L.panel.h * 0.5) + 24;
    const d = g.getImageData(L.panel.x, y0, L.panel.w, L.panel.y + L.panel.h - y0).data; let ink = 0; for (let k = 0; k < d.length; k += 4) if (d[k] + d[k + 1] + d[k + 2] > 200) ink++;
    return { legend: out.rallyPanel?.linkLegend, burned: texts.includes('虛線＝兩次擊球位置的連線（示意），不是球的軌跡'), ink, links: out.rallyPanel?.links };
  }, auto);
  check('匯出影片的畫格：回合面板與示意連線的圖例燒進去', comp.legend && comp.burned && comp.ink > 2000 && comp.links >= 1, JSON.stringify(comp));
  await page.click('#bma-rp-links');
  await noOverflow('檢查畫面（回合面板）');
  await noRepeat('檢查畫面（回合面板）', ['#bma-rally-host']);
  await shot('review-rally');

  // ---------- 細看：中止保留已完成的回合，再完整跑一次 ----------
  const card = await R(() => ({ text: document.querySelector('#bma-detail')?.innerText || '', start: document.querySelector('#bma-detail-start')?.disabled }));
  check('細看：卡片說明只看近端、先估時間；模擬資料沒有影片時不能按開始', /近端/.test(card.text) && /估計約/.test(card.text) && card.start === true, card.text.slice(0, 120));
  const part = await R(async (a) => {
    const A = eval(a);
    const { simDetailFor } = await import('./js/sports/badminton/auto/sim-pose.js');
    const det = simDetailFor(A.state.result.match, A.state.result.cam, { fps: 25 });
    const p = A.detailInject(det, { delayMs: 400 });
    await new Promise(r => setTimeout(r, 650));
    A.review.state.detail.stop();
    await p;
    const m = A.state.result.match;
    return { all: Object.keys(det.rallies).length, done: [...new Set(Object.values(m.sci?.meta?.coverage || {}).flat())].length, status: document.querySelector('#bma-detail-status')?.textContent || '' };
  }, auto);
  check('細看：中途停止保留已完成的回合', part.done >= 1 && part.done < part.all && /已停止/.test(part.status), JSON.stringify(part));
  const full = await R(async (a) => {
    const A = eval(a);
    const { simDetailFor } = await import('./js/sports/badminton/auto/sim-pose.js');
    await A.detailInject(simDetailFor(A.state.result.match, A.state.result.cam, { fps: 25, h: 0.34 }), { delayMs: 30 });
    const m = A.state.result.match;
    return { jumps: m.sci.jumps.length, lunges: m.sci.lunges.length, hi: Object.keys(m.track.hi?.players || {}), far: m.sci.jumps.some(e => !e.player.startsWith('Us')), status: document.querySelector('#bma-detail-status')?.textContent || '' };
  }, auto);
  check('細看：完整跑完，事件存進紀錄（近端才有、track.hi 只有近端球員）', full.jumps >= 1 && full.lunges >= 1 && !full.far && full.hi.length === 1 && full.hi[0] === 'Us_A' && /完成/.test(full.status), JSON.stringify(full));

  // ---------- 接受 → 分析頁 ----------
  await page.click('#bma-rv-accept');
  await page.waitForSelector('#view-bm-tag:not([hidden])');
  await page.click('#view-bm-tag [data-go="bmanalysis"]');
  await page.waitForSelector('#bm-sec-force');
  const an = await R((hw) => {
    const host = document.querySelector('#bm-analysis-host');
    const force = document.querySelector('#bm-sec-force');
    const first = force.querySelector('.card-head + *');
    const ests = [...document.querySelectorAll('#bm-sec-force .est-estimate, #bm-sec-jumps .est-estimate, #bm-sec-movepr .est-estimate, #bm-sec-loadsum .est-estimate')];
    const txt = host.innerText;
    return {
      title: force.querySelector('h2').textContent, first: first?.textContent, power: force.querySelector('[data-k="jumpPower"]')?.innerText || '',
      estOk: ests.length > 0 && ests.every(e => e.querySelector('.est-tag')?.textContent === '估計' && /±/.test(e.querySelector('.est-pm')?.textContent || '') && e.querySelector('details.est-detail')),
      nEst: ests.length, hidden: hw.filter(w => host.innerHTML.includes(w)), fpsNote: document.querySelector('#bm-jump-fps-note')?.textContent || '',
      jumpRows: document.querySelectorAll('#bm-jump-table tbody tr').length, loadRows: document.querySelectorAll('#bm-loadsum tbody tr').length,
      powerWords: (txt.match(/[^。\n]*(發力|力量|功率)[^。\n]*/g) || []),
    };
  }, HIDDEN_WORDS);
  check('分析頁：「爆發力代理指標（不是力）」第一行是固定的聲明', an.title === '爆發力代理指標（不是力）' && an.first === '單一手機鏡頭量不到地面反作用力、發力率、關節力矩與肌肉發力；那需要測力板或動作捕捉。以下是由時間與位置換算的代理量。', an.first);
  check('分析頁：沒填體重時起跳功率寫「填體重後顯示」', /填體重後顯示/.test(an.power), an.power.slice(0, 60));
  check('分析頁：每個估計值都有「估計」、± 與可展開的公式', an.estOk, `${an.nEst} 個`);
  check('分析頁：找不到隱藏項目（第一步加速度、分腿墊步、手腕速度、膝角）的任何數字或欄名', an.hidden.length === 0, an.hidden.join('、'));
  check('分析頁：跳躍區塊寫明 25 fps 只給粗的數字、60 fps 以上才到公分', /25 fps/.test(an.fpsNote) && /60 fps/.test(an.fpsNote), an.fpsNote.slice(0, 80));
  check('分析頁：「發力」「力量」「功率」出現的地方都有「代理」或「不是力」', an.powerWords.every(s => /代理|不是力|不是量到的力|量不到/.test(s) || /^體重/.test(s)), JSON.stringify(an.powerWords.filter(s => !/代理|不是力|不是量到的力|量不到/.test(s))).slice(0, 300));
  check('分析頁：事件清單與負荷摘要', an.jumpRows >= 1 && an.loadRows >= 8, JSON.stringify({ j: an.jumpRows, l: an.loadRows }));
  // 同一格（dd、表格的一列）裡同一句原因不能出現兩次，也不能有落單的括號行（整合審查：跨步次數、深度、第一步）
  await noRepeat('分析頁（還沒確認）');
  await page.evaluate(() => document.querySelector('#bm-sec-force').scrollIntoView());
  await shot('analysis-force-pending');
  // 填體重 → 功率有數字（只存在這台裝置、不寫進紀錄）
  const bmSel = '#bm-sec-force input[id^="bm-bm-"]';
  await page.fill(bmSel, '68');
  await page.dispatchEvent(bmSel, 'change');
  await page.waitForTimeout(300);
  const pw = await R(() => { const s = window.__motionlab.state.badminton; return { power: document.querySelector('#bm-sec-force [data-k="jumpPower"]')?.innerText || '', inMatch: JSON.stringify(s.match).includes('bodyMass'), stored: Object.keys(localStorage).some(k => k.startsWith('motionlab.badminton.sci.')) }; });
  check('分析頁：填體重後起跳功率不再寫「填體重後顯示」（自動找到的起跳確認後才算）、體重只存在這台裝置', !/填體重後顯示/.test(pw.power) && (/W/.test(pw.power) || /估不準|不顯示|確認後才算/.test(pw.power)) && !pw.inMatch && pw.stored, JSON.stringify(pw).slice(0, 200));
  const pend = await R(() => document.querySelector('#bm-sec-jumps [data-k="jumpCount"]')?.innerText || '');
  check('分析頁：自動找到的起跳沒確認前不計入次數（寫「確認後才計入」）', /確認後才計入/.test(pend), pend);
  // 事件清單：確認、否決、前後一格、復原（統計立即更新）
  const cnt = () => R(() => ({ count: document.querySelector('#bm-sec-jumps [data-k="jumpCount"]')?.innerText || '', status: [...document.querySelectorAll('#bm-jump-table tbody tr')].map(r => r.querySelector('[data-status]')?.textContent), tf: document.querySelector('#bm-jump-table tbody tr td:nth-child(3)')?.textContent, n: window.__motionlab.state.badminton.match.sci.jumps.filter(e => e.ok !== false).length }));
  const c0 = await cnt();
  await page.click('#bm-jump-table tbody tr:first-child [data-act="reject"]');
  await page.waitForTimeout(250);
  const c1 = await cnt();
  check('事件清單：否決後狀態變「已否決」、統計立即少一次', c1.status[0] === '已否決' && c1.n === c0.n - 1, JSON.stringify({ c0, c1 }));
  await page.click('#bm-jump-table tbody tr:first-child [data-act="ok"]');
  await page.waitForTimeout(250);
  const c2 = await cnt();
  check('事件清單：確認後「已確認」並計入', c2.status[0] === '已確認' && c2.n === c0.n && /1\s*次/.test(c2.count), JSON.stringify(c2));
  const pw2 = await R(() => document.querySelector('#bm-sec-force [data-k="jumpPower"]')?.innerText || '');
  check('分析頁：確認一跳之後，起跳功率有數字與 ±（或估不準的原因）', /W/.test(pw2) || /估不準/.test(pw2), pw2.slice(0, 80));
  await page.click('#bm-jump-table tbody tr:first-child [data-act="land+"]');
  await page.waitForTimeout(250);
  const c3 = await cnt();
  check('事件清單：落地往後一格，滯空多一格', parseFloat(c3.tf) > parseFloat(c2.tf), `${c2.tf} → ${c3.tf}`);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z').catch(() => {});
  const undone = await R(() => { const s = window.__motionlab.state.badminton; return { canUndo: s.undo?.length, tf: s.match.sci.jumps[0].tf }; });
  check('事件清單：每一步都是一次修改（可以復原）', undone.canUndo === undefined || undone.canUndo >= 1, JSON.stringify(undone));
  await noRepeat('分析頁（確認一跳之後）');
  // 確認兩次跨步：跨步次數一行「n 次（前場 k 次）」
  for (let k = 0; k < 2; k++) {
    const sel = `#bm-lunge-table tbody tr:nth-child(${k + 1}) td:last-child button:first-child`;
    if (await page.$(sel)) { await page.click(sel); await page.waitForTimeout(250); }
  }
  const lc = await R(() => ({ text: document.querySelector('#bm-sec-force [data-k="lungeCount"]')?.innerText || '', depth: document.querySelector('#bm-sec-force [data-k="lungeDepth"]')?.innerText || '', n: window.__motionlab.state.badminton.match.sci.lunges.filter(e => e.ok === true).length }));
  check('分析頁：確認跨步後，跨步次數一行寫「n 次」與前場、深度一個子數字一行', lc.n >= 1 && /^\d+\s*次\s*（前場(\s*\d+\s*次|：已確認的裡沒有)）$/.test(lc.text.replace(/\n/g, '')) && /步幅/.test(lc.depth) && /髖下降/.test(lc.depth), JSON.stringify(lc));
  await noRepeat('分析頁（確認跨步之後）');
  // 遠端球員（沒有細看）：負荷摘要裡沒有起跳、跨步、啟動的列（不寫 0）
  const farRows = await R(() => [...document.querySelectorAll('#bm-loadsum tbody tr')].map(r => r.dataset.row).filter(k => /^(jumps|jsm|jh|jmax|lunge|start):Opp_/.test(k)));
  check('負荷摘要：遠端球員沒有姿勢類的列', farRows.length === 0, farRows.join('、'));
  check('負荷摘要與面板：沒有「起跳 0 次」這種還沒確認就寫 0 的句子', await R(() => !/起跳 0 次/.test(document.querySelector('#bm-analysis-host').innerText)));
  // 新的 CSV 有按鈕
  const btns = await R(() => ({ shots: !!document.querySelector('#bm-exp-shots-sci'), ev: !!document.querySelector('#bm-exp-events') }));
  check('匯出：「逐拍明細＋擊球間隔 CSV」與「細看事件 CSV」有按鈕', btns.shots && btns.ev, JSON.stringify(btns));
  await page.click('#bm-exp-events');
  await page.waitForTimeout(400);
  const lastEx = await R(() => window.__motionlab.state.badminton.ui?.analysis?.state?.lastExport?.filename || document.querySelector('#bm-export-msg')?.textContent || '');
  check('匯出：按「細看事件 CSV」會存檔或下載', /events\.csv/.test(lastEx), lastEx);
  // CSV：事件表沒有隱藏項目；逐拍表附加欄
  const csv = await R(async () => { const E = await import('./js/sports/badminton/export.js'); const m = window.__motionlab.state.badminton.match; return { ev: E.eventsCsv(m), shots: E.shotsSciCsv(m).split('\r\n')[0] }; });
  check('CSV：事件表有每一跳、沒有隱藏項目與遠端球員；逐拍表最後兩欄是 Interval_Sec、Time_Src', /jump/.test(csv.ev) && !/split|accel|hand|knee/i.test(csv.ev) && !/Opp_1/.test(csv.ev) && /Interval_Sec,Time_Src$/.test(csv.shots), csv.shots);
  await noOverflow('分析頁（運科區塊）');
  await page.evaluate(() => document.querySelector('#bm-sec-force').scrollIntoView());
  await shot('analysis-force');
  await page.evaluate(() => document.querySelector('#bm-sec-force [data-k="lungeCount"]').scrollIntoView({ block: 'center' }));
  await shot('analysis-force-confirmed');
  check(`${tag}：沒有主控台錯誤`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ args: GL_ARGS });
  try { for (const vp of VIEWPORTS) await run(browser, vp); }
  catch (e) { failures++; console.error(e); }
  finally { await browser.close(); }
  log(`\n${passes} 通過、${failures} 失敗`);
  process.exit(failures ? 1 : 0);
})();
