// 排球 M1 驗收報告：每一列驗收門檻在多個種子 × 兩種機位上的實測數字（平均、最差），手動執行：
//   node tests/vb_report.mjs [--seeds 10] [--rallies 20] [--workers N]
// 只用 Node 內建模組（worker_threads、os），平行跑各個案例。數字全部來自模擬資料。
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { caseCalib, caseTracking, caseMatch, summarize } from './vb_eval.mjs';
import { scoreReal, REAL_DUMPS } from './vb_real.mjs';

const PASS_TYPES = ['set', 'reception', 'dig', 'receive'];
const FAST_TYPES = ['serve', 'attack'];

if (!isMainThread) {
  const { kind, seed, camera, rallies } = workerData;
  let out;
  if (kind === 'calib') out = caseCalib(seed, camera);
  else if (kind === 'track') { const r = caseTracking(seed, camera); out = pick(r); }
  else if (kind === 'trackOcc') { const r = caseTracking(seed, camera, { occlusion: true }); out = pick(r); }
  else if (kind === 'trackReal') { const r = caseTracking(seed, camera, { occlusion: true, det: { realistic: true, fps: 10 } }); out = pick(r); }
  else if (kind === 'real') { const { res, ...r } = scoreReal(workerData.name); out = r; }
  else {
    const r = caseMatch(seed, camera, { rallies });
    out = {
      ms: r.ms, ev: { n: r.ev.n, timeOk: r.ev.timeOk, playerOk: r.ev.playerOk, typeOk: r.ev.typeOk, endOk: r.ev.endOk, winnerOk: r.ev.winnerOk, nFalse: r.ev.falseEvents.length, nRallies: r.ev.nRallies },
      inlier: r.ball.inlier,
      segs: r.ball.segs.filter(s => s.type).map(({ flight, ...s }) => s),
    };
  }
  parentPort.postMessage(out);
} else {
  main();
}

function pick(r) { return { rmse: r.rmse, mota: r.mota, idsw: r.idsw, teamOk: r.teamOk, teamErrors: r.teamErrors, crossings: r.crossings, nTracks: r.nTracks, maxSide: r.maxSide, meanOff: r.meanOff, cover: r.cover }; }

