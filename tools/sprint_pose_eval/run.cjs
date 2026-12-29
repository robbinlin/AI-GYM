// Research only. Usage: node run.cjs <workdir> <outdir> <port> <jobs.json>
// workdir holds fr/<clip>/NNNN.png and models/*.onnx; nothing from it is copied into the repository.
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const rss = (p) => { try { return +(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8'))[1]) / 1024; } catch { return 0; } };
const ppid = (p) => { try { return +/PPid:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8'))[1]; } catch { return 0; } };
const mine = (p) => { for (let q = +p, k = 0; q > 1 && k < 12; k++, q = ppid(q)) if (q === process.pid) return true; return false; };
const renderers = () => fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((p) => { try { return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('--type=renderer') && mine(p); } catch { return false; } });
(async () => {
  const [work, out, port, jobsF] = process.argv.slice(2); fs.mkdirSync(out, { recursive: true });
  const root = path.join(__dirname, '..', '..'), srv = spawn('node', [path.join(root, 'tools/serve.mjs'), port, root, `${work}=/w`], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 700));
  for (const j of JSON.parse(fs.readFileSync(jobsF))) {
    // a fresh browser per job, so memory and warm-up are not shared
    const br = await chromium.launch({ args: j.args || [] });
    const pg = await br.newPage(); pg.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 300)));
    await pg.goto(`http://localhost:${port}/tools/sprint_pose_eval/run.html`); await pg.waitForFunction('window.ready===true');
    const idle = Math.max(0, ...renderers().map(rss)); let peak = 0; const tm = setInterval(() => { peak = Math.max(peak, ...renderers().map(rss)); }, 100);
    try {
      if (j.gpuInfo) console.log('webgpu:', await pg.evaluate(() => window.gpuInfo()));
      else {
        const r = await pg.evaluate((o) => window.runEval(o), j); r.rssMB = { idle: Math.round(idle), peak: Math.round(peak) }; r.userAgent = await pg.evaluate(() => navigator.userAgent);
        fs.writeFileSync(path.join(out, j.name + '.json'), JSON.stringify(r)); const m = r.ms.slice(3).sort((a, b) => a - b);
        console.log(j.name, 'frames', r.frames.length, 'found', r.frames.filter(Boolean).length, 'ms median', m[m.length >> 1]?.toFixed(1), 'p90', m[Math.floor(m.length * .9)]?.toFixed(1), 'load', Math.round(r.loadMs), 'rss', JSON.stringify(r.rssMB), JSON.stringify(r.seeds || ''));
      }
    } catch (e) { console.log(j.name, 'FAILED', String(e).slice(0, 400)); }
    clearInterval(tm); await br.close();
  }
  srv.kill();
})();
