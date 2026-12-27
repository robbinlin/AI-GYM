// Research-only: drive bench.html in headless Chromium and sample the renderer's memory.
// Usage: node bench_browser.cjs <baseUrl> <model> <threads> <video> <fps> [parityDir]
const { chromium } = require('playwright');
const fs = require('fs');
const [base, model, threads, video, fps, parity] = process.argv.slice(2);
const rssOf = (pid) => { try { return +(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024; } catch { return 0; } };
const kids = (pid) => { try { return fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number); } catch { return []; } };
const tree = (pid) => { const all = [pid]; for (let i = 0; i < all.length; i++) all.push(...kids(all[i])); return all; };
const isRenderer = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--type=renderer'); } catch { return false; } };
(async () => {
  const marker = '--shuttle-bench-' + process.pid;
  const browser = await chromium.launch({ args: [marker] });
  const bpid = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number)
    .find((p) => { try { return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes(marker); } catch { return false; } });
  const page = await browser.newPage();
  await page.goto(`${base}/tools/badminton_shuttle_eval/bench.html?about=blank`);
  await page.waitForTimeout(500);
  const sample = () => { const ps = tree(bpid); let r = 0, tot = 0; for (const p of ps) { const m = rssOf(p); tot += m; if (isRenderer(p)) r = Math.max(r, m); } return { r, tot }; };
  const base0 = sample();
  let peakR = 0, peakT = 0;
  const timer = setInterval(() => { const s = sample(); peakR = Math.max(peakR, s.r); peakT = Math.max(peakT, s.tot); }, 50);
  const url = `${base}/tools/badminton_shuttle_eval/bench.html?model=${model}&threads=${threads}&video=${video}&fps=${fps}&windows=${process.env.WINDOWS || 4}` + (parity ? `&parity=${parity}` : '');
  await page.goto(url);
  await page.waitForFunction(() => window.__result, null, { timeout: 900000 });
  clearInterval(timer);
  const res = await page.evaluate(() => window.__result);
  res.rendererRssMB = { idle: Math.round(base0.r), peak: Math.round(peakR) };
  res.allChromeRssMB = { idle: Math.round(base0.tot), peak: Math.round(peakT) };
  res.model = model; res.modelMB = +(fs.statSync(process.env.MODEL_FILE || '/dev/null').size / 1e6).toFixed(2);
  console.log(JSON.stringify(res));
  await browser.close();
})();
