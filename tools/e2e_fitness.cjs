// 端對端：體能檢測（docs/fitness/SPEC.md 8.2）。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_fitness.cjs [輸出資料夾]
//   VIEWPORTS="400x860,1280x900"（預設兩種都跑）
//   TUG_VIDEO=<影片路徑>（選填：真的跑一次「選影片 → 點兩個標記／沒有標記 → 結果」；公開影片只在本機，不放進版本庫）
//   LIVE_Y4M=<y4m 路徑>（選填：用假相機播這支影片測即時計次）
// 檢查：五個測驗的示範都走到結果頁（大數字、清單、時間軸刻度）；手動改判 → 大數字更新、「已手動修改」；
// 拖曳／微調起點 → 30 秒窗移動、次數重算；存到紀錄 → 重新整理後還在、刪除有效、CSV 欄位；沒有橫向溢出、沒有 console 錯誤；
// 沒有姿勢模型時首頁的說明；切到別的運動再切回來正常；離開即時畫面後相機關閉。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
if (!process.env.URL) { console.error('請設定 URL（例如 URL=http://localhost:8811/index.html）'); process.exit(2); }
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-fitness-'));
const BASE = process.env.URL.replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };
const ARGS = ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];
const IGNORE = /XNNPACK|GL version|gl_context|OpenGL error checking|INFO: Created TensorFlow/;

async function newPage(browser, W, H, extra = {}) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true, ...extra });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push('console: ' + m.text()); });
  return { ctx, page, errors };
}
const R = (page, fn, arg) => page.evaluate(fn, arg);
const st = (page) => R(page, () => { const s = window.__motionlab.state.fitness; return { test: s.test, stage: s.stage, result: s.result ? { headline: s.result.headline, conf: s.result.conf, edited: s.result.edited, reps: s.result.reps, timing: s.result.timing, demo: s.result.demo, saved: s.result.saved } : null, hist: s.historyCount }; });
const overflow = (page) => R(page, () => document.documentElement.scrollWidth - innerWidth);
const headline = (page) => R(page, () => document.querySelector('#fitness-headline .fitness-big-num')?.dataset.value ?? null);

