// 端對端回歸：桌球第 1 輪審查找到的標記畫面問題（docs/table-tennis/NOTES.md「第 3 輪」）。每一項在修正前都會失敗。
//   1. 比賽結束後按 H（或「擊球」）不可以把擊球加到已經記完的最後一回合
//   2. 焦點在按鈕上時，Enter／空白鍵要觸發那個按鈕，不能被快捷鍵搶走
//   3. 「改設定」把雙打改成單打、把局數改少：存檔與匯出的 JSON 仍然通過 validateMatch，重新整理後是新的設定
// 用法：URL=http://localhost:<port>/index.html node tools/e2e_table-tennis-regress.cjs [輸出資料夾]
const { chromium } = require('playwright');
const URL0 = (process.env.URL || 'http://localhost:8821/index.html').replace(/[?#].*$/, '');
const VIEWPORTS = (process.env.VIEWPORTS || '1280x900').split(',').map(s => s.split('x').map(Number));
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };

async function run(W, H) {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: W, height: H } })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  const R = (fn, arg) => page.evaluate(fn, arg);
  const tag = `${W}×${H}`;
  await page.goto(URL0 + '?sport=table-tennis');
  await R(() => localStorage.clear());
  await page.goto(URL0 + '?sport=table-tennis');
  await page.waitForSelector('#table-tennis-tag-novideo');
  const newMatch = async (o) => {
    if (await R(() => !document.querySelector('#btn-home').hidden)) await page.click('#btn-home');
    await page.click('#table-tennis-tag-novideo');
    await page.waitForSelector('#table-tennis-setup-form');
    if (o.discipline) await page.selectOption('#table-tennis-discipline', o.discipline);
    await page.selectOption('#table-tennis-setup-form select[name=mode]', o.mode);
    await page.selectOption('#table-tennis-setup-form select[name=bestOf]', String(o.bestOf));
    await page.click('#table-tennis-setup-ok');
    await page.waitForSelector('#view-table-tennis-tag:not([hidden])');
  };
  const M = () => R(() => window.__motionlab.state.tableTennis.match);

  // ---------- 1. 比賽結束後按 H ----------
  await newMatch({ mode: 'shot', bestOf: 1 });
  for (let i = 0; i < 11; i++) {
    await page.click('#table-tennis-start');
    await page.click('#table-tennis-hit');
    await page.click('#view-table-tennis-tag [data-zone="5"]');
    await page.click('#table-tennis-end');
    await page.click('#view-table-tennis-tag [data-winner=Us]');
    await page.click('#table-tennis-confirm');
  }
  const before = await M();
  await R(() => document.activeElement?.blur());
  for (let k = 0; k < 3; k++) await page.keyboard.press('h');
  const after = await M();
  const last = (m) => m.rallies[m.rallies.length - 1];
  check(`${tag} 1. 比賽結束後按 H：最後一回合的拍數不變（${last(before).shots.length} → ${last(after).shots.length}）、回合數不變`, last(after).shots.length === last(before).shots.length && after.rallies.length === before.rallies.length);

  // ---------- 2. 焦點在按鈕上：Enter／空白鍵觸發按鈕 ----------
  await newMatch({ mode: 'rally', bestOf: 5 });
  await page.focus('#table-tennis-start');
  await page.keyboard.press(' ');
  const n1 = (await M()).rallies.length;
  check(`${tag} 2a. 只記回合、沒有影片：焦點在「開始」按空白鍵 → 開始一個回合`, n1 === 1, String(n1));
  await newMatch({ mode: 'shot', bestOf: 5 });
  await page.click('#table-tennis-start');
  await page.click('#table-tennis-hit');
  await page.click('#view-table-tennis-tag [data-zone="5"]');
  await page.focus('#table-tennis-end');
  await page.keyboard.press('Enter');
  const shots = (await M()).rallies[0].shots.length;
  const endOpen = await R(() => !!document.querySelector('#table-tennis-confirm'));
  check(`${tag} 2b. 焦點在「結束回合」按 Enter → 開啟結束面板、沒有多加一拍`, shots === 1 && endOpen, JSON.stringify({ shots, endOpen }));
  // 焦點不在按鈕上時，快捷鍵照常
  if (!endOpen) { await page.click('#view-table-tennis-tag [data-zone="5"]'); await page.click('#table-tennis-end'); }
  await page.click('#view-table-tennis-tag [data-winner=Us]');
  await R(() => document.activeElement?.blur());
  await page.keyboard.press('Enter');
  check(`${tag} 2c. 焦點不在按鈕上：Enter 仍然是「確認存檔」`, (await M()).rallies[0].winner === 'Us');

  // ---------- 3. 改設定：雙打 → 單打、七戰四勝 → 三戰兩勝 ----------
  await newMatch({ discipline: 'MD', mode: 'rally', bestOf: 7 });
  for (let i = 0; i < 11; i++) { await page.click('#table-tennis-start'); await page.click('#table-tennis-end'); await page.click('#view-table-tennis-tag [data-winner=Us]'); await page.click('#table-tennis-confirm'); }
  await page.selectOption('#table-tennis-game-first', 'Opp_2');
  await page.click('#table-tennis-start'); await page.click('#table-tennis-end'); await page.click('#view-table-tennis-tag [data-winner=Opp]'); await page.click('#table-tennis-confirm');
  await page.click('#view-table-tennis-tag .table-tennis-headacts .btn:nth-child(2)');   // 改設定
  await page.waitForSelector('#table-tennis-setup-form');
  await page.selectOption('#table-tennis-discipline', 'MS');
  await page.selectOption('#table-tennis-setup-form select[name=bestOf]', '3');
  await page.click('#table-tennis-setup-ok');
  await page.waitForSelector('#view-table-tennis-tag:not([hidden])');
  await page.waitForTimeout(500);
  const v = await R(async () => {
    const { validateMatch } = await import('./js/sports/table-tennis/model.js');
    const m = window.__motionlab.state.tableTennis.match;
    return { ok: validateMatch(JSON.parse(JSON.stringify(m))).ok, errors: validateMatch(JSON.parse(JSON.stringify(m))).errors, disc: m.meta.discipline, saveMsg: window.__motionlab.state.tableTennis.saveMsg };
  });
  check(`${tag} 3a. 改設定後的紀錄通過 validateMatch、自動存檔成功`, v.ok && v.disc === 'MS' && !v.saveMsg, JSON.stringify(v));
  await page.goto(URL0 + '?sport=table-tennis');
  await page.waitForSelector('#table-tennis-saved li');
  const saved = await R(() => [...document.querySelectorAll('#table-tennis-saved li')].map(li => li.textContent));
  check(`${tag} 3b. 重新整理後存的是新的設定（男子單打）`, saved.some(t => t.includes('男子單打') && t.includes('12 回合')), saved.join(' | '));
  check(`${tag} 沒有頁面錯誤`, errors.length === 0, errors.join(' | '));
  await browser.close();
}
(async () => {
  for (const [W, H] of VIEWPORTS) await run(W, H);
  console.log(`\n${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