async function main() {
  const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
  const nSeeds = arg('seeds', 10), rallies = arg('rallies', 20), nWorkers = arg('workers', Math.max(1, os.cpus().length));
  const cams = ['endline', 'side'];
  const jobs = [];
  for (const camera of cams) for (let seed = 1; seed <= nSeeds; seed++) {
    jobs.push({ kind: 'match', seed, camera, rallies });
    jobs.push({ kind: 'track', seed, camera });
    jobs.push({ kind: 'trackOcc', seed, camera });
    jobs.push({ kind: 'calib', seed, camera });
    jobs.push({ kind: 'trackReal', seed, camera });
  }
  for (const name of REAL_DUMPS) jobs.push({ kind: 'real', name, camera: 'real', seed: 0 });
  const t0 = Date.now();
  const results = new Array(jobs.length);
  let next = 0, doneN = 0;
  await new Promise((resolve, reject) => {
    const launch = () => {
      if (next >= jobs.length) return;
      const k = next++;
      const w = new Worker(new URL(import.meta.url), { workerData: jobs[k] });
      w.once('message', (m) => { results[k] = m; });
      w.once('error', reject);
      w.once('exit', () => {
        doneN++;
        process.stderr.write(`\r${doneN}/${jobs.length} 個案例完成`);
        if (doneN === jobs.length) resolve(); else launch();
      });
    };
    for (let i = 0; i < Math.min(nWorkers, jobs.length); i++) launch();
  });
  process.stderr.write('\n');
  const R = (kind, camera) => jobs.map((j, i) => (j.kind === kind && j.camera === camera ? { seed: j.seed, ...results[i] } : null)).filter(Boolean);

  const rows = [];
  const row = (item, camera, cond, thr, s, unit = '', pass = '') => rows.push({ item, camera, cond, thr, mean: s.mean, worst: s.worst, unit, pass });
  for (const camera of cams) {
    const cal = R('calib', camera);
    const st = (xs, worstIsMax = true) => { const z = summarize(xs); return { mean: z.mean, worst: worstIsMax ? z.max : z.min, n: z.n }; };
    const frac = (xs, ok) => `${xs.filter(ok).length}/${xs.length}`;
    let x = cal.map(c => c.full.groundRms);
    row('校正 8+2：地面誤差 RMS', camera, `σ=1.5px，${x.length} 組`, '< 0.08 m', st(x), 'm', frac(x, v => v < 0.08));
    x = cal.map(c => c.full.camPosRel);
    row('校正 8+2：相機位置誤差', camera, '', '< 5%', st(x), '', frac(x, v => v < 0.05));
    x = cal.map(c => c.full.focalRel);
    row('校正 8+2：焦距誤差', camera, '', '< 5%', st(x), '', frac(x, v => v < 0.05));
    x = cal.map(c => c.corners.groundRms);
    row('校正 4 角：地面誤差 RMS', camera, 'σ=1.5px', '< 0.20 m', st(x), 'm', frac(x, v => v < 0.20));

    const tr = R('track', camera);
    x = tr.map(t => t.rmse); row('追蹤：位置 RMSE', camera, `30 s，${tr.length} 段，交錯 ${summarize(tr.map(t => t.crossings)).min}–${summarize(tr.map(t => t.crossings)).max} 次`, '< 0.30 m', st(x), 'm', frac(x, v => v < 0.30));
    x = tr.map(t => t.idsw); row('追蹤：ID 交換', camera, '', '≤ 2', st(x), '次', frac(x, v => v <= 2));
    x = tr.map(t => t.mota); row('追蹤：MOTA', camera, '', '≥ 0.90', st(x, false), '', frac(x, v => v >= 0.90));
    x = tr.map(t => t.teamErrors); row('追蹤：分隊錯誤數', camera, '', '= 0', st(x), '條', frac(x, v => v === 0));
    const to = R('trackOcc', camera);
    x = to.map(t => t.mota); row('（額外）追蹤＋遮擋：MOTA', camera, '前面的人擋住時 50% 漏檢', '（規格未要求）', st(x, false), '', frac(x, v => v >= 0.90));
    x = to.map(t => t.idsw); row('（額外）追蹤＋遮擋：ID 交換', camera, '', '（規格未要求）', st(x), '次', frac(x, v => v <= 2));
    const tq = R('trackReal', camera);
    x = tq.map(t => t.nTracks); row('（審查 S2）擬真偵測器：可見追蹤數', camera, '閃爍、10 fps、切框／併框、腳點誤差∝框高', '≤ 16', st(x), '條', frac(x, v => v <= 16));
    x = tq.map(t => t.maxSide); row('（審查 S2）擬真偵測器：每隊同時可見最多', camera, '', '≤ 6', st(x), '條', frac(x, v => v <= 6));
    x = tq.map(t => t.meanOff); row('（審查 S2）擬真偵測器：平均位置在場外的可見追蹤', camera, '', '= 0', st(x), '條', frac(x, v => v === 0));
    x = tq.map(t => t.mota); row('（參考）擬真偵測器：MOTA（1 m 門檻）', camera, '腳點偏差在遠處是數公尺', '—', st(x, false), '', '');

    const m = R('match', camera);
    const segs = m.flatMap(r => r.segs);
    const pass = segs.filter(s => PASS_TYPES.includes(s.type) && s.nObs >= 15 && s.trueFrac >= 0.8);
    const fast = segs.filter(s => FAST_TYPES.includes(s.type) && s.nObs >= 8 && s.nObs <= 14 && s.trueFrac >= 0.8);
    const seg = (xs) => { const z = summarize(xs); return { mean: z.mean, worst: z.max, p90: z.p90, median: z.median, n: z.n }; };
    let z = seg(pass.map(s => s.rmse3d)); row('球 傳／舉：3D RMSE', camera, `≥15 觀測，${z.n} 段（中位數 ${f3(z.median)}、p90 ${f3(z.p90)}）`, '< 0.35 m', z, 'm', frac(pass, s => s.rmse3d < 0.35));
    z = seg(pass.map(s => s.apexErr)); row('球 傳／舉：最高點高度誤差', camera, `${z.n} 段（p90 ${f3(z.p90)}）`, '< 0.25 m', z, 'm', frac(pass.filter(s => s.apexErr != null), s => s.apexErr < 0.25));
    z = seg(pass.map(s => s.apexErr3d)); row('（參考）傳／舉：最高點 3D 誤差', camera, `p90 ${f3(z.p90)}`, '—', z, 'm', frac(pass.filter(s => s.apexErr3d != null), s => s.apexErr3d < 0.25));
    z = seg(pass.map(s => s.v0Err)); row('球 傳／舉：初速誤差', camera, `p90 ${f3(z.p90)}`, '< 10%', z, '', frac(pass, s => s.v0Err < 0.10));
    z = seg(fast.map(s => s.v0Err)); row('球 發／扣：初速誤差', camera, `8–14 觀測，${z.n} 段，有先驗 ${fast.filter(s => s.prior).length}（中位數 ${f3(z.median)}、p90 ${f3(z.p90)}）`, '< 20%', z, '', frac(fast, s => s.v0Err < 0.20));
    const hiFast = fast.filter(s => s.conf === 'high');
    rows.push({ item: '球 發／扣：high 但誤差 ≥ 20%', camera, cond: `high ${hiFast.length} 段／信心分布 ${countBy(fast, 'conf')}`, thr: '= 0', mean: NaN, worst: hiFast.filter(s => s.v0Err >= 0.20).length, unit: '段', pass: hiFast.filter(s => s.v0Err >= 0.20).length === 0 ? '是' : '否' });
    const hiAll = segs.filter(s => s.conf === 'high' && s.trueFrac >= 0.8);
    const hiBad = hiAll.filter(s => s.v0Err >= 0.10 || s.rmse3d >= 0.35);
    rows.push({ item: '（額外）所有 high 段：初速 ≥10% 或 RMSE ≥0.35 m', camera, cond: `high ${hiAll.length} 段`, thr: '= 0', mean: NaN, worst: hiBad.length, unit: '段', pass: hiBad.length === 0 ? '是' : '否' });
    x = m.map(r => r.inlier.precision); row('球 選點：內點正確率', camera, `5 假點／格，漏 15%，${m.length} 段比賽`, '≥ 90%', st(x, false), '', frac(x, v => v >= 0.90));
    x = m.map(r => r.ev.timeOk); row('觸球：時間 ≤0.07 s 比例', camera, `${rallies} 回合／種子`, '≥ 90%', st(x, false), '', frac(x, v => v >= 0.90));
    x = m.map(r => r.ev.playerOk); row('觸球：觸球者正確', camera, '', '≥ 85%', st(x, false), '', frac(x, v => v >= 0.85));
    x = m.map(r => r.ev.typeOk); row('事件：類型正確', camera, '', '≥ 90%', st(x, false), '', frac(x, v => v >= 0.90));
    x = m.map(r => r.ev.endOk); row('事件：回合結束偵測', camera, '', '≥ 90%', st(x, false), '', frac(x, v => v >= 0.90));
    x = m.map(r => r.ev.nFalse); row('（參考）多出來的事件數', camera, '', '—', st(x), '個', '');
    const all = segs.filter(s => s.nObs >= 8 && s.trueFrac >= 0.8 && s.v0ErrNoDrag != null && s.v0ErrDragRefit != null);
    const zd = seg(all.map(s => s.v0ErrDragRefit)), zn = seg(all.map(s => s.v0ErrNoDrag));
    rows.push({ item: '阻力：含阻力重擬合 初速誤差', camera, cond: `${zd.n} 段，同一組觀測`, thr: '明顯小於不含', mean: zd.mean, worst: zd.worst, unit: '', pass: `中位數 ${f3(zd.median)}、p90 ${f3(zd.p90)}` });
    rows.push({ item: '阻力：不含阻力重擬合 初速誤差', camera, cond: '', thr: '', mean: zn.mean, worst: zn.worst, unit: '', pass: `中位數 ${f3(zn.median)}、p90 ${f3(zn.p90)}` });
    const fastAll = all.filter(s => FAST_TYPES.includes(s.type));
    rows.push({ item: '阻力：發／扣 含 vs 不含（中位數）', camera, cond: `${fastAll.length} 段`, thr: '', mean: summarize(fastAll.map(s => s.v0ErrDragRefit)).median, worst: summarize(fastAll.map(s => s.v0ErrNoDrag)).median, unit: '', pass: '（平均欄＝含阻力、最差欄＝不含阻力）' });
    x = m.map(r => r.ms / 1000); row('（參考）分析耗時', camera, `${rallies} 回合`, '—', st(x), 's', '');
  }
  printTable(rows);
  // 實拍（tekma，CC BY 3.0；目視標註第 2 版）：開頭 B 隊發球、之後同一個回合到影片結束；23 個觸球（high+med 21 個），19.9–24.6 s 看不清楚、不計分
  const realRows = [];
  for (const name of REAL_DUMPS) {
    const r = jobs.map((j, i) => (j.kind === 'real' && j.name === name ? results[i] : null)).find(Boolean);
    const add = (item, thr, v, ok) => realRows.push({ item, camera: name, cond: '', thr, mean: NaN, worst: v, unit: 'raw', pass: ok ? '是' : '否' });
    add('回合數', '= 1', r.rallies, r.rallies === 1);
    add('發球數（1.5 s，B 隊）', '= 1 且隊伍正確', r.serves, r.serves === 1 && r.serveOk);
    add('觸球召回（high+med）', '≥ 17/21', `${r.recallHM}/${r.nHM}`, r.recallHM >= 17);
    add('觸球召回（全部）', '—', `${r.recall}/${r.nTruth}`, true);
    add('多出的事件', '≤ 4', r.extra, r.extra <= 4);
    add('隊伍正確', '≥ 80%', `${r.sideOk}/${r.sideN}`, r.sideOk >= 0.8 * r.sideN);
    add('事件類型正確', '—', `${r.typeOk}/${r.typeN}`, true);
    add('位置不合理的事件', '= 0', r.implausible, r.implausible === 0);
    add('可見追蹤', '≤ 16', r.visibleTracks, r.visibleTracks <= 16);
    add('平均位置在場外的可見追蹤', '= 0', r.offCourtTracks, r.offCourtTracks === 0);
    add('追蹤覆蓋（12 人）', '≥ 0.85', +r.coverage.toFixed(3), r.coverage >= 0.85);
    add('球段數', '—', r.segments, true);
  }
  console.log('\n實拍片段（tests/fixtures/volleyball，目視標註；數值欄＝實測值）');
  printTable(realRows);
  console.log(`\n種子 1–${nSeeds}，每個種子 ${rallies} 回合；總耗時 ${((Date.now() - t0) / 1000).toFixed(0)} s（${nWorkers} 個 worker）。`);
  console.log('「最差」：門檻是上限的取最大值，是下限的取最小值。「達標」：達到門檻的種子（或飛行段）數／總數。');
}

