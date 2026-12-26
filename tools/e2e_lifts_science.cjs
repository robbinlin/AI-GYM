// 力量與體能的運科數據（docs/SPORTS_SCIENCE_SPEC.md A.1、A.5、B.1、B.2、B.7、D.1）的端對端檢查。
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_lifts_science.cjs <輸出前綴> [寬] [高]
//   深蹲示範：計數環（評語＋累計分數）、速度流失條、運科數據卡（沒填重量／體重時顯示「填…後顯示」，填了出現 ± 與「估計」）、CSV 的運科欄位與體重欄、
//            舊的負荷–速度紀錄照樣讀得進來、存一組之後出現在時間線、兩次對照（同一重量）。
//   硬舉示範：環上沒有評語與分數。垂直跳示範：運科數據卡、Sayers 的 2.7 % 說明、左右不對稱的說明、填體重後出現功率。
//   伏地挺身示範：計數環沒有有效／無效、節奏條、節奏與時間的數據。每一頁都檢查沒有橫向溢出、沒有 console 錯誤。
const { chromium } = require('playwright');
(async () => {
  const [out = '/tmp/lifts_sci', w = '400', hgt = '860'] = process.argv.slice(2);
  const base = (process.env.URL || 'http://localhost:8921/index.html').split('?')[0];
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking/.test(m.text())) errs.push('console: ' + m.text()); });
  let pass = 0, fail = 0;
  const tag = `${w}x${hgt}`;
  const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log((ok ? 'PASS ' : 'FAIL ') + `${tag} ${name}` + (extra ? '  ' + extra : '')); };
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const txt = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent || '', sel);

  // ---------- 舊的負荷–速度紀錄 ----------
  await page.goto(`${base}?sport=lift`);
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('motionlab.settings.v1', JSON.stringify({ exercise: 'squat', plateCm: '45', heightCm: '175', slow: '1', model: 'full' }));
    localStorage.setItem('motionlab.history.v1', JSON.stringify([
      { id: 'oldsq1', ts: 1700000000000, exercise: 'squat', loadKg: 60, bestMv: 1.02, reps: 5, lossPct: 10 },
      { id: 'oldsq2', ts: 1700000100000, exercise: 'squat', loadKg: 90, bestMv: 0.74, reps: 5, lossPct: 12 },
    ]));
  });
  await page.goto(`${base}?sport=lift`);
  await page.waitForTimeout(400);
  check('首頁：體重、目標下數、速度流失門檻三個欄位；體重是選填', await page.evaluate(() => ['bodyMassKg', 'targetReps', 'vlThresholdPct'].every(n => document.querySelector(`#settings [name="${n}"]`)) && document.querySelector('#settings [name="bodyMassKg"]').value === '' && document.querySelector('#settings [name="vlThresholdPct"]').value === '20'));
  check('首頁不橫向溢出', (await overflow()) <= 0);

  // ---------- 深蹲示範（沒填體重、沒填目標） ----------
  await page.click('#btn-demo');
  await page.waitForSelector('#view-result:not([hidden])', { timeout: 30000 });
  await page.waitForTimeout(1200);
  const sq = await page.evaluate(() => {
    const ring = document.querySelector('#lift-ring .ring');
    const s = window.__motionlab.state;
    return {
      ring: !!ring, ringText: ring?.textContent || '', ex: s.res.exercise,
      sci: document.querySelector('#card-science')?.textContent || '', sciHidden: document.querySelector('#card-science')?.hidden,
      bars: document.querySelector('#reps-note')?.textContent || '',
      csvHead: document.querySelector('#csv-text').value.split('\n').find(l => l.startsWith('rep,')),
      lvp: document.querySelector('#lvp-body')?.textContent || '',
    };
  });
  check('深蹲示範：回放下方有計數環', sq.ring && sq.ex === 'squat');
  check('深蹲示範：速度流失條的說明只說「達到設定的門檻」，不說該停', /設定的流失門檻/.test(sq.bars) && !/停組|該停/.test(sq.bars), sq.bars);
  check('深蹲示範：運科數據卡出現；示範的重量是 100 kg → 有平均功率與「估計」', !sq.sciHidden && /平均功率/.test(sq.sci) && /估計/.test(sq.sci), sq.sci.slice(0, 80));
  check('深蹲示範：沒填體重 → 系統功率寫「填體重後顯示」（不是 0 或 NaN）', /填體重後顯示/.test(sq.sci) && !/NaN/.test(sq.sci), '');
  check('深蹲示範：系統功率的標題含「係數暫定」', /系統平均功率（含體重，係數暫定）/.test(sq.sci));
  check('深蹲示範：保留次數的標題固定、沒有訓練建議', (!/保留次數/.test(sq.sci) || /保留次數（估計，個人差異大）/.test(sq.sci)) && !/應該|建議你|該停/.test(sq.sci));
  check('深蹲示範：示範（30 fps）沒有峰值功率', !/峰值功率（槓鈴）/.test(sq.sci) && !/peak_power_w/.test(sq.csvHead), '');
  check('深蹲示範：CSV 多了平均功率與獨立的體重欄', /mean_power_w,mean_power_err_w/.test(sq.csvHead) && sq.csvHead.endsWith('body_mass_kg'), sq.csvHead);
  check('深蹲示範：負荷–速度卡有信心帶或兩點推估的說明、直線品質的文字', /信心帶/.test(sq.lvp) && /直線的品質/.test(sq.lvp), sq.lvp.slice(0, 120));
  // 播到最後：環顯示 5 下、評語與累計分數
  await page.evaluate(() => { const s = window.__motionlab.state; s.player.seek(s.res.reps[s.res.reps.length - 1].tEnd + 0.05); });
  await page.waitForTimeout(200);
  const ringEnd = await txt('#lift-ring .ring');
  check('深蹲示範：播完最後一下，環上是 5、有評語與累計分數', /^5/.test(ringEnd.trim()) && /累計 \d+ 分/.test(ringEnd) && /(做得好|差一點|再調整)/.test(ringEnd), ringEnd);
  // 在結果頁填體重：系統功率出現 ±
  await page.fill('#lift-bm-inline', '80');
  await page.dispatchEvent('#lift-bm-inline', 'change');
  await page.waitForTimeout(200);
  const sq2 = await page.evaluate(() => ({ sci: document.querySelector('#card-science').textContent, bm: document.querySelector('#settings [name="bodyMassKg"]').value, csv: document.querySelector('#csv-text').value, stored: JSON.parse(localStorage.getItem('motionlab.settings.v1') || '{}').bodyMassKg }));
  check('填體重之後：系統功率有數字與 ±、首頁的體重欄跟著更新、只存在這台裝置的設定裡', !/填體重後顯示/.test(sq2.sci) && /±/.test(sq2.sci) && sq2.bm === '80' && sq2.stored === '80');
  check('填體重之後：CSV 的體重欄是 80', sq2.csv.split('\n').filter(l => /^\d+,/.test(l)).every(l => l.endsWith(',80')));
  check('深蹲示範（模擬資料）：沒有兩次對照的卡', await page.evaluate(() => document.querySelector('#card-lift-compare')?.hidden !== false));
  check('深蹲示範：不橫向溢出', (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: `${out}_squat_${tag}.png`, fullPage: true });

  // ---------- 即時深蹲：計數環（不開相機，只看畫面） ----------
  await page.goto(`${base}?sport=lift`);
  await page.fill('#settings [name="targetReps"]', '6');
  await page.dispatchEvent('#settings [name="targetReps"]', 'change');
  await page.click('#btn-live');
  await page.waitForSelector('#view-live:not([hidden])', { timeout: 20000 });
  const lr = await page.evaluate(() => document.querySelector('#view-live [data-live-ring] .ring')?.textContent || '');
  check('即時深蹲：畫面上有計數環，顯示「0／6」（目標下數是首頁填的）', /^0／6/.test(lr.trim()), lr);
  check('即時深蹲：不橫向溢出', (await overflow()) <= 0);

  // ---------- 硬舉示範：環上沒有評語與分數 ----------
  await page.goto(`${base}?sport=lift`);
  await page.selectOption('#settings [name="exercise"]', 'deadlift');
  await page.dispatchEvent('#settings [name="exercise"]', 'change');
  await page.click('#btn-demo');
  await page.waitForSelector('#view-result:not([hidden])', { timeout: 30000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => { const s = window.__motionlab.state; s.player.seek(s.res.reps[s.res.reps.length - 1].tEnd + 0.05); });
  await page.waitForTimeout(200);
  const dl = await page.evaluate(() => ({ csvHead: document.querySelector('#csv-text').value.split('\n').find(l => l.startsWith('rep,')), bmSet: document.querySelector('#settings [name="bodyMassKg"]').value, ring: document.querySelector('#lift-ring .ring')?.textContent || '', label: document.querySelector('#lift-ring .ring-label')?.hidden, pts: document.querySelector('#lift-ring .ring-points')?.hidden, sci: document.querySelector('#card-science')?.textContent || '', ex: window.__motionlab.state.res.exercise }));
  check('硬舉示範：環上只有計數與平均速度，沒有評語、沒有分數', dl.ex === 'deadlift' && dl.label === true && dl.pts === true && /m\/s/.test(dl.ring) && !/(做得好|差一點|再調整|分)/.test(dl.ring.replace(/m\/s/g, '')), dl.ring);
  check('硬舉示範：沒有系統功率、說明只給數字', !/系統平均功率/.test(dl.sci) && /只給數字/.test(dl.sci));
  check('硬舉示範：首頁填了體重（80），但硬舉沒有用到體重 → CSV 沒有體重欄', dl.bmSet === '80' && !/body_mass_kg/.test(dl.csvHead), dl.csvHead);
  check('峰值功率這一版不顯示（說明原因）', !/峰值功率（槓鈴）/.test(dl.sci) && /峰值功率這一版不顯示/.test(dl.sci));
  check('硬舉示範：不橫向溢出', (await overflow()) <= 0);

  // ---------- 存一組（真的影片才會存；這裡用分析好的示範資料改成「不是示範」來測存檔與時間線） ----------
  await page.goto(`${base}?sport=lift`);
  await page.selectOption('#settings [name="exercise"]', 'squat');
  await page.dispatchEvent('#settings [name="exercise"]', 'change');
  await page.click('#btn-demo');
  await page.waitForSelector('#view-result:not([hidden])', { timeout: 30000 });
  await page.waitForTimeout(800);
  // 假裝不是示範（測試用）：重新畫負荷–速度卡、時間線與對照
  await page.evaluate(() => { const s = window.__motionlab.state; s.demo = false; });
  await page.evaluate(() => { const st = window.__motionlab.state; st.charts.redrawLvp(); st.charts.redrawTimeline(); });
  await page.waitForTimeout(200);
  const tl0 = await txt('#card-lift-history');
  check('時間線：舊的負荷–速度紀錄（60、90 kg）照樣出現', /60/.test(tl0) && /90/.test(tl0) && /1\.02/.test(tl0), tl0.slice(0, 120));
  await page.fill('#lvp-body input[placeholder="kg"]', '100');
  await page.dispatchEvent('#lvp-body input[placeholder="kg"]', 'change');
  await page.waitForTimeout(200);
  await page.click('#lvp-body button:has-text("存下這一組")');
  await page.waitForTimeout(300);
  const saved = await page.evaluate(() => ({ legacy: JSON.parse(localStorage.getItem('motionlab.history.v1') || '[]'), idx: JSON.parse(localStorage.getItem('motionlab.lift.sets.index') || 'null'), tl: document.querySelector('#card-lift-history').textContent }));
  const last = saved.legacy[saved.legacy.length - 1];
  check('存一組：舊格式照寫（曲線用），完整摘要用同一個 id 另存', saved.legacy.length === 3 && last.loadKg === 100 && saved.idx?.records?.some(r => r.id === last.id && r.hasClip));
  check('存一組：時間線多一列（100 kg）', /100/.test(saved.tl));
  const rec = await page.evaluate((id) => JSON.parse(localStorage.getItem(`motionlab.lift.sets.r.${id}`)), last.id);
  check('完整摘要：只有數字與骨架座標，沒有影片、沒有體重', rec && Array.isArray(rec.repVals) && rec.clip && !JSON.stringify(rec).includes('blob:') && !('bodyMassKg' in rec) && !JSON.stringify(rec).includes('"bm"'));
  // 兩次對照：同一個重量
  await page.evaluate(() => { window.__motionlab.state.redrawCompare(100); });
  await page.waitForTimeout(300);
  const cmp = await page.evaluate(() => ({ text: document.querySelector('#card-lift-compare').textContent, panes: document.querySelectorAll('#card-lift-compare .cmpv-pane').length, anchors: [...document.querySelectorAll('#card-lift-compare [data-anchor]')].map(b => b.dataset.anchor) }));
  check('兩次對照：兩格骨架、停在最低點／鎖定、數字表有結論', cmp.panes === 2 && cmp.anchors.includes('bottom') && cmp.anchors.includes('lock') && /(差不多|數字變大|數字變小|無法判定|進步|退步|都達標)/.test(cmp.text), JSON.stringify(cmp.anchors));
  await page.click('#card-lift-compare [data-anchor="lock"]');
  await page.click('#card-lift-compare [data-cmpv="next"]');
  check('兩次對照：切到鎖定、往後一格不會出錯', errs.length === 0);
  check('存檔與對照之後不橫向溢出', (await overflow()) <= 0);
  await page.screenshot({ path: `${out}_history_${tag}.png`, fullPage: true });

  // ---------- 垂直跳示範 ----------
  await page.goto(`${base}?sport=lift`);
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('motionlab.settings.v1') || '{}'); delete s.bodyMassKg; localStorage.setItem('motionlab.settings.v1', JSON.stringify(s)); });
  await page.goto(`${base}?sport=lift`);
  await page.selectOption('#settings [name="exercise"]', 'cmj');
  await page.dispatchEvent('#settings [name="exercise"]', 'change');
  check('垂直跳：體重欄照樣出現（目標下數與流失門檻收起）', await page.evaluate(() => { const v = (n) => !document.querySelector(`#settings [name="${n}"]`).closest('label').hidden; return v('bodyMassKg') && !v('targetReps') && !v('vlThresholdPct'); }));
  await page.click('#btn-demo');
  await page.waitForSelector('#view-jump:not([hidden])', { timeout: 30000 });
  await page.waitForTimeout(600);
  const jp = await txt('#jp-card-science');
  check('垂直跳示範：運科數據卡出現，沒填體重時寫「填體重後顯示」', /運科數據/.test(jp) && /填體重後顯示/.test(jp) && !/NaN/.test(jp), jp.slice(0, 80));
  check('垂直跳示範：說明 Sayers 公式是蹲跳資料、反向跳約高估 2.7 %、原公式用摸高法', /蹲跳/.test(jp) && /2\.7 %/.test(jp) && /摸高/.test(jp));
  check('垂直跳示範：左右不對稱寫「單一鏡頭量不到兩腳各自的力；需要雙測力板」', /單一鏡頭量不到兩腳各自的力；需要雙測力板/.test(jp));
  await page.fill('#jp-bm-inline', '72');
  await page.dispatchEvent('#jp-bm-inline', 'change');
  await page.waitForTimeout(300);
  const jp2 = await page.evaluate(() => ({ t: document.querySelector('#jp-card-science').textContent, csv: document.querySelector('#jp-csv-text').value }));
  check('垂直跳：填了體重之後出現峰值功率的數字與「估計」', /估計/.test(jp2.t) && /±/.test(jp2.t) && !/填體重後顯示/.test(jp2.t));
  check('垂直跳：CSV 有功率與體重欄', /peak_power_sayers_w/.test(jp2.csv) && jp2.csv.split('\n').filter(l => /^\d+,/.test(l)).every(l => l.endsWith(',72')));
  check('垂直跳：不橫向溢出', (await overflow()) <= 0);
  await page.screenshot({ path: `${out}_jump_${tag}.png`, fullPage: true });

  // ---------- 伏地挺身示範 ----------
  await page.goto(`${base}?sport=fitness`);
  await page.waitForTimeout(500);
  await page.click('[data-fitness-test="pushup"]');
  await page.click('#fitness-demo');
  await page.waitForSelector('#view-fitness-result:not([hidden])', { timeout: 30000 });
  await page.waitForTimeout(600);
  const pu = await page.evaluate(() => ({
    ring: document.querySelector('#fitness-ring .ring')?.textContent || '', label: document.querySelector('#fitness-ring .ring-label')?.hidden,
    cells: document.querySelectorAll('#fitness-rhythm [data-cell]').length, sci: document.querySelector('#fitness-science')?.textContent || '',
  }));
  check('伏地挺身示範：計數環出現，中央沒有有效／無效', pu.ring && pu.label === true && !/有效|無效/.test(pu.ring), pu.ring);
  check('伏地挺身示範：節奏條每一下一格', pu.cells >= 3, String(pu.cells));
  check('伏地挺身示範：節奏與時間的數據（節奏、最長停頓）、沒有有效／無效', /節奏/.test(pu.sci) && /最長停頓/.test(pu.sci) && !/有效|無效/.test(pu.sci.replace('不判定每一下有沒有做到位', '')));
  await page.click('#fitness-rhythm [data-cell="2"]');
  await page.waitForTimeout(200);
  check('伏地挺身：點節奏條的一格會跳到那一下', await page.evaluate(() => { const p = window.__motionlab.fitness?.result?.player; return !p || Math.abs(p.time - Number(document.querySelector('#fitness-rhythm [data-cell="2"]').dataset.t0)) < 0.05; }));
  check('伏地挺身：不橫向溢出', (await overflow()) <= 0, String(await overflow()));
  await page.screenshot({ path: `${out}_pushup_${tag}.png`, fullPage: true });

  check('沒有 console 錯誤', errs.length === 0, errs.slice(0, 3).join(' | '));
  console.log(`${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
