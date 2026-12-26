// 端對端：桌球（docs/table-tennis/SPEC.md 10.5）。無頭 Chromium，400×860 與 1280×900。
//   A：示範與分析頁（篩選、點數字看回合）；不用影片記：單打一局（含 10 平後 4 球）、雙打第 1 局前 10 球與第 2 局前 4 球、
//      五戰三勝打到決勝局 5 分換邊後 4 球——每一球畫面上的比分、發球者、「第幾球」、接發者和手算相同；
//      雙打 6 拍四人循環、鍵盤完成一拍；let 與判罰；改一拍、刪一拍、刪回合、插入、復原與重做；重新整理後還在；
//      JSON 匯出再匯入相同；兩份 CSV 表頭；名稱帶標籤不會被當成 HTML。
//   B：當場產生的合成影片（色塊畫面＋合成的拍桌聲，放在輸出資料夾、不進版本庫）走完 選片 → 分析 → 檢查 → 快速記分 5 個回合 → 接受；
//      沒有聲軌的影片得到拒絕訊息；鄰桌混音得到拒絕或降級；合併、切開、刪除、復原。
//   C：注入模擬的姿勢序列走到結果頁；移除一拍、補一拍、改拍型、匯出 CSV；幀率 < 30 被拒絕。
//   沒有主控台錯誤、沒有橫向溢出；切到別的運動再切回來正常。
// 用法：node tools/e2e_table-tennis.cjs <輸出資料夾>   URL=http://localhost:<port>/index.html   需要 ffmpeg。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const OUT = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-table-tennis-'));
const URL0 = (process.env.URL || 'http://localhost:8821/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '400x860,1280x900').split(',').map(s => s.split('x').map(Number));
const ROOT = path.resolve(__dirname, '..');
fs.mkdirSync(OUT, { recursive: true });
let pass = 0, fail = 0;
const log = (s) => console.log(s);
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); return ok; };