async function run(W, H) {
  const tag = `${W}×${H}`;
  console.log(`\n== ${tag} ==`);
  const browser = await chromium.launch({ args: ARGS });
  const { page, errors } = await newPage(browser, W, H);
  await page.goto(BASE + '?sport=fitness&fitnessTests=all');
  await R(page, () => localStorage.removeItem('motionlab.fitness.settings'));
  for (const k of await R(page, () => Object.keys(localStorage).filter(k => k.startsWith('motionlab.fitness.')))) await R(page, (k) => localStorage.removeItem(k), k);
  await page.goto(BASE + '?sport=fitness&fitnessTests=all');
  await page.waitForSelector('[data-fitness-test]');
  check(`${tag} 首頁：五顆測驗按鈕、設定、怎麼拍、紀錄`, (await page.locator('[data-fitness-test]').count()) === 5 && await page.isVisible('#fitness-settings') && await page.isVisible('#fitness-guide') && await page.isVisible('#fitness-history'));
  if (W < 500) {
    const rows = await R(page, () => { const ys = [...document.querySelectorAll('[data-fitness-test]')].map(b => Math.round(b.getBoundingClientRect().top)); return new Set(ys).size; });
    check(`${tag} 400 px：測驗按鈕兩列（每列 3 顆）`, rows === 2, `rows=${rows}`);
  }
  check(`${tag} 首頁沒有橫向溢出`, (await overflow(page)) <= 0);
  await page.screenshot({ path: path.join(OUT, `home_${W}.png`), fullPage: true });

  // ---------- 五個測驗的示範 ----------
  for (const t of ['sts30', 'tug', 'sls', 'pushup', 'pullup']) {
    await page.click(`[data-fitness-test="${t}"]`);
    await page.click('#fitness-demo');
    await page.waitForSelector('#view-fitness-result:not([hidden]) #fitness-headline', { timeout: 15000 });
    const info = await R(page, () => ({ ticks: document.querySelectorAll('[data-fitness-tick]').length, rows: document.querySelectorAll('[data-fitness-rep], [data-phase]').length, player: !!document.querySelector('#fitness-player .pplayer-stage') }));
    const s = await st(page);
    check(`${tag} ${t} 示範：結果頁有大數字、清單、時間軸刻度、回放`, s.result?.headline && info.rows > 0 && (t === 'tug' || info.ticks > 0) && info.player, JSON.stringify({ hl: s.result?.headline?.value, ...info }));
    check(`${tag} ${t} 結果頁沒有橫向溢出`, (await overflow(page)) <= 0);
    await page.screenshot({ path: path.join(OUT, `result_${t}_${W}.png`), fullPage: true });
    // 回放與刻度：點刻度跳過去
    if (info.ticks) {
      const t0 = await R(page, () => window.__motionlab.state.fitness.result && document.querySelector('.pplayer-seek').value);
      await page.locator('[data-fitness-tick]').nth(Math.min(2, info.ticks - 1)).click();
      const t1 = await R(page, () => document.querySelector('.pplayer-seek').value);
      check(`${tag} ${t} 點時間軸刻度 → 回放跳到那一下`, Number(t1) !== Number(t0), `${t0} → ${t1}`);
    }
    if (t === 'tug') check(`${tag} tug 示範：有標記 → 有步行速度`, await page.isVisible('#fitness-speed-out'));
    if (t === 'sts30') {
      // 手動改判：第一下有效 → 無效
      const before = Number(await headline(page));
      await page.locator('[data-fitness-rep] [data-act="toggle"]').first().click();
      const after = Number(await headline(page));
      check(`${tag} 手動改判一下 → 大數字更新、出現「已手動修改」`, after === before - 1 && await page.isVisible('#fitness-edited') && await page.isVisible('#fitness-auto'), `${before} → ${after}`);
      await page.click('#fitness-reset-edits');
      check(`${tag} 回到自動判斷`, Number(await headline(page)) === before && !(await page.isVisible('#fitness-edited')));
      // 新增一下
      await page.locator('[data-fitness-tick]').first().click();
      await page.click('#fitness-add');
      check(`${tag} 在目前時間新增一下 → 大數字 +1`, Number(await headline(page)) === before + 1);
      await page.click('#fitness-add');
      check(`${tag} 同一個時間再按一次「新增一下」→ 不重複加`, Number(await headline(page)) === before + 1 && (await page.textContent('#fitness-action-msg')).includes('已經手動加過'));
      await page.click('#fitness-reset-edits');
      // 起點微調 → 30 秒窗移動、次數重算
      const s0 = (await st(page)).result.timing;
      for (let i = 0; i < 45; i++) await page.click('[data-fitness-nudge="start+1"]');
      const s1 = (await st(page)).result;
      const outs = await R(page, () => [...document.querySelectorAll('#fitness-reps [data-fitness-rep]')].map(r => r.classList.contains('out')));
      check(`${tag} 微調 30 秒窗的起點（+45 格）→ 窗移動、次數重算（第一下移出窗外、最後一下移進來）`, s1.timing.tStart > s0.tStart + 1.4 && Math.abs(s1.timing.tStop - s1.timing.tStart - 30) < 1e-6 && s1.timing.startAdjusted && outs[0] === true && outs[outs.length - 1] === false, `${s0.tStart.toFixed(2)} → ${s1.timing.tStart.toFixed(2)}, ${before} → ${await headline(page)}, out=${outs.map(Number).join('')}`);
      // 拖曳起點標記
      const box = await page.locator('[data-fitness-marker="start"]').boundingBox();
      const tl = await page.locator('#fitness-timeline').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(tl.x + 2, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
      const s2 = (await st(page)).result.timing;
      check(`${tag} 拖曳起點標記 → 起點跟著移動`, s2.tStart < s1.timing.tStart - 0.5, `${s1.timing.tStart.toFixed(2)} → ${s2.tStart.toFixed(2)}`);
      // 模擬資料不能存到紀錄（審查第一輪 6）
      check(`${tag} 模擬資料：「存到紀錄」停用、說明不能存`, await page.isDisabled('#fitness-save') && await page.isVisible('#fitness-demo-nosave'));
      // CSV
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), page.click('#fitness-csv')]);
      if (dl) {
        const p = path.join(OUT, `result_${W}.csv`); await dl.saveAs(p);
        const txt = fs.readFileSync(p, 'utf8');
        check(`${tag} 下載 CSV：UTF-8 BOM、表頭欄位`, txt.startsWith('\uFEFF') && txt.includes('序號,時間（秒）,判定,無效原因,在計時內,關鍵數值,已手動修改'), txt.slice(1, 60));
      } else check(`${tag} 下載 CSV`, false, '沒有下載事件');
    }
    await page.click('#btn-home');
    await page.waitForSelector('#view-home:not([hidden])');
  }

  // ---------- 紀錄：重新整理後還在、刪除、CSV ----------
  // 模擬資料不能存，所以直接用紀錄模組存一筆「不是模擬」的分析結果（同一個頁面、同一個 localStorage）
  const seeded = await R(page, async () => {
    const { createFitnessHistory } = await import(new URL('js/app/fitness-store.js', location.href).href);
    const { synthSts } = await import(new URL('js/sports/fitness/synth.js', location.href).href);
    const { analyze } = await import(new URL('js/sports/fitness/index.js', location.href).href);
    const s = synthSts({});
    return createFitnessHistory().save(analyze('sts30', s.frames, { width: s.width, height: s.height }), { model: 'full' }).ok;
  });
  check(`${tag} 存一筆紀錄（直接用紀錄模組）`, seeded === true);
  await page.reload();
  await page.waitForSelector('[data-fitness-test]');
  await page.click('[data-fitness-test="sts30"]');
  const rowsBefore = await page.locator('#fitness-history [data-fitness-del]').count();
  check(`${tag} 重新整理後紀錄還在`, rowsBefore === 1, `rows=${rowsBefore}`);
  const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), page.click('#fitness-hist-csv')]);
  if (dl2) { const p = path.join(OUT, `history_${W}.csv`); await dl2.saveAs(p); const txt = fs.readFileSync(p, 'utf8'); check(`${tag} 紀錄 CSV 的欄位`, txt.startsWith('\uFEFF日期,測驗,結果,單位,結果的意思,嘗試次數,信心,已手動修改,設定') && txt.includes('30 秒椅子坐站') && txt.includes('30 秒內的有效次數'), txt.slice(0, 80)); }
  else check(`${tag} 紀錄 CSV`, false, '沒有下載事件');
  // 刪除要確認（審查第一輪 9）：第一下只出現「確定刪除／取消」
  await page.click('#fitness-history [data-fitness-del]');
  check(`${tag} 按刪除 → 先問「確定刪除」，紀錄還在`, await page.isVisible('#fitness-del-confirm') && (await page.locator('#fitness-history .fitness-hist-row').count()) === 1);
  await page.click('#fitness-del-cancel');
  check(`${tag} 取消 → 紀錄還在`, (await page.locator('#fitness-history [data-fitness-del]').count()) === 1 && !(await page.isVisible('#fitness-del-confirm')));
  await page.click('#fitness-history [data-fitness-del]');
  await page.click('#fitness-del-confirm');
  check(`${tag} 確定刪除 → 紀錄刪掉`, (await page.locator('#fitness-history .fitness-hist-row').count()) === 0);
  // 上次選的測驗記住了
  await page.click('[data-fitness-test="pushup"]');
  await page.reload();
  await page.waitForSelector('[data-fitness-test]');
  check(`${tag} 上次選的測驗記在設定裡`, await R(page, () => document.querySelector('[data-fitness-test="pushup"]').getAttribute('aria-pressed') === 'true'));

  // ---------- 上線分級（gates.js）：一般網址只看得到通過驗證的測驗；只給數字的測驗不顯示有效／無效 ----------
  await page.goto(BASE + '?sport=fitness');
  await page.waitForSelector('[data-fitness-test]');
  const shown = await R(page, () => [...document.querySelectorAll('[data-fitness-test]')].map(b => b.dataset.fitnessTest));
  const gates = await R(page, async () => (await import(new URL('js/sports/fitness/gates.js', location.href).href)).GATES);
  const expect = ['sts30', 'tug', 'sls', 'pushup', 'pullup'].filter(t => gates[t].level !== 'hidden');
  check(`${tag} 一般網址：只列出通過驗證的測驗（${expect.join('、')}）`, shown.join() === expect.join(), shown.join());
  // 分級寫死（審查第一輪 12）：改了 gates.js 卻沒改報告，這裡會失敗
  check(`${tag} 上線分級＝伏地挺身只給數字，其他四項不上線`, JSON.stringify(Object.fromEntries(Object.entries(gates).map(([k, v]) => [k, v.level]))) === JSON.stringify({ sts30: 'hidden', tug: 'hidden', sls: 'hidden', pushup: 'numbers', pullup: 'hidden' }));
  const HIDDEN_WORDS = /椅子坐站|起身行走|單腳站立|引體向上|量秒數/;
  const VALIDITY_WORDS = /有效|無效|下巴|過槓|塌腰|身體線/;
  const homeText = await R(page, () => document.querySelector('#view-home').innerText);
  const heroText = await R(page, () => { const t = document.querySelector('h1[data-sport="fitness"]'); return t ? t.innerText : ''; });
  check(`${tag} 一般網址首頁：標題與文字不提不上線的測驗、不說有效／無效`, !HIDDEN_WORDS.test(homeText) && !VALIDITY_WORDS.test(homeText) && /伏地挺身/.test(heroText), `${(homeText.match(HIDDEN_WORDS) || homeText.match(VALIDITY_WORDS) || [''])[0]}｜標題：${heroText.slice(0, 40)}`);
  for (const t of expect.filter(t => gates[t].level === 'numbers')) {
    await page.click(`[data-fitness-test="${t}"]`);
    check(`${tag} ${t}：首頁說明「只顯示嘗試次數」`, (await page.textContent('#sport-home')).includes('只顯示「嘗試次數」'));
    await page.click('#fitness-demo');
    await page.waitForSelector('#view-fitness-result:not([hidden]) #fitness-headline');
    const g = await R(page, () => ({ explainOk: /算一次嘗試/.test(document.querySelector('#fitness-explain')?.textContent || '') && !/有效/.test(document.querySelector('#fitness-explain')?.textContent || ''), label: document.querySelector('.fitness-head-label')?.textContent, toggles: document.querySelectorAll('[data-act="toggle"]').length, colored: document.querySelectorAll('.fitness-tick-v, .fitness-tick-x').length, neutral: document.querySelectorAll('.fitness-tick-n').length, chips: document.querySelectorAll('.fitness-chip-v, .fitness-chip-x').length }));
    check(`${tag} ${t}（只給數字）：大數字是嘗試次數、刻度不上色、沒有有效／無效與改判按鈕`, g.label === '嘗試次數' && g.explainOk && g.toggles === 0 && g.colored === 0 && g.neutral > 0 && g.chips === 0, JSON.stringify(g));
    const dom = await R(page, () => ({ dataValid: document.querySelectorAll('#view-fitness-result [data-valid]').length, emptySlot: [...document.querySelectorAll('[data-fitness-tick]')].filter(b => /，，/.test(b.getAttribute('aria-label') || '')).length, vals: document.querySelectorAll('#fitness-reps .fitness-vals').length }));
    check(`${tag} ${t}（只給數字）：DOM 沒有 data-valid、刻度的 aria-label 沒有空格、清單沒有每一下的角度`, dom.dataValid === 0 && dom.emptySlot === 0 && dom.vals === 0, JSON.stringify(dom));
    const resText = await R(page, () => document.querySelector('#view-fitness-result').innerText);
    check(`${tag} ${t}（只給數字）：結果頁看得到的文字沒有有效／無效、下巴、身體線；說不是測驗成績`, !VALIDITY_WORDS.test(resText) && /不是測驗成績/.test(resText), (resText.match(VALIDITY_WORDS) || [''])[0] + '…' + resText.slice(Math.max(0, resText.search(VALIDITY_WORDS) - 30), resText.search(VALIDITY_WORDS) + 30));
    const [dl3] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), page.click('#fitness-csv')]);
    if (dl3) {
      const p = path.join(OUT, `result_${t}_numbers_${W}.csv`); await dl3.saveAs(p);
      const txt = fs.readFileSync(p, 'utf8');
      check(`${tag} ${t}（只給數字）：下載的 CSV 沒有判定、無效原因與任何有效性數值`, txt.startsWith('\uFEFF序號,時間（秒）,在計時內,已手動修改') && !/判定|無效|有效|下巴|過槓|身體線|塌|手肘|°/.test(txt), txt.slice(1, 120).replace(/\r?\n/g, ' / '));
    } else check(`${tag} ${t}（只給數字）：下載 CSV`, false, '沒有下載事件');
    await page.click('#fitness-copy').catch(() => {});
    await page.screenshot({ path: path.join(OUT, `result_${t}_numbers_${W}.png`), fullPage: true });
    await page.click('#btn-home');
    await page.waitForSelector('#view-home:not([hidden])');
  }
  check(`${tag} 沒有完整上線的測驗時，不顯示「開相機即時計次」`, expect.some(t => gates[t].level === 'full') || !(await page.isVisible('#fitness-live')));
  await page.screenshot({ path: path.join(OUT, `home_default_${W}.png`), fullPage: true });

  // ---------- 切到別的運動再切回來 ----------
  await R(page, () => window.__motionlab.setSport('lift'));
  await page.waitForTimeout(300);
  await R(page, () => window.__motionlab.setSport('fitness'));
  await page.waitForSelector('[data-fitness-test]');
  check(`${tag} 切到重量訓練再切回來：首頁正常`, await page.isVisible('#fitness-demo') && await R(page, () => window.__motionlab.state.sport === 'fitness'));

  // ---------- 即時模式（假相機） ----------
  if (await page.isVisible('#fitness-live')) {
    await page.click('#fitness-live');
    await page.waitForSelector('#view-fitness-live:not([hidden])');
    check(`${tag} 即時計次畫面打開`, await page.isVisible('#fitness-live-start'));
    await page.click('#btn-home');
    check(`${tag} 離開即時畫面 → 相機關閉`, await R(page, () => !window.__motionlab.state.fitness.live.hasStream));
  }
  check(`${tag} 沒有 console 錯誤`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
}

