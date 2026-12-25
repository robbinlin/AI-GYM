// 端對端：跆拳道的比賽標記（docs/taekwondo/SPEC.md 10.3 的 A 部分）。
// 用法：node tools/e2e_taekwondo.cjs [輸出資料夾]   （先啟動 node tools/serve.mjs <port> .，並設定 URL=http://localhost:<port>/index.html）
//       VIEWPORTS="400x860,1280x900"
//       VIDEO=<影片檔>：可選；有給才跑「影片模式」那幾項（每種螢幕多幾項），沒給時總數少幾項、不算失敗；VIDEO=<短影片>（可選：工具當場產生、不進版本庫）
// 比分的預期值是手算的（分值 1／2／4／3／5、減分給對方 1 分、12 分差、5 次減分）。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-taekwondo-'));
const URL0 = (process.env.URL || 'http://localhost:8765/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };
const DISC = '本工具記錄的是你輸入的得分，不判定踢擊是否有效，不能取代電子護具或裁判。';

async function run(W, H) {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
  // 這個運動依上線門檻先隱藏（manifest status 'planned'）：測試時用 page.route 把 manifest 暫時改成 beta（不改任何程式檔），才能走完整流程
  await ctx.route('**/js/sports/taekwondo/manifest.js', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, body: (await res.text()).replace(/^(\s*)status: 'planned',/m, "$1status: 'beta',") });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  const R = (fn, a) => page.evaluate(fn, a);
  const tag = `${W}×${H}`;
  console.log(`\n== ${tag} ==`);
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  const S = () => R(() => window.__motionlab.state.taekwondo);
  const text = (sel) => page.$eval(sel, e => e.textContent.trim()).catch(() => null);
  const score = async () => `${await text('#taekwondo-pts-chung')}-${await text('#taekwondo-pts-hong')}`;
  const discVisible = () => R((d) => [...document.querySelectorAll('main > section:not([hidden]) .taekwondo-disclaimer, #sport-home .taekwondo-disclaimer')].some(e => e.textContent.includes(d)), DISC);
  const banned = () => R(() => /自動計分|有效擊中/.test(document.body.innerText));
  const q = (side, key) => page.click(`[data-q="${side}-${key}"]`);
  async function newMatch(opts = {}) {
    await page.click('#taekwondo-btn-novideo');
    await page.waitForSelector('#taekwondo-setup-form');
    await page.fill('#taekwondo-s-title', opts.title || '測試');
    if (opts.cName) await page.fill('#taekwondo-s-cName', opts.cName);
    if (opts.format) await page.selectOption('#taekwondo-s-format', opts.format);
    check(`${tag} 設定畫面有聲明`, await discVisible());
    await page.click('#taekwondo-btn-start');
    await page.waitForSelector('#taekwondo-scorebar');
  }

  await page.goto(URL0);
  await R(() => localStorage.clear());
  await page.goto(URL0 + '?sport=taekwondo');
  await page.waitForSelector('#taekwondo-btn-novideo');
  check(`${tag} 首頁：按鈕、聲明、踢擊速度不開放的說明`, (await text('label[for="file-input"]')) === '標記比賽（選影片）' && await discVisible() && /踢擊速度/.test(await text('.taekwondo-kick-note') || ''));
  check(`${tag} 首頁不溢出、沒有「自動計分」字樣`, (await overflow()) <= 0 && !(await banned()));
  await page.screenshot({ path: path.join(OUT, `tkd_home_${W}.png`), fullPage: true });

  // ---------- 示範 ----------
  await page.click('#btn-demo');
  await page.waitForSelector('#taekwondo-scorebar');
  check(`${tag} 示範：模擬資料、聲明`, (await S()).demo && /模擬資料/.test(await text('#taekwondo-scorebar')) && await discVisible());
  await page.screenshot({ path: path.join(OUT, `tkd_tag_demo_${W}.png`) });
  await page.click('#taekwondo-to-analysis');
  await page.waitForSelector('.taekwondo-sections .taekwondo-sec');
  const secs = await R(() => [...document.querySelectorAll('.taekwondo-sections .taekwondo-sec')].map(s => ({ t: s.dataset.sec, n: s.textContent.length })));
  check(`${tag} 分析頁每一區都有內容（${secs.length} 區）`, secs.length >= 12 && secs.every(s => s.n > 12), secs.filter(s => s.n <= 12).map(s => s.t).join(','));
  check(`${tag} 分析頁不溢出、有聲明`, (await overflow()) <= 0 && await discVisible());
  const b0 = await text('[data-sec="得分來源"]');
  await page.selectOption('#taekwondo-f-round', '1');
  check(`${tag} 篩選（第 1 回合）改變數字`, b0 !== await text('[data-sec="得分來源"]'));
  await page.selectOption('#taekwondo-f-side', 'hong');
  check(`${tag} 篩選（只看紅方）`, !/青方/.test(await text('[data-sec="得分來源"]')));
  await page.selectOption('#taekwondo-f-round', ''); await page.selectOption('#taekwondo-f-side', '');
  const nb = await page.$('[data-sec="得分來源"] .taekwondo-num');
  const ids = (await nb.getAttribute('data-ids')).split(',');
  await nb.click();
  const drill = await R(() => [...document.querySelectorAll('#taekwondo-drill [data-drill]')].map(b => b.dataset.drill));
  check(`${tag} 點數字回到事件清單`, drill.length === ids.length && drill[0] === ids[0]);
  await page.click(`#taekwondo-drill [data-drill="${drill[0]}"]`);
  check(`${tag} 點清單裡的事件回到標記畫面並打開它`, !!(await page.$(`[data-ev="${drill[0]}"] #taekwondo-editor`)));
  await page.click('#taekwondo-to-analysis');
  await page.screenshot({ path: path.join(OUT, `tkd_analysis_${W}.png`), fullPage: true });
  for (const [btn, head] of [['#taekwondo-csv-events', '\uFEFFRound,Event_No,Video_Time,Round_Clock,Kind,By,Technique,Target,Turning,Points,Score_Chung_After,Score_Hong_After,Leg,Stance,Situation,Reason,Diff_After'], ['#taekwondo-csv-rounds', '\uFEFFRound,Golden,Score_Chung,Score_Hong,Gamjeom_Chung,Gamjeom_Hong,Winner,Method,Criteria,Duration_Sec,Effective_Sec']]) {
    const dl = page.waitForEvent('download');
    await page.click(btn);
    const p = path.join(OUT, `tkd_${btn.slice(14)}_${W}.csv`);
    await (await dl).saveAs(p);
    check(`${tag} ${btn} 表頭正確`, fs.readFileSync(p, 'utf8').startsWith(head));
  }
  await page.click('#btn-home');

  // ---------- 碼表模式：每一種得分與減分各一次，比分每一步和手算相同；12 分差 ----------
  await newMatch({ title: '比分測試', cName: '<img src=x onerror=window.__pwned=1>青' });
  await page.click('#taekwondo-round-start');
  const steps = [['chung', 'punch', '1-0'], ['hong', 'punch', '1-1'], ['chung', 'trunk', '3-1'], ['hong', 'trunk', '3-3'], ['chung', 'trunkTurn', '7-3'], ['hong', 'trunkTurn', '7-7'],
    ['chung', 'head', '10-7'], ['hong', 'head', '10-10'], ['chung', 'headTurn', '15-10'], ['hong', 'headTurn', '15-15'], ['chung', 'gamjeom', '15-16'], ['hong', 'gamjeom', '16-16'],
    ['chung', 'headTurn', '21-16'], ['chung', 'headTurn', '26-16'], ['chung', 'headTurn', '31-16']];
  let bad = [];
  for (const [s, k, want] of steps) { await q(s, k); const got = await score(); if (got !== want) bad.push(`${s} ${k}：${got}（應該 ${want}）`); }
  check(`${tag} 每一步的比分都和手算相同（15 步）`, !bad.length, bad.join(' | '));
  check(`${tag} 減分次數`, (await text('#taekwondo-gj-chung')) === '減分 1' && (await text('#taekwondo-gj-hong')) === '減分 1');
  check(`${tag} 15 分差：回合自動標示結束（分差勝）`, /青方勝（分差勝）/.test(await text('#taekwondo-round-over') || ''));
  await q('hong', 'punch');
  check(`${tag} 回合結束後再按得分不計分，列表標示`, (await score()) === '31-16' && /回合結束之後/.test(await text('#taekwondo-list') || ''));
  check(`${tag} 名稱裡的標籤只當文字`, !(await R(() => window.__pwned)) && /<img/.test(await text('#taekwondo-sb-chung') || ''));
  // 第 2 回合：平分 4-4，依轉身得分決定
  await page.click('#taekwondo-round-next');
  await page.click('#taekwondo-round-start');
  await q('chung', 'trunkTurn'); await q('hong', 'trunk'); await q('hong', 'trunk');
  await page.click('#taekwondo-round-end');
  check(`${tag} 回合結束平分：畫面列出逐項比較並由轉身得分決定`, /轉身技術得分/.test(await text('#taekwondo-tiebreak') || '') && /青方勝（判定/.test(await text('#taekwondo-round-over') || ''));
  check(`${tag} 2-0：比賽結束、不能再開第 3 回合`, /比賽結束：青方勝/.test(await text('#taekwondo-result') || '') && !(await page.$('#taekwondo-round-next')));
  // 比賽有結果後仍可以取消決定比賽的那一個回合結束（review round 2）
  await page.click('#taekwondo-round-reopen');
  check(`${tag} 比賽有結果後取消回合結束：比賽重新開放`, !(await page.$('#taekwondo-result')) && !!(await page.$('#taekwondo-round-end')));
  await page.click('#taekwondo-round-end');
  check(`${tag} 再按回合結束：結果回來`, /比賽結束：青方勝/.test(await text('#taekwondo-result') || ''));
  check(`${tag} 標記畫面不溢出、有聲明、沒有「自動計分」字樣`, (await overflow()) <= 0 && await discVisible() && !(await banned()));
  await page.screenshot({ path: path.join(OUT, `tkd_tag_${W}.png`) });
  // 鍵盤 6 筆、補細節、改時間、刪除、復原與重做、比分修正
  await page.selectOption('#taekwondo-round-sel', '1');
  await page.evaluate(() => document.activeElement?.blur());
  const old = new Set((await S()).match.events.map(e => e.id));
  for (const k of ['1', '2', '7', '9', 'q', 'p']) await page.keyboard.press(k);
  const evs = (await S()).match.events.filter(e => !old.has(e.id)).sort((a, b) => a.id.localeCompare(b.id));
  check(`${tag} 鍵盤完成 6 筆事件`, evs.length === 6 && evs.map(e => `${e.by[0]}${e.kind[0]}`).join('') === 'cscshshscghg', evs.map(e => `${e.by[0]}${e.kind[0]}`).join(''));
  const last = evs.at(-3);
  await page.click(`[data-ev="${last.id}"] .taekwondo-ev-main`);
  await page.selectOption('#taekwondo-editor [data-field="leg"]', 'L');
  await page.selectOption('#taekwondo-editor [data-field="situation"]', '反擊');
  let ev = (await S()).match.events.find(e => e.id === last.id);
  check(`${tag} 補細節（左腳、反擊）`, ev.leg === 'L' && ev.situation === '反擊');
  await page.click('#taekwondo-editor [data-act="delete"]');
  check(`${tag} 刪除事件`, !(await S()).match.events.some(e => e.id === last.id));
  await page.click('#taekwondo-undo');
  check(`${tag} 復原`, (await S()).match.events.some(e => e.id === last.id));
  await page.click('#taekwondo-redo');
  check(`${tag} 重做`, !(await S()).match.events.some(e => e.id === last.id));
  await page.keyboard.press('Control+z');
  check(`${tag} Ctrl+Z`, (await S()).match.events.some(e => e.id === last.id));
  await page.selectOption('#taekwondo-round-sel', '2');
  const before = await score();
  await page.click('#taekwondo-other > summary');
  await page.fill('#taekwondo-o-delta', '-2');
  await page.selectOption('#taekwondo-o-side', 'chung');
  await page.click('#taekwondo-o-adjust');
  check(`${tag} 比分修正（第 2 回合青 −2）`, (await S()).match.events.some(e => e.kind === 'adjust' && e.delta === -2) && before !== await score(), `${before} → ${await score()}`);
  // 重新整理後還在；JSON 來回
  const mid = (await S()).match.id, nEv = (await S()).match.events.length;
  await page.goto(URL0 + '?sport=taekwondo');
  await page.waitForSelector(`#taekwondo-saved [data-id="${mid}"]`);
  await page.click(`#taekwondo-saved [data-id="${mid}"] [data-act="open"]`);
  await page.waitForSelector('#taekwondo-scorebar');
  check(`${tag} 重新整理後還在`, (await S()).match.events.length === nEv);
  await page.selectOption('#taekwondo-round-sel', '2');
  check(`${tag} 重新整理後仍可以取消回合結束`, !!(await page.$('#taekwondo-round-reopen')));
  const dl = page.waitForEvent('download');
  await page.click('#taekwondo-export-json');
  const jp = path.join(OUT, `tkd_${W}.json`);
  await (await dl).saveAs(jp);
  const exported = JSON.parse(fs.readFileSync(jp, 'utf8'));
  await page.click('#btn-home');
  await page.setInputFiles('#taekwondo-json-input', jp);
  await page.waitForSelector('#taekwondo-scorebar');
  check(`${tag} JSON 來回相同`, JSON.stringify((await S()).match.events) === JSON.stringify(exported.events));
  await page.click('#btn-home');
  // 竄改過的檔案
  const bads = [['{', ''], [JSON.stringify({ ...exported, sport: 'karate' }), ''], [JSON.stringify({ ...exported, version: 9 }), ''], [JSON.stringify({ ...exported, events: [{ kind: 'kick', by: 'chung', round: 1 }] }), ''], [JSON.stringify({ ...exported, events: [{ kind: 'score', by: 'blue', round: 1 }] }), ''],
    [JSON.stringify({ ...exported, meta: { ...exported.meta, rules: { ...exported.meta.rules, format: 'x' } } }), ''], [JSON.stringify({ ...exported, rounds: [{ no: 1, tStart: 9, tEnd: 1 }] }), ''], [JSON.stringify({ ...exported, events: [{ kind: 'score', by: 'chung', round: 1, technique: '飛踢' }] }), ''], [JSON.stringify({ ...exported, ended: { round: 1, winner: 'x', method: 'RSC' } }), ''], ['[]', '']];
  let rej = 0;
  for (const [t] of bads) {
    const p = path.join(OUT, `bad_${W}.json`); fs.writeFileSync(p, t);
    await page.setInputFiles('#taekwondo-json-input', p); await page.waitForTimeout(120);
    const err = await R(() => { const e = document.querySelector('#home-error'); return e && !e.hidden ? e.textContent : ''; });
    if (/不能載入/.test(err) && !(await R(() => document.querySelector('#view-home').hidden))) rej++;
  }
  check(`${tag} 10 種竄改過的檔案都被拒絕並留在首頁`, rej === bads.length, `${rej}/${bads.length}`);

  // ---------- 碼表模式中途重新整理：碼表接著走，回合結束不會丟掉之前的分；回合結束後的修正；取消回合結束（review round 1） ----------
  await newMatch({ title: '重新整理' });
  await page.click('#taekwondo-sw-toggle');
  await page.waitForTimeout(700);
  await page.click('#taekwondo-round-start');
  await page.waitForTimeout(700);
  await q('chung', 'head'); await q('chung', 'head');
  const rid = (await S()).match.id;
  await page.goto(URL0 + '?sport=taekwondo');
  await page.waitForSelector(`#taekwondo-saved [data-id="${rid}"]`);
  await page.click(`#taekwondo-saved [data-id="${rid}"] [data-act="open"]`);
  await page.waitForSelector('#taekwondo-scorebar');
  check(`${tag} 重新打開：碼表從已記的時間接著走（不是 0）`, (await text('#taekwondo-sw-time')) !== '0:00.0', await text('#taekwondo-sw-time'));
  await page.click('#taekwondo-sw-toggle');
  await page.waitForTimeout(300);
  await q('hong', 'trunk');
  await page.click('#taekwondo-round-end');
  check(`${tag} 重新整理後繼續、回合結束：比分不變（6-2、青方勝）`, (await score()) === '6-2' && /青方勝（時間到比分領先）/.test(await text('#taekwondo-round-over') || ''), `${await score()} ${await text('#taekwondo-round-over')}`);
  const ord = (await S()).match.events.map(e => e.by).join(',');
  check(`${tag} 事件順序沒有被打亂`, ord === 'chung,chung,hong', ord);
  await page.click('#taekwondo-other > summary');
  await page.fill('#taekwondo-o-delta', '1');
  await page.selectOption('#taekwondo-o-side', 'hong');
  await page.click('#taekwondo-o-adjust');
  check(`${tag} 回合結束後輸入的比分修正仍計分`, (await score()) === '6-3', await score());
  await page.click('#taekwondo-round-reopen');
  check(`${tag} 取消回合結束：回合重新開放`, !!(await page.$('#taekwondo-round-end')) && !(await page.$('#taekwondo-round-over')));
  await page.click('#btn-home');
  // 平分全部相同 → 要求判定
  await newMatch({ title: '判定' });
  await page.click('#taekwondo-round-start'); await q('chung', 'trunk'); await q('hong', 'trunk'); await page.click('#taekwondo-round-end');
  check(`${tag} 平分全部相同：要求選判定`, !!(await page.$('#taekwondo-decision')));
  await page.click('[data-decide="hong"]');
  check(`${tag} 判定紅方勝`, /紅方勝（判定）/.test(await text('#taekwondo-round-over') || ''));
  await page.click('#btn-home');
  // 累計制：黃金回合
  await newMatch({ title: '累計', format: 'cumulative' });
  await page.click('#taekwondo-round-start'); await q('chung', 'trunk'); await page.click('#taekwondo-round-end'); await page.click('#taekwondo-round-next');
  await page.click('#taekwondo-round-start'); await q('hong', 'trunk'); await page.click('#taekwondo-round-end'); await page.click('#taekwondo-round-next');
  await page.click('#taekwondo-round-start'); await page.click('#taekwondo-round-end');
  check(`${tag} 累計制 2-2 平分 → 進黃金回合`, /黃金回合/.test(await text('#taekwondo-round-next') || ''));
  await page.click('#taekwondo-round-next');
  await page.click('#taekwondo-round-start'); await q('hong', 'trunk');
  check(`${tag} 黃金回合先得 2 分 → 紅方勝（黃金得分）`, /比賽結束：紅方勝（黃金得分）/.test(await text('#taekwondo-result') || ''));
  await page.click('#btn-home');
  // ---------- 影片：事件時間、點事件跳過去、暫停與繼續後回合時鐘正確 ----------
  if (process.env.VIDEO && fs.existsSync(process.env.VIDEO)) {
    await page.setInputFiles('#file-input', process.env.VIDEO);
    await page.waitForSelector('#taekwondo-setup-form');
    await page.click('#taekwondo-btn-start');
    await page.waitForSelector('#taekwondo-video-el');
    await page.waitForFunction(() => document.querySelector('#taekwondo-video-el').readyState >= 1);
    const at = async (t) => { await R((x) => { document.querySelector('#taekwondo-video-el').currentTime = x; }, t); await page.waitForTimeout(250); };
    await at(2); await page.click('#taekwondo-round-start');
    await at(3); await q('chung', 'trunk');
    await at(3.5); await page.click('#taekwondo-round-pause');
    await at(4.5); await page.click('#taekwondo-round-resume');
    await at(5); await q('hong', 'head');
    const m = (await S()).match;
    const clk = await R(async () => { const r = await import('./js/sports/taekwondo/rules.js'); const m = window.__motionlab.state.taekwondo.match; return r.scoreTimeline(m).entries.map(e => e.clock); });
    check(`${tag} 影片：事件時間有記到（3、5 秒）`, Math.abs(m.events[0].t - 3) < 0.1 && Math.abs(m.events[1].t - 5) < 0.1, JSON.stringify(m.events.map(e => e.t)));
    check(`${tag} 影片：暫停 1 秒後回合時鐘正確（1.0、2.0 秒）`, Math.abs(clk[0] - 1) < 0.15 && Math.abs(clk[1] - 2) < 0.15, JSON.stringify(clk));
    await at(7);
    await page.click(`[data-ev="${m.events[0].id}"] .taekwondo-ev-main`);
    await page.waitForTimeout(300);
    check(`${tag} 影片：點事件跳到那個時間`, Math.abs((await R(() => document.querySelector('#taekwondo-video-el').currentTime)) - 3) < 0.1);
    await page.click('#btn-home');
  }
  await page.setInputFiles('#file-input', { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await page.waitForTimeout(150);
  check(`${tag} 不是影片的檔案：留在首頁並說明`, /不是影片/.test(await text('#home-error') || ''));
  await R(() => window.__motionlab.setSport('badminton'));
  await page.waitForTimeout(400);
  await R(() => window.__motionlab.setSport('taekwondo'));
  await page.waitForSelector('#taekwondo-btn-novideo');
  check(`${tag} 切到羽球再切回來正常`, (await R(() => window.__motionlab.state.sport)) === 'taekwondo');
  check(`${tag} 沒有主控台錯誤`, !errors.length, errors.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  for (const [w, h] of VIEWPORTS) await run(w, h);
  console.log(`\n${pass} 通過，${fail} 失敗（截圖：${OUT}）`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