// ---------- 合成影片（B） ----------
async function makeVideos() {
  const sim = await import(path.join(ROOT, 'js/sports/table-tennis/auto/sim.js'));
  const wav = (file, samples, rate) => {
    const n = samples.length, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * 32767 * 0.9))), 44 + i * 2);
    fs.writeFileSync(file, b);
  };
  const mk = (name, o) => {
    const w = sim.synthWave(o.seed, { rallies: 10, ...o.sim });
    const dur = Math.min(w.duration, 140);
    const a = path.join(OUT, `${name}.wav`), v = path.join(OUT, `${name}.webm`);
    wav(a, w.samples.subarray(0, Math.round(dur * w.sampleRate)), w.sampleRate);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x1b3a5a:s=320x180:r=15:d=${dur.toFixed(2)}`, ...(o.noAudio ? [] : ['-i', a]),
      '-c:v', 'libvpx', '-b:v', '200k', ...(o.noAudio ? [] : ['-c:a', 'libopus', '-b:a', '96k']), '-shortest', v]);
    return { file: v, truth: w.truth.filter(t => t.tEnd < dur), duration: dur };
  };
  return { clean: mk('tt_clean', { seed: 5 }), silent: mk('tt_silent', { seed: 6, noAudio: true }), neighbor: mk('tt_neighbor', { seed: 7, sim: { neighbor: { db: -6 } } }) };
}

async function run(W, H, vids) {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, hasTouch: W < 1000, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking|favicon/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  const R = (fn, arg) => page.evaluate(fn, arg);
  const tag = `${W}×${H}`;
  log(`\n== ${tag} ==`);
  const overflow = () => R(() => document.documentElement.scrollWidth - innerWidth);
  const shot = (n) => page.screenshot({ path: path.join(OUT, `tt_${n}_${W}.png`), fullPage: false });
  const S = () => R(() => window.__motionlab.state.tableTennis);
  const view = () => R(() => window.__motionlab.state.tableTennis.view);
  const visible = async (sel) => (await page.$(sel)) && R((s) => { const e = document.querySelector(s); return !!e && !!e.offsetParent; }, sel);

  await page.goto(URL0 + '?sport=table-tennis');
  await R(() => localStorage.clear());
  await page.goto(URL0 + '?sport=table-tennis');
  check(`${tag} 自動找回合與揮拍分析沒有通過上線門檻：首頁不出現`, !(await page.$('#table-tennis-auto-entry')) && !(await page.$('#table-tennis-stroke-entry')) && !(await R(() => document.body.textContent.includes('盲測'))));
  await page.goto(URL0 + '?sport=table-tennis&tt-auto=1&tt-stroke=1');
  await page.waitForSelector('#table-tennis-tag-novideo', { timeout: 15000 });
  check(`${tag} 首頁：四個入口都在、沒有溢出`, await visible('#table-tennis-tag-video') && await visible('#table-tennis-load-json') && await visible('#table-tennis-stroke-btn') && (await overflow()) <= 0);
  await shot('home');

  // ---------- 示範與分析 ----------
  await page.click('#btn-demo');
  await page.waitForSelector('#view-table-tennis-analysis:not([hidden])');
  const secs = await R(() => [...document.querySelectorAll('#view-table-tennis-analysis .table-tennis-sec')].map(s => ({ h: s.querySelector('h3').textContent, n: s.textContent.length })));
  check(`${tag} 示範：分析頁每一區塊都有內容`, secs.length >= 9 && secs.every(s => s.n > 20), secs.map(s => s.h).join('、'));
  const n0 = Number(await page.textContent('#table-tennis-overview [data-k=rallies]'));
  await page.selectOption('#table-tennis-f-game', '2');
  const n1 = Number(await page.textContent('#table-tennis-overview [data-k=rallies]'));
  await page.selectOption('#table-tennis-f-serve', 'Us');
  const n2 = Number(await page.textContent('#table-tennis-overview [data-k=rallies]'));
  check(`${tag} 篩選有作用（全部 ${n0} → 第 2 局 ${n1} → 第 2 局我方發球 ${n2}）`, n0 > n1 && n1 > n2 && n2 > 0);
  // 點一個分子不是 0 的百分比：列出的回合數要等於分子（第 1 輪審查第 15 項）
  const want = await R(() => { const b = [...document.querySelectorAll('#table-tennis-phases .table-tennis-num')].find(x => x.dataset.ids); b.click(); return b.dataset.ids.split(',').length; });
  const pk = await R(() => { const p = document.querySelector('#table-tennis-picked'); return { shown: !p.hidden, n: p.querySelectorAll('li').length }; });
  check(`${tag} 點數字看到回合清單（${pk.n} 個＝分子 ${want}）`, pk.shown && pk.n > 0 && pk.n === want, JSON.stringify(pk));
  check(`${tag} 分析頁沒有溢出`, (await overflow()) <= 0, String(await overflow()));
  await shot('analysis');

  // ---------- 不用影片：單打一局（含 10 平後 4 球） ----------
  const goHome = async () => { if (await R(() => !document.querySelector('#btn-home').hidden)) await page.click('#btn-home'); await page.waitForSelector('#table-tennis-tag-novideo'); };
  const newMatch = async (o = {}) => {
    await goHome();
    await page.click('#table-tennis-tag-novideo');
    await page.waitForSelector('#table-tennis-setup-form');
    if (o.discipline) await page.selectOption('#table-tennis-discipline', o.discipline);
    await page.selectOption('#table-tennis-setup-form select[name=mode]', o.mode || 'rally');
    if (o.bestOf) await page.selectOption('#table-tennis-setup-form select[name=bestOf]', String(o.bestOf));
    if (o.title) await page.fill('#table-tennis-setup-form input[name=title]', o.title);
    if (o.usName) await page.fill('#table-tennis-setup-form input[name=UsName]', o.usName);
    if (o.firstServer) await page.selectOption('#table-tennis-setup-form select[name=firstServer]', o.firstServer);
    if (o.firstReceiver) await page.selectOption('#table-tennis-setup-form select[name=firstReceiver]', o.firstReceiver);
    if (o.startScore) {
      await R(() => { document.querySelector('.table-tennis-more').open = true; });
      for (const [k, v] of Object.entries(o.startScore)) await page.fill(`#table-tennis-setup-form input[name=${k}]`, String(v));
    }
    await page.click('#table-tennis-setup-ok');
    await page.waitForSelector('#view-table-tennis-tag:not([hidden])');
  };
  const board = () => R(() => ({
    pts: document.querySelector('#table-tennis-pts')?.textContent, server: document.querySelector('#table-tennis-server')?.dataset.code,
    serveNo: document.querySelector('#table-tennis-serveno')?.dataset.n, receiver: document.querySelector('#table-tennis-receiver')?.dataset.code ?? null,
    flags: document.querySelector('#table-tennis-flags')?.textContent ?? '',
  }));
  const rally = async (w) => {
    await page.click('#table-tennis-start');
    await page.click('#table-tennis-end');
    await page.click(`#view-table-tennis-tag [data-winner=${w === 'U' ? 'Us' : 'Opp'}]`);
    await page.click('#table-tennis-confirm');
  };
  /** 依序記回合，每一球之前核對畫面（expect：[比分, 發球者, 第幾球, 接發者]）。回傳不一致的清單。 */
  const playSeq = async (winners, expect) => {
    const bad = [];
    for (let i = 0; i < winners.length; i++) {
      const b = await board();
      const e = expect[i];
      if (e && (b.pts !== e[0] || b.server !== e[1] || b.serveNo !== String(e[2]) || (e[3] !== undefined && b.receiver !== e[3]))) bad.push(`第 ${i + 1} 球：畫面 ${b.pts} ${b.server} 第${b.serveNo}球 接${b.receiver}，手算 ${e.join(' ')}`);
      await rally(winners[i]);
    }
    return bad;
  };
  await newMatch({ title: '<b>單打</b>測試', usName: '<img src=x onerror=window.__xss=1>', mode: 'rally' });
  // 手算：我方 A 先發；交替得分到 10 平（每 2 球換發），之後每球換發
  const W1 = 'UOUOUOUOUOUOUOUOUOUO' + 'UOUU';
  const E1 = [];
  { let us = 0, opp = 0; for (let i = 0; i < W1.length; i++) { const n = us + opp; const k = n < 20 ? Math.floor(n / 2) : 10 + (n - 20); E1.push([`${us}–${opp}`, k % 2 === 0 ? 'Us_A' : 'Opp_1', n < 20 ? (n % 2) + 1 : 1]); if (W1[i] === 'U') us++; else opp++; } }
  let bad = await playSeq(W1, E1);
  check(`${tag} 單打一局（含 10 平後 4 球）：每一球的比分、發球者、第幾球和手算相同`, bad.length === 0, bad.slice(0, 3).join('；'));
  const b1 = await board();
  check(`${tag} 單打第 2 局：對方先發、0–0`, b1.pts === '0–0' && b1.server === 'Opp_1' && b1.serveNo === '1', JSON.stringify(b1));
  check(`${tag} 名稱帶標籤只當文字`, await R(() => !window.__xss && !document.querySelector('#view-table-tennis-tag img[src=x]') && document.querySelector('.table-tennis-team-us').textContent.includes('<img')));
  await shot('tag_singles');

  // ---------- 雙打第 1 局前 10 球與第 2 局前 4 球 ----------
  await newMatch({ discipline: 'MD', mode: 'rally', firstServer: 'Us_A', firstReceiver: 'Opp_1' });
  const ring = [['Us_A', 'Opp_1'], ['Opp_1', 'Us_B'], ['Us_B', 'Opp_2'], ['Opp_2', 'Us_A']];
  const E2 = [];
  for (let i = 0; i < 10; i++) { const k = Math.floor(i / 2) % 4; E2.push([`${i}–0`, ring[k][0], (i % 2) + 1, ring[k][1]]); }
  bad = await playSeq('UUUUUUUUUU', E2);
  await rally('U');   // 11-0 結束第 1 局（第 11 球 A→1）
  // 第 2 局：對方先發；選 Opp_2 先發 → 接發者是上一局發球給 Opp_2 的人＝Us_B
  const hasSel = await visible('#table-tennis-game-first');
  if (hasSel) await page.selectOption('#table-tennis-game-first', 'Opp_2');
  const E3 = [['0–0', 'Opp_2', 1, 'Us_B'], ['0–1', 'Opp_2', 2, 'Us_B'], ['0–2', 'Us_B', 1, 'Opp_1'], ['0–3', 'Us_B', 2, 'Opp_1']];
  bad = bad.concat(await playSeq('OOOO', E3));
  check(`${tag} 雙打第 1 局前 10 球與第 2 局前 4 球（2 號先發）：發球者、接發者、第幾球和手算相同`, hasSel && bad.length === 0, bad.slice(0, 3).join('；'));

  // ---------- 決勝局 5 分換邊後 4 球（雙打） ----------
  await newMatch({ discipline: 'XD', mode: 'rally', firstServer: 'Us_A', firstReceiver: 'Opp_1', startScore: { ssGame: 5, ssGamesUs: 2, ssGamesOpp: 2 } });
  // 手算（SPEC 5.3 第 3 點）：A→1 A→1 1→B 1→B B→2（5-0，一輪中間）→ 換接發：B→1；之後 1→A 1→A A→2 A→2
  const E4 = [['0–0', 'Us_A', 1, 'Opp_1'], ['1–0', 'Us_A', 2, 'Opp_1'], ['2–0', 'Opp_1', 1, 'Us_B'], ['3–0', 'Opp_1', 2, 'Us_B'], ['4–0', 'Us_B', 1, 'Opp_2'],
    ['5–0', 'Us_B', 2, 'Opp_1'], ['5–1', 'Opp_1', 1, 'Us_A'], ['5–2', 'Opp_1', 2, 'Us_A'], ['5–3', 'Us_A', 1, 'Opp_2']];
  bad = await playSeq('UUUUUOOOO', E4);
  check(`${tag} 決勝局 5 分換邊後 4 球：發球者不變、接發者換成搭檔，之後照新順序`, bad.length === 0, bad.slice(0, 3).join('；'));

  // ---------- 雙打逐拍 6 拍：四人循環、鍵盤完成一拍 ----------
  await newMatch({ discipline: 'WD', mode: 'shot', firstServer: 'Us_A', firstReceiver: 'Opp_1' });
  await page.click('#table-tennis-start');
  const hitters = [];
  for (let k = 0; k < 6; k++) {
    if (k === 0) await page.keyboard.press('h'); else await page.keyboard.press('Enter');
    await page.waitForFunction((n) => document.querySelectorAll('#table-tennis-shotchips .chip').length === n, k + 1);
    hitters.push(await R(() => document.querySelector('#table-tennis-hitter').dataset.code));
    await page.keyboard.press(k % 2 ? 'b' : 'f');
    await page.keyboard.press(String(k === 5 ? 5 : 1 + (k % 9)));
  }
  check(`${tag} 雙打 6 拍：擊球者依序 A→1→B→2→A→1`, hitters.join() === 'Us_A,Opp_1,Us_B,Opp_2,Us_A,Opp_1', hitters.join());
  const curShot = await R(() => { const st = window.__motionlab.state.tableTennis; const r = st.match.rallies[0]; return r.shots.map(s => `${s.hand}${s.endZone}`).join(' '); });
  check(`${tag} 鍵盤完成一拍（F／B、數字鍵落點）`, curShot === 'FH1 BH2 FH3 BH4 FH5 BH5', curShot);
  await page.click('#table-tennis-end');
  await page.waitForSelector('#table-tennis-confirm');
  const sug = await R(() => document.querySelector('#view-table-tennis-tag [data-winner].on')?.dataset.winner);
  await page.keyboard.press('Enter');
  check(`${tag} 結束回合：建議的得分方（最後一拍落在界內 → 對方得分）`, sug === 'Opp', String(sug));
  await shot('tag_doubles');
  // let 與判罰
  const before = await board();
  await page.click('#table-tennis-let');
  const afterLet = await board();
  await page.click('#table-tennis-pen-us');
  const afterPen = await board();
  check(`${tag} let 不改比分與發球；判罰給一分、照總分推發球`, afterLet.pts === before.pts && afterLet.server === before.server && afterLet.serveNo === before.serveNo && afterPen.pts === '1–1' && afterPen.serveNo === '1' && afterPen.server === 'Opp_1', JSON.stringify([before, afterLet, afterPen]));
  // 改一拍、刪一拍、刪回合、插入、復原、重做
  const rallyCount = () => R(() => window.__motionlab.state.tableTennis.match.rallies.length);
  const shotsOf = (i) => R((k) => window.__motionlab.state.tableTennis.match.rallies[k].shots.length, i);
  await page.click('#table-tennis-rallies li[data-rally=R001] [data-act=edit]');
  await page.selectOption('#table-tennis-rallies li[data-rally=R001] tr[data-shot="2"] select[data-f=endZone]', '9');
  const z = await R(() => window.__motionlab.state.tableTennis.match.rallies[0].shots[1].endZone);
  await page.click('#table-tennis-rallies li[data-rally=R001] tr[data-shot="6"] [data-act=delshot]');
  const s5 = await shotsOf(0);
  await page.click('#table-tennis-undo');
  const s6 = await shotsOf(0);
  await page.click('#table-tennis-redo');
  const s5b = await shotsOf(0);
  const nR = await rallyCount();
  await page.click('#table-tennis-rallies li[data-rally=R002] [data-act=insert]');
  const nIns = await rallyCount();
  await page.click('#table-tennis-rallies li[data-rally=R002] [data-act=delete]');
  const nDel = await rallyCount();
  await page.click('#table-tennis-undo');
  const nUndo = await rallyCount();
  check(`${tag} 改一拍、刪一拍、復原、重做、插入、刪回合、復原都一致`, z === 9 && s5 === 5 && s6 === 6 && s5b === 5 && nIns === nR + 1 && nDel === nR && nUndo === nR + 1, JSON.stringify({ z, s5, s6, s5b, nR, nIns, nDel, nUndo }));
  // 重新整理後還在；JSON 匯出再匯入相同；兩份 CSV 表頭
  const mBefore = await R(() => JSON.stringify(window.__motionlab.state.tableTennis.match));
  await page.waitForTimeout(500);
  await page.goto(URL0 + '?sport=table-tennis&tt-auto=1&tt-stroke=1');
  await page.waitForSelector('#table-tennis-saved li');
  const savedN = await R(() => document.querySelectorAll('#table-tennis-saved li').length);
  await page.click('#table-tennis-saved li [data-act=open]');
  await page.waitForSelector('#view-table-tennis-tag:not([hidden])');
  const mAfter = await R(() => JSON.stringify(window.__motionlab.state.tableTennis.match));
  check(`${tag} 重新整理後紀錄還在（${savedN} 場）`, savedN >= 4 && mAfter === mBefore);
  await page.click('#table-tennis-to-analysis');
  const dl = async (sel) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click(sel)]); const p = path.join(OUT, `${W}_${d.suggestedFilename()}`); await d.saveAs(p); return fs.readFileSync(p, 'utf8'); };
  const json = await dl('#table-tennis-export [data-x=json]');
  const rc = await dl('#table-tennis-export [data-x=rallies]');
  const sc = await dl('#table-tennis-export [data-x=shots]');
  check(`${tag} 回合總表 CSV 表頭`, rc.startsWith('\uFEFFSet_Score,Rally_ID,Serve_Team,Server,Receiver,Serve_No,Total_Shots,Duration_Sec,Winner,End_Type,Error_Reason,Phase_Us,Phase_Opp,Win_Shot_No,Game,Score_After,Kind,Key_Point,Game_Point,Shot_Bin,Start_Time,End_Time,Source,Note\r\n'));
  check(`${tag} 逐拍明細表 CSV 表頭`, sc.startsWith('\uFEFFRally_ID,Shot_No,Hitter,Hand,Shot_Type,End_Zone,Placement,Direction,Initiative,Phase,Distance,Time_Sec\r\n'));
  // 匯入：先刪掉這一場再載入檔案
  const jp = path.join(OUT, `${W}_import.json`); fs.writeFileSync(jp, json);
  await goHome();
  await page.setInputFiles('#table-tennis-file-json', jp);
  await page.waitForSelector('#view-table-tennis-tag:not([hidden])');
  const mImp = await R(() => JSON.stringify(window.__motionlab.state.tableTennis.match));
  check(`${tag} JSON 匯出再匯入完全相同`, mImp === mBefore);
  // 壞檔
  const badp = path.join(OUT, `${W}_bad.json`); fs.writeFileSync(badp, JSON.stringify({ sport: 'badminton', version: 1 }));
  await goHome();
  await page.setInputFiles('#table-tennis-file-json', badp);
  await page.waitForFunction(() => !document.querySelector('#home-error').hidden);
  check(`${tag} 錯的檔案被拒絕並有中文原因`, /不是桌球/.test(await page.textContent('#home-error')));

  // ---------- B：自動找回合 ----------
  const expBox = await page.$('#table-tennis-exp');
  if (expBox) await page.check('#table-tennis-exp');
  await page.waitForSelector('#table-tennis-auto-btn');
  const autoRun = async (file, { checkAll = true } = {}) => {
    await goHome();
    await page.setInputFiles('#table-tennis-file-auto', file);
    await page.waitForSelector('#view-table-tennis-auto:not([hidden])');
    if (checkAll) for (const c of await page.$$('#view-table-tennis-auto [data-check]')) await c.check();
    await page.click('#table-tennis-auto-next');
    await page.waitForSelector('#view-table-tennis-auto #table-tennis-setup-ok');
    await page.click('#view-table-tennis-auto #table-tennis-setup-ok');
    await page.waitForSelector('#view-table-tennis-review:not([hidden])', { timeout: 60000 });
  };
  await autoRun(vids.clean.file);
  const rv = await R(() => ({ n: window.__motionlab.state.tableTennis.auto.match.rallies.length, ok: window.__motionlab.state.tableTennis.auto.analysis.ok, q: window.__motionlab.state.tableTennis.auto.analysis.quality }));
  check(`${tag} B 合成影片：找到回合（真值 ${vids.clean.truth.length}、找到 ${rv.n}）`, rv.ok && Math.abs(rv.n - vids.clean.truth.length) <= 1, JSON.stringify(rv.q));
  await shot('review');
  check(`${tag} B 檢查畫面沒有溢出`, (await overflow()) <= 0, String(await overflow()));
  // 合併、切開、刪除、復原
  const an = () => R(() => window.__motionlab.state.tableTennis.auto.match.rallies.length);
  const a0 = await an();
  await page.click('#table-tennis-auto-list li:nth-child(1) [data-act=merge]'); const a1 = await an();
  await page.click('#table-tennis-auto-list li:nth-child(1) [data-act=split]'); const a2 = await an();
  await page.click('#table-tennis-auto-list li:nth-child(2) [data-act=delete]'); const a3 = await an();
  await page.click('#table-tennis-auto-undo'); await page.click('#table-tennis-auto-undo'); await page.click('#table-tennis-auto-undo'); const a4 = await an();
  check(`${tag} B 合併、切開、刪除、復原`, a1 === a0 - 1 && a2 === a0 && a3 === a0 - 1 && a4 === a0, [a0, a1, a2, a3, a4].join());
  // 快速記分 5 個回合
  await page.click('#table-tennis-quick-start');
  for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowRight']) { await page.waitForSelector('#table-tennis-quickbar'); await page.keyboard.press(k); }
  const qs = await R(() => window.__motionlab.state.tableTennis.auto.match.rallies.slice(0, 5).map(r => r.winner).join());
  const scoreTxt = await page.textContent('#table-tennis-review-score');
  check(`${tag} B 快速記分 5 個回合，比分列即時更新`, qs === 'Us,Opp,Us,Us,Opp' && /3–2/.test(scoreTxt), `${qs} ${scoreTxt}`);
  await page.click('#table-tennis-auto-accept');
  await page.waitForSelector('#view-table-tennis-tag:not([hidden])');
  const acc = await R(() => { const m = window.__motionlab.state.tableTennis.match; return { mode: m.meta.mode, n: m.rallies.length, auto: m.rallies.filter(r => r.auto).length, tag: document.querySelectorAll('#table-tennis-rallies .table-tennis-autotag').length }; });
  check(`${tag} B 接受 → 標記畫面（只記回合、自動欄位有標記）`, acc.mode === 'rally' && acc.n === a0 && acc.auto === a0 && acc.tag === a0, JSON.stringify(acc));
  // 運科規格 A.6：看影片時的標註與面板（有影片、有回合時間）
  await page.waitForFunction(() => document.querySelector('#table-tennis-video').readyState >= 1, null, { timeout: 20000 });
  const r0 = await R(() => window.__motionlab.state.tableTennis.match.rallies.find(r => Number.isFinite(r.tStart)));
  await R(async (t) => { const v = document.querySelector('#table-tennis-video'); v.pause(); await new Promise(res => { v.addEventListener('seeked', res, { once: true }); v.currentTime = t; }); }, r0.tStart + 0.2);
  await page.waitForTimeout(200);
  const ttov = await R(() => { const p = window.__motionlab.state.tableTennis.tag; const l = window.__motionlab.state.tableTennis.tagView?.playback?.last; return { canvas: !!document.querySelector('#view-table-tennis-tag .table-tennis-stage canvas.matchov-canvas'), toggle: !!document.querySelector('#table-tennis-ov'), live: document.querySelectorAll('#table-tennis-live-host tbody tr').length, drawn: l?.drawn, rally: l?.header?.left?.[0] || '', p: !!p }; });
  check(`${tag} A.6 看影片時：影片上有標註層、播到回合裡標頭寫第幾回合、下方有每位球員的面板`, ttov.canvas && ttov.toggle && ttov.drawn && /第 1 回合/.test(ttov.rally) && ttov.live >= 2, JSON.stringify(ttov));
  await page.click('#table-tennis-to-analysis');
  await page.waitForSelector('#view-table-tennis-analysis:not([hidden])');
  const ttl = await R(() => { const s = document.querySelector('#table-tennis-load'); return s ? { nodist: /沒有移動距離/.test(document.querySelector('#table-tennis-nodist')?.textContent || ''), tiles: s.querySelectorAll('.tile').length, est: s.querySelectorAll('.est-estimate .est-tag').length, nan: /NaN|Infinity|undefined/.test(s.textContent) } : null; });
  check(`${tag} B.6 分析頁：有時間結構（估計 ±）與「為什麼沒有移動距離」的說明、沒有 NaN`, ttl && ttl.nodist && ttl.tiles === 8 && ttl.est >= 4 && !ttl.nan, JSON.stringify(ttl));
  await page.click('#table-tennis-card-make');
  await page.waitForSelector('#table-tennis-card-img', { timeout: 20000 });
  const ttc = await R(() => window.__motionlab.state.tableTennis.analysis.card);
  check(`${tag} A.6 總結卡：1080×1350`, ttc && ttc.width === 1080 && ttc.height === 1350 && ttc.size > 20000, JSON.stringify(ttc));
  check(`${tag} 分析頁（時間結構、總結卡）沒有溢出`, (await overflow()) <= 0, String(await overflow()));
  const back = await R(() => { document.querySelector('#table-tennis-back-tag').click(); return { tag: !document.querySelector('#view-table-tennis-tag').hidden }; });
  check(`${tag} 分析頁按「回到標記」回到標記畫面`, back.tag, JSON.stringify(back));
  // 沒有聲軌、鄰桌
  await autoRun(vids.silent.file);
  check(`${tag} B 沒有聲軌：拒絕訊息`, /沒有可用的聲音/.test(await page.textContent('#table-tennis-auto-refuse')));
  await autoRun(vids.neighbor.file);
  const nbq = await R(() => window.__motionlab.state.tableTennis.auto.analysis.quality);
  const nbMsg = (await page.$('#table-tennis-auto-refuse')) ? await page.textContent('#table-tennis-auto-refuse') : (await page.$('#table-tennis-auto-degrade')) ? await page.textContent('#table-tennis-auto-degrade') : '';
  check(`${tag} B 鄰桌混音：拒絕或降級訊息`, nbq.level !== 'ok' && nbMsg.length > 5, `${nbq.level} ${nbMsg.slice(0, 40)}`);

  // ---------- C：揮拍（注入模擬的姿勢序列） ----------
  await goHome();
  await R(async () => {
    const { demoSession } = await import('./js/sports/table-tennis/stroke/demo.js');
    const { raw } = demoSession({ seed: 4, plan: [{ kind: 'FH', style: 'loop', n: 9 }, { kind: 'BH', style: 'drive', n: 9 }] });
    window.__motionlab.state.tableTennisInject(raw, { fpsSource: 120 });
  });
  await page.waitForSelector('#view-table-tennis-stroke:not([hidden])');
  const c0 = Number(await page.textContent('#table-tennis-stroke-count'));
  const stabTxt = await page.textContent('#table-tennis-stability');
  check(`${tag} C 注入模擬序列：找到 18 拍、穩定度不按自動猜分組`, c0 === 18 && stabTxt.includes('全部拍（不分正反手）（18 拍）') && stabTxt.includes('正手（你確認過的拍）：0 拍'), String(c0));
  const labels = await R(() => ({ stab: document.querySelector('#table-tennis-stability').textContent, sel: document.querySelector('#table-tennis-metric').textContent, tile: [...document.querySelectorAll('#view-table-tennis-stroke .tile .k')].map(e => e.textContent).join('|'), page: document.querySelector('#view-table-tennis-stroke').textContent }));
  check(`${tag} C 「不穩定」與「自動猜」的標示（穩定度表、指標選單、拍型方塊；沒有「盲測」）`, /揮拍軌跡仰角（不穩定）/.test(labels.stab) && /擊球時手肘角度（不穩定）/.test(labels.sel) && labels.tile.includes('正手／反手（自動猜）') && !labels.page.includes('盲測'), JSON.stringify(labels).slice(0, 200));
  await shot('stroke');
  check(`${tag} C 結果頁沒有溢出`, (await overflow()) <= 0, String(await overflow()));
  await page.click('#table-tennis-strokes tr[data-stroke="3"] [data-act=remove]');
  const c1 = Number(await page.textContent('#table-tennis-stroke-count'));
  const t3 = await R(() => window.__motionlab.state.tableTennis.stroke.res.strokes.find(s => s.removed).t);
  await R((t) => { const st = window.__motionlab.state.tableTennis.stroke; return t; }, t3);
  // 補一拍：在速度曲線上點那一拍的時間（用圖表的座標換算）
  const box = await R(() => { const s = document.querySelector('#table-tennis-speed svg'); s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const st0 = await R(() => { const st = window.__motionlab.state.tableTennis.stroke; return { t0: st.S.t0, n: st.S.n, fps: st.S.fps }; });
  const xt = (t) => box.x + 38 + (t - st0.t0) / ((st0.n - 1) / st0.fps) * (box.w - 48);
  await page.mouse.click(xt(t3), box.y + box.h / 2);
  const c2 = Number(await page.textContent('#table-tennis-stroke-count'));
  await page.selectOption('#table-tennis-strokes tr[data-stroke="1"] select[data-f=type]', 'BH');
  const ty = await R(() => window.__motionlab.state.tableTennis.stroke.res.strokes.find(s => s.no === 1).strokeHand);
  check(`${tag} C 移除一拍、補一拍、改拍型`, c1 === 17 && c2 === 18 && ty === 'BH', JSON.stringify({ c1, c2, ty }));
  const csv = await dl('#table-tennis-stroke-csv');
  check(`${tag} C 匯出 CSV（表頭與 18 拍）`, csv.split('\r\n')[1] === 'Stroke_No,Time_Sec,Hand,Stroke_Type,Type_Source,Wrist_Peak_mps,Swing_Angle_deg,Drop_Depth,Knee_deg,Lean_deg,Turn_deg,XFactor_deg,Elbow_deg,Finish_cm,Interval_s' && csv.trim().split('\r\n').length === 20);
  await goHome();
  await R(() => { const e = document.querySelector('#home-error'); e.hidden = true; e.textContent = ''; });
  await R(async () => {
    const { demoSession, decimate } = await import('./js/sports/table-tennis/stroke/demo.js');
    const { raw } = demoSession({ seed: 4 });
    window.__motionlab.state.tableTennisInject(decimate(raw, 5), { fpsSource: 24 });
  });
  await page.waitForFunction(() => !document.querySelector('#home-error').hidden);
  check(`${tag} C 幀率 < 30 被拒絕`, /每秒只有 24 格/.test(await page.textContent('#home-error')));

  // ---------- 切到別的運動再切回來 ----------
  await R(() => window.__motionlab.setSport('tennis'));
  await page.waitForTimeout(400);
  await R(() => window.__motionlab.setSport('table-tennis'));
  await page.waitForSelector('#table-tennis-tag-novideo');
  check(`${tag} 切到網球再切回來：首頁正常、存過的比賽還在`, (await R(() => document.querySelectorAll('#table-tennis-saved li').length)) >= 4 && (await overflow()) <= 0);
  check(`${tag} 沒有主控台錯誤`, errors.length === 0, errors.slice(0, 4).join(' | '));
  await browser.close();
}

(async () => {
  const vids = await makeVideos();
  for (const [W, H] of VIEWPORTS) await run(W, H, vids);
  log(`\n${pass} 通過，${fail} 失敗（輸出：${OUT}）`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