async function noModel() {
  // 姿勢模型不在（把內建模型檔的請求擋掉）：首頁說明「需要姿勢模型」、不讓選檔
  const browser = await chromium.launch({ args: ARGS });
  const { ctx, page } = await newPage(browser, 400, 860);
  await ctx.route(/pose_landmarker_.*\.task/, r => r.fulfill({ status: 404, body: 'not found' }));
  await page.goto(BASE + '?sport=fitness');
  await page.waitForSelector('[data-fitness-test]');
  await page.waitForSelector('#fitness-nomodel', { timeout: 15000 }).catch(() => null);
  const info = await R(page, () => ({ note: document.querySelector('#fitness-nomodel')?.textContent || '', disabled: document.querySelector('#fitness-file')?.disabled, modelBox: !document.querySelector('#model-box').hidden }));
  check('沒有姿勢模型：首頁說明「體能檢測需要姿勢模型」、選檔停用、姿勢模型卡片出現', /需要姿勢模型/.test(info.note) && info.disabled === true && info.modelBox, JSON.stringify(info));
  await page.screenshot({ path: path.join(OUT, 'nomodel_400.png'), fullPage: true });
  await page.click('#fitness-demo');
  await page.waitForSelector('#view-fitness-result:not([hidden])');
  check('沒有姿勢模型：示範照樣可以看', !!(await headline(page)));
  await browser.close();
}

