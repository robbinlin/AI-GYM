// 可行性研究 E0（docs/feasibility/PLAN.md 第 3 節）：關節點與小塊追蹤的抖動、已知位移的回收。
// 用法：node tests/feas_e0.mjs <e0 資料夾>（裡面有 traj/、pose/、track/；由 tools/feas_inject.mjs、feas_dump.cjs、feas_track.mjs 產生）
// 輸出：Markdown 表格（數字），貼進 docs/feasibility/ 的報告。資料本身不進版本庫。
import fs from 'node:fs';
import path from 'node:path';
import { J, sd, median, bandpass, recover, series, statureOf, averagingGain, fmt } from './feas_lib.mjs';

const dir = process.argv[2];
if (!dir) { console.error('用法：node tests/feas_e0.mjs <e0 資料夾>'); process.exit(2); }
const read = (p) => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
const KEY = ['nose', 'lsho', 'rsho', 'lelb', 'relb', 'lwri', 'rwri', 'lhip', 'rhip', 'lkne', 'rkne', 'lank', 'rank'];
const AMPS = [0.25, 0.5, 1, 2, 4], FREQS = [0.3, 1, 3, 8];
const MODEL = process.env.MODEL || 'full';
const prefix = process.env.PREFIX || 's100';

function poseFile(name) { return read(path.join(dir, 'pose', `${name}.${MODEL}.pose.json`)); }
// 分析解析度 → 影片像素
function poseX(p, j) { const s = series(p.frames, J[j], 0); return s && s.map(v => v * p.videoWidth / p.width); }
function poseY(p, j) { const s = series(p.frames, J[j], 1); return s && s.map(v => v * p.videoHeight / p.height); }

const out = [];
const say = (s = '') => out.push(s);

// ---------- 靜止（振幅 0）的抖動 ----------
for (const name of [`${prefix}_a0_f0`, ...(process.env.EXTRA ? process.env.EXTRA.split(',') : [])]) {
  const p = poseFile(name);
  if (!p) { say(`（沒有 ${name} 的關節點）`); continue; }
  const k = p.videoWidth / p.width;
  const H = statureOf(p.frames) * k;
  const det = p.frames.filter(f => f.lm).length / p.frames.length;
  say(`### σ_pose：${name}（模型 ${MODEL}，分析 ${p.width}×${p.height}，影片 ${p.videoWidth}×${p.videoHeight}，身高約 ${fmt(H, 0)} px = 畫面高 ${fmt(100 * H / p.videoHeight, 0)}%，偵測率 ${fmt(100 * det, 0)}%）`);
  say('');
  say('| 關節 | x 原始 SD px | x 0.3–8 Hz SD px | y 0.3–8 Hz SD px | 0.3–8 Hz（‰ 身高，x/y） | 平均 5 格後縮小倍數（白雜訊≈2.2） |');
  say('|---|---|---|---|---|---|');
  for (const j of KEY) {
    const x = poseX(p, j), y = poseY(p, j);
    if (!x || !y) { say(`| ${j} | — | — | — | — | — |`); continue; }
    const bx = sd(bandpass(x, p.fps)), by = sd(bandpass(y, p.fps));
    say(`| ${j} | ${fmt(sd(x))} | ${fmt(bx)} | ${fmt(by)} | ${fmt(1000 * bx / H, 1)} / ${fmt(1000 * by / H, 1)} | ${fmt(averagingGain(x, 5), 1)} |`);
  }
  say('');
}

// ---------- 已知位移的回收（關節點） ----------
const recTable = (label, getSeries) => {
  say(`### ${label}：回收（增益＝量到的振幅 ÷ 注入的振幅；r＝相關係數）`);
  say('');
  say('| 注入振幅 px | ' + FREQS.map(f => `${f} Hz 增益 / r`).join(' | ') + ' |');
  say('|---|' + FREQS.map(() => '---').join('|') + '|');
  const minAmp = {};
  for (const a of AMPS) {
    const cells = [];
    for (const f of FREQS) {
      const name = `${prefix}_a${a}_f${f}`;
      const tr = read(path.join(dir, 'traj', name + '.json'));
      const s = tr && getSeries(name);
      if (!s) { cells.push('—'); continue; }
      const n = Math.min(s.length, tr.dx.length);
      const { gain, r } = recover(s.slice(0, n), tr.dx.slice(0, n));
      cells.push(`${fmt(gain)} / ${fmt(r)}`);
      if (r >= 0.9 && Math.abs(gain - 1) <= 0.25 && minAmp[f] == null) minAmp[f] = a;
    }
    say(`| ${a} | ${cells.join(' | ')} |`);
  }
  say('');
  say('可偵測的最小振幅（r ≥ 0.9 且振幅誤差 ≤ 25%）：' + FREQS.map(f => `${f} Hz：${minAmp[f] ?? '> 4'} px`).join('；'));
  say('');
};
for (const j of (process.env.JOINTS || 'nose,lsho,lwri,rwri,lhip').split(',')) {
  recTable(`關節點 ${j}（x）`, (name) => { const p = poseFile(name); return p && poseX(p, j); });
}
// 關節點的平均（多個關節取平均，看平均能不能把抖動壓下來）
recTable('關節點：13 個關節 x 的平均', (name) => {
  const p = poseFile(name); if (!p) return null;
  const ss = KEY.map(j => poseX(p, j)).filter(Boolean);
  return ss[0].map((_, i) => ss.reduce((s, v) => s + v[i], 0) / ss.length);
});

// ---------- 小塊追蹤 ----------
const trackFile = (name) => read(path.join(dir, 'track', name + '.json'));
const t0 = trackFile(`${prefix}_a0_f0`);
if (t0) {
  say(`### σ_patch：${prefix}_a0_f0（固定樣板、拋物線次像素，${t0.pts.length} 個 ${t0.pts[0].r * 2} px 的小塊）`);
  say('');
  say('| 小塊 | x 原始 SD px | x 0.3–8 Hz SD px | y 0.3–8 Hz SD px |');
  say('|---|---|---|---|');
  t0.tracks.forEach((tr, i) => {
    const x = tr.map(v => v?.[0]), y = tr.map(v => v?.[1]);
    say(`| #${i + 1} (${t0.pts[i].x},${t0.pts[i].y}) | ${fmt(sd(x), 3)} | ${fmt(sd(bandpass(x, t0.fps)), 3)} | ${fmt(sd(bandpass(y, t0.fps)), 3)} |`);
  });
  say('');
  for (let i = 0; i < t0.pts.length; i++) recTable(`小塊 #${i + 1}（x）`, (name) => { const t = trackFile(name); return t && t.tracks[i].map(v => v ? v[0] : NaN); });
}
console.log(out.join('\n'));
