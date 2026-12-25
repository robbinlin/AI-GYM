// 可行性研究：公開片段上的關節點統計（docs/feasibility/PLAN.md F1 A1/A3、F3 W2/W5、F4 G1/G2）。
// 用法：node tests/feas_seg.mjs <segpose 資料夾> [答案檔.json ...]
//   每支片段：偵測到人的格數比例、手腕可見度 ≥ 0.5 的比例、軀幹方向（髖中點→肩中點）相鄰兩格跳動 > 90° 的次數。
//   給了翻騰答案檔（{ clip, flips: [{ id, t0, t1, rot }] }）時：每個翻騰區段前後各加 0.2 秒，軀幹方向解開 360° 後累加，換成圈數。
// 輸出只有數字；資料不進版本庫。
import fs from 'node:fs';
import path from 'node:path';
import { J, fmt } from './feas_lib.mjs';

const [dir, ...gtFiles] = process.argv.slice(2);
if (!dir) { console.error('用法：node tests/feas_seg.mjs <segpose 資料夾> [答案檔 ...]'); process.exit(2); }
const files = fs.readdirSync(dir).filter(f => f.endsWith('.pose.json')).sort();

export function torsoAngle(lm) {
  const sx = (lm[J.lsho][0] + lm[J.rsho][0]) / 2, sy = (lm[J.lsho][1] + lm[J.rsho][1]) / 2;
  const hx = (lm[J.lhip][0] + lm[J.rhip][0]) / 2, hy = (lm[J.lhip][1] + lm[J.rhip][1]) / 2;
  return Math.atan2(sx - hx, -(sy - hy)) * 180 / Math.PI; // 0＝直立，順時針為正
}
const wrap = (d) => ((d + 540) % 360) - 180;

const rows = [];
const byClip = {};
for (const f of files) {
  const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const n = p.frames.length, det = p.frames.filter(x => x.lm);
  const wv = det.filter(x => Math.max(x.lm[J.lwri][3], x.lm[J.rwri][3]) >= 0.5).length;
  let jumps = 0, prev = null;
  for (const fr of p.frames) {
    if (!fr.lm) { prev = null; continue; }
    const a = torsoAngle(fr.lm);
    if (prev != null && Math.abs(wrap(a - prev)) > 90) jumps++;
    prev = a;
  }
  const clip = f.replace(/\.(full|lite|heavy)\.pose\.json$/, '');
  byClip[clip] = p;
  rows.push(`| ${clip} | ${p.videoWidth}×${p.videoHeight} | ${fmt(p.fpsNative ?? p.fps, 2)} | ${n} | ${fmt(100 * det.length / n, 0)}% | ${fmt(det.length ? 100 * wv / det.length : NaN, 0)}% | ${jumps} | ${fmt(p.msPerFrame, 0)} |`);
}
console.log('| 片段 | 解析度 | fps | 格數 | 偵測到人 | 手腕可見度≥0.5（偵測到的格） | 軀幹方向跳 >90° 次數 | ms／格 |');
console.log('|---|---|---|---|---|---|---|---|');
console.log(rows.join('\n'));

for (const g of gtFiles) {
  const gt = JSON.parse(fs.readFileSync(g, 'utf8'));
  const p = byClip[gt.clip];
  if (!p) { console.log(`\n（沒有 ${gt.clip} 的關節點）`); continue; }
  console.log(`\n### 翻騰圈數：${gt.clip}（答案：${gt.labeller}）\n`);
  console.log('| 翻騰 | 答案（圈） | 區段內偵測到人 | 軀幹方向累加（圈） | 差 ≤ 半圈 |');
  console.log('|---|---|---|---|---|');
  let ok = 0, tot = 0;
  for (const fl of gt.flips) {
    const fr = p.frames.filter(x => x.t >= fl.t0 - 0.2 && x.t <= fl.t1 + 0.2);
    const angs = fr.map(x => (x.lm ? torsoAngle(x.lm) : null));
    let sum = 0, last = null;
    for (const a of angs) { if (a == null) continue; if (last != null) sum += wrap(a - last); last = a; }
    const turns = Math.abs(sum) / 360;
    const good = Math.abs(turns - fl.rot) <= 0.5;
    tot++; if (good) ok++;
    console.log(`| ${fl.id} | ${fl.rot} | ${fmt(100 * angs.filter(a => a != null).length / Math.max(1, angs.length), 0)}% | ${fmt(turns, 2)} | ${good ? '是' : '否'} |`);
  }
  console.log(`\n差 ≤ 半圈：${ok}/${tot}`);
}