async function tugFile() {
  const video = process.env.TUG_VIDEO;
  if (!video) { console.log('SKIP  起身行走的選檔流程（沒有設定 TUG_VIDEO）'); return; }
  const browser = await chromium.launch({ args: ARGS });
  const { page, errors } = await newPage(browser, 400, 860);
  for (const mode of ['markers', 'skip']) {
    await page.goto(BASE + '?sport=fitness&fitnessTests=all');
    await page.waitForSelector('[data-fitness-test]');
    await page.click('[data-fitness-test="tug"]');
    await page.setInputFiles('#fitness-file', video);
    await page.waitForSelector('#fitness-confirm-yes', { timeout: 60000 });
    await page.screenshot({ path: path.join(OUT, `tug_confirm_${mode}.png`) });
    await page.click('#fitness-confirm-yes');
    await page.waitForSelector('.ppick-canvas', { timeout: 10000 });
    if (mode === 'markers') {
      const b = await page.locator('.ppick-canvas').boundingBox();
      // 影片裡沒有真的膠帶：點畫面下方的兩個點當作地面標記（只檢查流程）
      await page.mouse.click(b.x + b.width * 0.85, b.y + b.height * 0.93);
      await page.mouse.click(b.x + b.width * 0.15, b.y + b.height * 0.93);
      await page.click('[data-ppick="done"]');
    } else await page.click('#fitness-markers-skip');
    await page.waitForSelector('#view-fitness-result:not([hidden])', { timeout: 600000 });
    const s = await st(page);
    const txt = await R(page, () => document.querySelector('#view-fitness-result').textContent);
    if (mode === 'markers') check('起身行走（真的影片）：點兩個標記 → 走完流程、結果頁說明', !!s.result, s.result?.headline ? `${s.result.headline.value} 秒` : (txt.match(/[^。]*。/) || [''])[0]);
    else check('起身行走（真的影片）：按「沒有標記」→ 沒有步行速度、有「距離未驗證」或拒絕說明', !(await page.isVisible('#fitness-speed-out')) && (/距離未驗證/.test(txt) || await page.isVisible('#fitness-refused')), (txt.match(/距離未驗證|追蹤的對象跳來跳去|[^。]{0,40}拒絕/) || [''])[0]);
    await page.screenshot({ path: path.join(OUT, `tug_result_${mode}.png`), fullPage: true });
  }
  check('起身行走（真的影片）：沒有 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
}

async function liveFake() {
  const y4m = process.env.LIVE_Y4M;
  if (!y4m) { console.log('SKIP  即時計次的假相機測試（沒有設定 LIVE_Y4M）'); return; }
  const browser = await chromium.launch({ args: [...ARGS, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`] });
  const { ctx, page, errors } = await newPage(browser, 400, 860);
  await ctx.grantPermissions(['camera']);
  await page.goto(BASE + '?sport=fitness&fitnessTests=all');
  await page.waitForSelector('[data-fitness-test]');
  await page.click(`[data-fitness-test="${process.env.LIVE_TEST || 'pullup'}"]`);
  await page.click('#fitness-live');
  await page.click('#fitness-live-start');
  await page.waitForFunction(() => window.__motionlab.state.fitness.live.running, null, { timeout: 60000 });
  await page.waitForTimeout(Number(process.env.LIVE_MS || 30000));
  const live = await R(page, () => window.__motionlab.state.fitness.live);
  await page.click('#fitness-live-stop');
  check('即時計次：相機有畫面、逐格送進計數器', live.frames > 20, JSON.stringify(live));
  check('即時計次：停止後相機關閉', await R(page, () => !window.__motionlab.state.fitness.live.hasStream));
  await page.screenshot({ path: path.join(OUT, 'live_400.png'), fullPage: true });
  if (await page.isVisible('#fitness-live-result')) {
    await page.click('#fitness-live-result');
    await page.waitForSelector('#view-fitness-result:not([hidden])');
    const s = await st(page);
    console.log(`INFO  即時計次 ${live.count} 下；同一批影格的離線分析：${s.result?.headline ? s.result.headline.value + ' 下' : '拒絕（' + (await R(page, () => document.querySelector('#fitness-refused')?.textContent || '')).slice(0, 60) + '）'}`);
  }
  check('即時計次：沒有 console 錯誤', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  for (const [W, H] of VIEWPORTS) await run(W, H);
  await noModel();
  await tugFile();
  await liveFake();
  console.log(`\n${pass} passed, ${fail} failed  （截圖：${OUT}）`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
