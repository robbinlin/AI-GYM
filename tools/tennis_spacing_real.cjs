// 揮拍空間的實拍影片檢查（規格 11.3）。只在本機跑；影片、畫面、截圖都不可以放進版本庫。
//
// 兩個步驟：
//   1. 在瀏覽器裡完整分析影片，存下逐格資料（以及每一拍擊球格的裁切畫面，給人眼對照用）：
//      URL=http://localhost:8765/index.html?sport=tennis node tools/tennis_spacing_real.cjs dump <輸出資料夾> <名稱> <影片路徑> [次數]
//   2. 在 node 裡用存下來的逐格資料重算，列出每一拍的揮拍空間、信心、原因：
//      node tools/tennis_spacing_real.cjs report <輸出資料夾>
//
// 輸出資料夾如果在版本庫底下就拒絕執行。逐格資料含關節點座標（不是影像），但仍然只放在暫存資料夾。
const path = require('path');
const fs = require('fs');

const REPO = path.resolve(__dirname, '..');
function checkOut(dir) {
  const abs = path.resolve(dir);
  const rel = path.relative(REPO, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) { console.error(`輸出資料夾 ${abs} 在版本庫底下，拒絕執行。請指定暫存資料夾。`); process.exit(2); }
  fs.mkdirSync(abs, { recursive: true });
  return abs;
}

async function dump(outDir, name, video, runs) {
  const { chromium } = require('playwright');
  const url = process.env.URL || 'http://localhost:8765/index.html?sport=tennis';
  for (let r = 1; r <= runs; r++) {
    const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    const errs = [];
    page.on('pageerror', e => errs.push('pageerror: ' + e.message));
    await page.goto(url);
    { const b = page.locator('[data-sport-btn="tennis"]'); if (!(await b.isVisible())) await page.click('#sport-picker-toggle'); await b.click(); }   // 選擇器收合時先按「更換運動」
    const t0 = Date.now();
    await page.setInputFiles('#file-input', video);
    await page.waitForSelector('#tn-confirm:not([hidden])', { timeout: 180000 });
    await page.click('#tn-btn-start');
    const done = await Promise.race([
      page.waitForSelector('#view-tennis:not([hidden])', { timeout: 1500000 }).then(() => 'ok'),
      page.waitForSelector('#home-error:not([hidden])', { timeout: 1500000 }).then(() => 'err'),
    ]).catch(() => 'timeout');
    if (done !== 'ok') { console.log(name, r, 'NO RESULT', done, await page.textContent('#home-error').catch(() => ''), errs); await browser.close(); continue; }
    const raw = await page.evaluate(() => {
      const r0 = window.__motionlab.state.tennis.raw;
      const rd = (a, n) => a && a.map(p => p.map(v => +v.toFixed(n)));
      return { ...r0, frames: r0.frames.map(f => ({ t: f.t, tv: f.tv, lm: f.lm && f.lm.map(p => [+p[0].toFixed(2), +p[1].toFixed(2), +p[2].toFixed(4), +p[3].toFixed(3)]), world: rd(f.world, 4) })) };
    });
    const file = path.join(outDir, `${name}.r${r}.raw.json`);
    fs.writeFileSync(file, JSON.stringify(raw));
    // 每一拍擊球格的裁切畫面（給 R8 的人眼對照；只在暫存資料夾）
    if (r === 1 && !process.env.NO_SHOTS) {
      const n = await page.evaluate(() => window.__motionlab.state.tennis.res.strokes.length);
      for (let k = 0; k < n; k++) {
        await page.evaluate((k) => { document.querySelectorAll('#tn-strokes .chip')[k].click(); const t = window.__motionlab.state.tennis; if (t.playing) document.querySelector('#tn-play').click(); const e = document.querySelector('#tn-seek'); e.value = t.res.strokes[k].c; e.dispatchEvent(new Event('input')); }, k);
        await page.waitForTimeout(900);
        await page.locator('#tn-video-canvas').screenshot({ path: path.join(outDir, `${name}_stroke${k + 1}.png`) });
      }
    }
    console.log(name, 'run', r, 'frames', raw.frames.length, ((Date.now() - t0) / 1000).toFixed(0) + 's', errs.length ? errs : '');
    await browser.close();
  }
}

const med = (a) => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? (b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2) : NaN; };
const f2 = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(2));

async function report(outDir) {
  const { analyzeTennis } = await import(path.join(REPO, 'js/sports/tennis/session.js'));
  const files = fs.readdirSync(outDir).filter(f => f.endsWith('.raw.json')).sort();
  const byName = {};
  for (const f of files) {
    const m = /^(.+)\.r(\d+)\.raw\.json$/.exec(f); if (!m) continue;
    const raw = JSON.parse(fs.readFileSync(path.join(outDir, f), 'utf8'));
    const res = analyzeTennis(raw, {});
    // R6 的空揮：忽略 fps 否決，另外算一次原始值
    const resNoFps = analyzeTennis({ ...raw, fps: Math.max(30, raw.fps) }, {});
    const rows = (res.strokes || []).map((s, i) => ({ k: i + 1, t: +s.time.toFixed(2), type: s.type, ...s.sp, rawSide: resNoFps.strokes?.[i]?.sp?.side ?? null }));
    (byName[m[1]] ??= []).push({ run: +m[2], hand: res.hand, view: res.view, fps: raw.fps, rows });
  }
  console.log(JSON.stringify(byName));
}

(async () => {
  const [cmd, out, ...rest] = process.argv.slice(2);
  if (!cmd || !out) { console.log('用法：dump <輸出資料夾> <名稱> <影片> [次數]｜report <輸出資料夾>'); process.exit(1); }
  const dir = checkOut(out);
  if (cmd === 'dump') await dump(dir, rest[0], path.resolve(rest[1]), +(rest[2] || 1));
  else if (cmd === 'report') await report(dir);
})();
