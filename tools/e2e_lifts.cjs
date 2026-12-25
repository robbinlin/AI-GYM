// 重量訓練新動作的端對端檢查（docs/lifts/SPEC.md 8.2）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_lifts.cjs demo <輸出前綴> [寬] [高]
//       URL=… node tools/e2e_lifts.cjs video <影片.mp4> <輸出前綴> [寬] [高] [動作]
//   demo：每個動作的示範（該有的卡片出現、不該有的沒出現）、選單文字、拍攝指引、舊設定與舊紀錄相容、不橫向溢出、沒有 console 錯誤、CSV 欄位。
//   video：合成影片（tools/e2e_lifts_make_video.mjs 產生，旁邊有同名 .json 真值）走完選檔 → 對位 → 分析 → 結果，數字和真值比較（容許範圍是單元測試的兩倍）。
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const args = process.argv.slice(2);
  const mode = args[0];
  const [file, out, w = '400', hgt = '860', exOverride] = mode === 'video' ? args.slice(1) : [null, ...args.slice(1)];
  const base = (process.env.URL || 'http://localhost:8801/index.html').split('?')[0];
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  let pass = 0, fail = 0;
  const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const tag = `${w}x${hgt}`;

  if (mode === 'demo') {
    // 舊設定與舊紀錄：exercise 'bench'、兩筆臥推紀錄
    await page.goto(`${base}?sport=lift`);
    await page.evaluate(() => {
      localStorage.setItem('motionlab.settings.v1', JSON.stringify({ exercise: 'bench', plateCm: '45', heightCm: '175', slow: '1', model: 'full' }));
      localStorage.setItem('motionlab.history.v1', JSON.stringify([
        { id: 'old1', ts: 1700000000000, exercise: 'bench', loadKg: 60, bestMv: 0.80, reps: 5, lossPct: 10 },
        { id: 'old2', ts: 1700000100000, exercise: 'bench', loadKg: 80, bestMv: 0.55, reps: 5, lossPct: 12 },
      ]));
    });
    await page.goto(`${base}?sport=lift`);
    await page.waitForTimeout(400);
    const menu = await page.evaluate(() => [...document.querySelectorAll('#settings [name="exercise"] option')].map(o => [o.value, o.textContent]));
    console.log('menu', JSON.stringify(menu));
    check(`${tag} 選單由動作模組產生，值和舊設定相同`, ['squat', 'bench', 'deadlift', 'other', 'cmj'].every(v => menu.some(m => m[0] === v)) && menu[menu.length - 1][0] === 'cmj');
    check(`${tag} 舊設定 exercise:'bench' 載入後選在臥推`, (await page.$eval('#settings [name="exercise"]', e => e.value)) === 'bench');
    const g = await page.evaluate(() => { const b = document.querySelector('#lift-guide'); return { shown: b && !b.hidden, text: b?.textContent || '' }; });
    check(`${tag} 選了臥推：表單下方出現「怎麼拍」`, g.shown && g.text.includes('臥推怎麼拍') && g.text.includes('立柱'), g.text.slice(0, 40));
    await page.selectOption('#settings [name="exercise"]', 'cmj');
    check(`${tag} 垂直跳：動作指引收起、垂直跳提示出現`, await page.evaluate(() => document.querySelector('#lift-guide').hidden && !document.querySelector('#jump-hint').hidden));
    await page.screenshot({ path: `${out}_home_${tag}.png`, fullPage: true });
    // 各動作目前的上線分級（模組自己說）
    const info = await page.evaluate(() => import('./js/core/exercises/index.js').then(m => Object.fromEntries(Object.values(m.EXERCISES).map(e => [e.id, { release: e.release, legacy: !!e.legacy, demo: !!e.demo, kind: e.kind, poseDiag: e.capabilities.poseDiag }]))));
    console.log('release', JSON.stringify(info));
    check(`${tag} 不上線的奧舉不在選單、不上線的 rep 動作寫「只有速度」`, Object.entries(info).every(([id, e]) => e.kind === 'olympic' ? (e.release === 'off') === !menu.some(m => m[0] === id) : !e.legacy || menu.find(m => m[0] === id)[1].includes('只有速度')));
    // 選單上的動作＋沒上線但模組還在的動作（奧舉）：後者在測試裡把選項補回去，確認介面本身沒壞
    const ids = ['squat', 'bench', 'deadlift', 'snatch', 'cnj'];
    for (const id of ids) {
      await page.goto(`${base}?sport=lift`);
      await page.evaluate((ex) => { const sel = document.querySelector('#settings [name="exercise"]'); if (![...sel.options].some(o => o.value === ex)) sel.append(new Option(ex + '（測試）', ex)); }, id);
      await page.selectOption('#settings [name="exercise"]', id);
      await page.dispatchEvent('#settings [name="exercise"]', 'change');
      if (id === 'snatch' || id === 'cnj') {
        const fpsNote = await page.textContent('#lift-guide');
        check(`${tag} ${id}：拍攝指引有 60 fps 的提醒`, fpsNote.includes('60 fps'));
      }
      if (id === 'deadlift') check(`${tag} 硬舉：出現相撲站姿的勾選（只給數字時也要：勾了就拿掉姿勢的數字）`, await page.evaluate(() => !document.querySelector('#lift-sumo').hidden));
      else check(`${tag} ${id}：沒有相撲站姿的勾選`, await page.evaluate(() => document.querySelector('#lift-sumo').hidden));
      await page.click('#btn-demo');
      await page.waitForSelector('#view-result:not([hidden])', { timeout: 30000 });
      await page.waitForTimeout(1500);
      const st = await page.evaluate(() => {
        const vis = (sel) => { const e = document.querySelector(sel); return !!e && !e.hidden && e.offsetParent !== null; };
        const s = window.__motionlab.state;
        return {
          ex: s.res.exercise, kind: s.res.kind, reps: s.res.reps.length, lifts: s.res.lifts?.length ?? null,
          lvp: vis('#card-lvp'), diag: vis('#card-diag'), diagTitle: document.querySelector('#card-diag h2').textContent, diagSub: document.querySelector('#diag-sub').textContent,
          phases: vis('#lift-phases'), phaseSegs: document.querySelectorAll('#lift-phases .lift-phase-seg').length, olyPath: vis('#lift-oly-path'), olyVel: vis('#lift-oly-velocity'),
          path: vis('#card-path'), table: vis('#card-table'), velocity: vis('#card-velocity'), dl: vis('#lift-deadlift'), bench: vis('#lift-bench'), chips: vis('#rep-chips'),
          tiles: [...document.querySelectorAll('#tiles .tile .k')].map(e => e.textContent), notice: document.querySelector('#result-notices').textContent.slice(0, 60),
          main: s.res.diag.main.map(d => d.id), notes: s.res.diag.notes.map(d => d.id),
          csvHead: document.querySelector('#csv-text').value.split('\n').find(l => !l.startsWith('#')),
        };
      });
      console.log(id, JSON.stringify(st));
      const I = info[id];
      if (!I.demo) {
        // 沒有自己的示範（例如退回「只有速度」）：照舊用深蹲的示範
        check(`${tag} ${id}：沒有自己的示範 → 用深蹲的示範`, st.ex === 'squat' && st.notice.includes('模擬資料'));
        check(`${tag} ${id}：不橫向溢出`, (await overflow()) <= 0);
        continue;
      }
      check(`${tag} ${id}：結果是這個動作的示範`, st.ex === id && st.notice.includes('模擬資料'));
      if (id === 'snatch' || id === 'cnj') {
        check(`${tag} ${id}：分期卡片、路徑、速度圖出現`, st.phases && st.olyPath && st.olyVel && st.phaseSegs >= 4, `segs=${st.phaseSegs}`);
        check(`${tag} ${id}：沒有負荷–速度卡、每一下的表與長條圖`, !st.lvp && !st.table && !st.velocity && !st.path && !st.chips);
        check(`${tag} ${id}：CSV 每次試舉一列（attempt 欄）`, st.csvHead.startsWith('attempt,conf,t_liftoff_s'));
        if (id === 'cnj') check(`${tag} cnj：有上挺的分期`, (await page.evaluate(() => [...document.querySelectorAll('#lift-phases .lift-phase-seg')].map(e => e.dataset.phase))).includes('drive'));
        // 點分期跳到那一期
        await page.click('#lift-phases .lift-phase-seg[data-phase="turnover"]');
        await page.waitForTimeout(300);
        const tp = await page.evaluate(() => ({ t: window.__motionlab.state.player?.time, t0: window.__motionlab.state.res.lifts[0].phases.find(p => p.id === 'turnover').t0 }));
        check(`${tag} ${id}：點一段分期，回放跳到那一期的開頭`, Math.abs(tp.t - tp.t0) < 0.06, JSON.stringify(tp));
      } else {
        check(`${tag} ${id}：有每一下的表與速度卡、負荷–速度卡`, st.table && st.velocity && st.lvp && !st.phases);
      }
      if (id === 'bench' && I.legacy) {
        check(`${tag} 臥推（不上線，只有速度）：沒有停頓卡、沒有姿勢診斷、CSV 沒有新欄位`, !st.bench && st.diagSub === '只有速度相關' && !st.csvHead.includes('chest_pause_s'));
      }
      if (id === 'bench' && !I.legacy) {
        check(`${tag} 臥推：停頓與節奏卡出現、沒有姿勢診斷`, st.bench && st.diagSub === '只有速度相關' && !st.main.some(m => m.startsWith('dl_') || m === 'hips_first'));
        check(`${tag} 臥推：CSV 有停頓欄`, st.csvHead.includes('chest_pause_s'));
      }
      if (id === 'deadlift' && I.release === 'full') {
        check(`${tag} 硬舉：指標卡出現、有姿勢診斷（髖先起、槓鈴飄離）`, st.dl && st.main.includes('dl_hip_shoot') && st.main.includes('dl_bar_drift'), st.main.join());
        check(`${tag} 硬舉：中途停住那一下有標出來`, st.notes.includes('dl_hitch') || st.main.includes('dl_hitch'));
      }
      if (id === 'deadlift' && I.release === 'numbers') {
        check(`${tag} 硬舉（只給數字）：指標卡出現、沒有姿勢判讀`, st.dl && !st.main.concat(st.notes).some(m => m.startsWith('dl_')) && st.diagSub === '只有速度相關', st.main.join());
      }
      if (id === 'deadlift') {
        check(`${tag} 硬舉：CSV 有硬舉欄位`, st.csvHead.includes('hip_lead') && st.csvHead.includes('hitch_s'));
      }
      check(`${tag} ${id}：不橫向溢出`, (await overflow()) <= 0);
      await page.screenshot({ path: `${out}_${id}_${tag}.png`, fullPage: true });
      // CSV 下載（一般瀏覽器：a[download]）
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), page.click('#btn-csv')]);
      if (dl) { const p = await dl.path(); const txt = fs.readFileSync(p, 'utf8'); check(`${tag} ${id}：CSV 下載的檔頭正確`, txt.includes(`# exercise,${id}`) && dl.suggestedFilename().includes(id)); }
      else check(`${tag} ${id}：CSV 下載`, false, 'no download');
    }
    // 舊紀錄（review F6）：存著舊版的臥推、硬舉紀錄，分析臥推、硬舉之後，負荷–速度圖用的是同一種平均速度，舊紀錄照樣畫進去
    await page.goto(`${base}?sport=lift`);
    await page.evaluate(() => localStorage.setItem('motionlab.history.v1', JSON.stringify([
      { id: 'b1', ts: 1700000000000, exercise: 'bench', loadKg: 60, bestMv: 0.80, reps: 5, lossPct: 10 },
      { id: 'b2', ts: 1700000100000, exercise: 'bench', loadKg: 70, bestMv: 0.62, reps: 5, lossPct: 12 },
      { id: 'd1', ts: 1700000200000, exercise: 'deadlift', loadKg: 100, bestMv: 0.72, reps: 5, lossPct: 15 },
      { id: 'd2', ts: 1700000300000, exercise: 'deadlift', loadKg: 120, bestMv: 0.60, reps: 3, lossPct: 10 },
    ])));
    for (const ex of ['bench', 'deadlift']) {
      await page.goto(`${base}?sport=lift`);
      await page.selectOption('#settings [name="exercise"]', ex);
      await page.click('#btn-demo');
      await page.waitForSelector('#view-result:not([hidden])');
      await page.waitForTimeout(800);
      check(`${tag} ${ex}：示範是${ex}自己的`, (await page.evaluate(() => window.__motionlab.state.res.exercise)) === ex);
      // 示範模式用模擬紀錄；把 demo 旗標關掉再重畫，就是真實模式下的曲線
      await page.evaluate(() => { window.__motionlab.state.demo = false; window.dispatchEvent(new Event('resize')); });
      await page.waitForTimeout(700);
      const pts = await page.evaluate(() => ({ svg: !!document.querySelector('#lvp-body svg'), list: document.querySelectorAll('#lvp-body .history li').length, text: document.querySelector('#lvp-body').textContent.slice(0, 60) }));
      check(`${tag} ${ex}：兩筆舊紀錄＋這一組，負荷–速度圖畫得出來`, pts.svg && pts.list === 2, JSON.stringify(pts));
      // 這一組的平均速度和舊版算法逐位相同（舊紀錄和新紀錄是同一種數字）
      const same = await page.evaluate(async (ex) => {
        const [{ computeResults }, { MODULES, legacyOf }] = await Promise.all([import('./js/core/session.js'), import('./js/core/exercises/index.js')]);
        const s = window.__motionlab.state;
        const old = computeResults(s.raw, { module: legacyOf(MODULES[ex]) });
        return { now: s.res.summary.best, old: old.summary.best, n: s.res.reps.length, nOld: old.reps.length };
      }, ex);
      check(`${tag} ${ex}：最快一下的平均速度和舊版算法相同`, same.now === same.old, JSON.stringify(same));
    }
    await page.evaluate(() => { localStorage.removeItem('motionlab.history.v1'); localStorage.removeItem('motionlab.settings.v1'); });
    // 切到別的運動再切回來
    await page.goto(`${base}?sport=lift`);
    await page.evaluate(() => window.__motionlab.setSport('tennis'));
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__motionlab.setSport('lift'));
    await page.waitForTimeout(400);
    check(`${tag} 切到網球再切回來：選單與指引還在`, await page.evaluate(() => document.querySelectorAll('#settings [name="exercise"] option').length >= 5 && !!document.querySelector('#lift-guide')));
    check(`${tag} 樣式檔只插入一次`, (await page.evaluate(() => document.querySelectorAll('link[data-sport-css="lift"]').length)) === 1);
  }

  if (mode === 'video') {
    const truth = JSON.parse(fs.readFileSync(file.replace(/\.mp4$/, '.json'), 'utf8'));
    const ex = exOverride || truth.exercise;
    await page.goto(`${base}?sport=lift`);
    // 不上線的動作不在選單：測模組本身時把選項補回去（只在測試裡）
    await page.evaluate((ex) => { const sel = document.querySelector('#settings [name="exercise"]'); if (![...sel.options].some(o => o.value === ex)) sel.append(new Option(ex, ex)); }, ex);
    await page.selectOption('#settings [name="exercise"]', ex);
    await page.selectOption('#settings [name="model"]', 'lite');
    await page.fill('#settings [name="heightCm"]', '175');
    const t0 = Date.now();
    await page.setInputFiles('#file-input', file);
    await page.waitForSelector('#align-panel:not([hidden])', { timeout: 180000 });
    const info = await page.evaluate(() => ({ W: window.__motionlab.state.prep.W }));
    const k = info.W / truth.w;
    // 手動對位：用真值的第一格槓片位置（分析解析度）
    await page.evaluate(([cx, cy, r]) => { const s = window.__motionlab.state; const el = document.querySelector('#align-sample'); el.value = 0; el.dispatchEvent(new Event('input')); s.circle = { cx, cy, r }; }, [truth.plate.cx * k, truth.plate.cy * k, truth.plate.r * k]);
    await page.click('#btn-start');
    const done = await Promise.race([
      page.waitForSelector('#view-result:not([hidden])', { timeout: 900000 }).then(() => 'ok'),
      page.waitForFunction(() => document.querySelector('#work-title').textContent.includes('沒有完成'), null, { timeout: 900000 }).then(() => 'failed'),
    ]);
    if (done !== 'ok') { console.log('RUN FAILED', await page.textContent('#work-status'), errs); await page.screenshot({ path: `${out}_fail.png`, fullPage: true }); await browser.close(); process.exit(1); }
    await page.waitForTimeout(1500);
    const res = await page.evaluate(() => { const r = window.__motionlab.state.res; return { exercise: r.exercise, fps: r.quality.fps, track: r.quality.track?.trackedPct, reps: r.reps.map(x => ({ mv: x.mv, t: [x.tStart, x.tEnd], hitch: x.hitchSec })), lifts: (r.lifts || []).map(L => ({ events: L.events, PV: L.metrics.PV, hMax: L.metrics.hMax, drop: L.metrics.dropCm, xRange: L.metrics.xRangeCm, conf: L.conf, phases: L.phases.map(p => p.id) })), problems: r.problems.map(p => p.id), main: r.diag.main.map(d => d.id), notes: r.diag.notes.map(d => d.id) }; });
    console.log('run', ((Date.now() - t0) / 1000).toFixed(0) + 's', JSON.stringify(res));
    check(`${tag} video：追蹤率 ≥ 95%`, res.track >= 0.95, String(res.track));
    if (truth.kind === 'rep') {
      check(`${tag} video：下數正確`, res.reps.length === truth.reps.length, `${res.reps.length}/${truth.reps.length}`);
      // 平均速度：上線的硬舉沿用舊版的起訖點（review F1），這裡只印和合成真值的誤差（準確度另見 docs/lifts/TEST_REPORT.md，
      // 舊版切分在「離地就有加速度」的剖面上偏低，不當成通過條件）；檢查的是「和舊版算法逐位相同」
      res.reps.forEach((r, i) => { const t = truth.reps[i]; if (t) console.log(`info 第 ${i + 1} 下 MV ${r.mv.toFixed(3)} vs 真值 ${t.mv.toFixed(3)}（${((r.mv / t.mv - 1) * 100).toFixed(1)}%）`); });
      const same = await page.evaluate(async () => {
        const [{ computeResults }, { MODULES, legacyOf }] = await Promise.all([import('./js/core/session.js'), import('./js/core/exercises/index.js')]);
        const s = window.__motionlab.state, ex = s.res.exercise;
        const old = computeResults(s.raw, { module: legacyOf(MODULES[ex]) });
        return s.res.reps.every((r, i) => old.reps[i] && r.mv === old.reps[i].mv);
      });
      check(`${tag} video：每一下的平均速度和舊版算法相同`, same);
    } else {
      check(`${tag} video：試舉次數正確`, res.lifts.length === truth.lifts.length, `${res.lifts.length}/${truth.lifts.length}`);
      const L = res.lifts[0], T = truth.lifts[0];
      if (L && T) {
        const fr = 1 / truth.fps;
        for (const e of ['tLiftoff', 'tPeak', 'tCatch']) check(`${tag} video：${e} 誤差 ≤ 4 格`, Math.abs(L.events[e] - T.ev[e]) <= 4 * fr + 1e-6, `${((L.events[e] - T.ev[e]) / fr).toFixed(1)} 格`);
        check(`${tag} video：PV 誤差 ≤ 10%`, Math.abs(L.PV / T.pv - 1) <= 0.10, `${L.PV.toFixed(3)} vs ${T.pv}`);
        check(`${tag} video：hMax 誤差 ≤ 3 cm`, Math.abs(L.hMax - T.hMax) <= 0.03, `${L.hMax.toFixed(3)} vs ${T.hMax}`);
        check(`${tag} video：下落誤差 ≤ 4 cm`, Math.abs(L.drop - T.drop * 100) <= 4, `${L.drop.toFixed(1)} vs ${T.drop * 100}`);
        check(`${tag} video：沒有姿勢時只切「提拉」`, L.phases.includes('pull') && !L.phases.includes('pull1'));
      }
    }
    check(`${tag} video：不橫向溢出`, (await overflow()) <= 0);
    await page.screenshot({ path: `${out}_video_${tag}.png`, fullPage: true });
  }
  check(`${tag} 沒有 console 錯誤`, errs.length === 0, errs.join(' | ').slice(0, 300));
  console.log(`== ${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