function f3(v) { return Number.isFinite(v) ? v.toFixed(3) : '—'; }
function countBy(xs, key) { const m = {}; for (const x of xs) m[x[key]] = (m[x[key]] || 0) + 1; return Object.entries(m).map(([k, v]) => `${k} ${v}`).join('、'); }
function printTable(rows) {
  const head = ['項目', '機位', '條件', '門檻', '平均', '最差', '達標'];
  const body = rows.map(r => [r.item, r.camera, r.cond, r.thr, fmtV(r.mean, r.unit), fmtV(r.worst, r.unit), r.pass]);
  const w = head.map((h, i) => Math.max(dispW(h), ...body.map(b => dispW(String(b[i])))));
  const line = (cells) => '| ' + cells.map((c, i) => String(c) + ' '.repeat(w[i] - dispW(String(c)))).join(' | ') + ' |';
  console.log(line(head));
  console.log('|' + w.map(x => '-'.repeat(x + 2)).join('|') + '|');
  for (const b of body) console.log(line(b));
}
function fmtV(v, unit) {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isNaN(v)) return '—';
  if (unit === 'raw') return String(v);
  if (!Number.isFinite(v)) return '—';
  if (unit === '') return `${(v * 100).toFixed(1)}%`;
  if (unit === '次' || unit === '條' || unit === '段' || unit === '個') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  return `${v.toFixed(3)} ${unit}`;
}
// 全形字算兩格寬
function dispW(s) { let n = 0; for (const ch of s) n += /[ᄀ-￿]/.test(ch) && !/[‐-‧]/.test(ch) ? 2 : 1; return n; }
