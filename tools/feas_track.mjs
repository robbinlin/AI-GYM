// 可行性研究（docs/feasibility/PLAN.md 2.2）：追蹤使用者指定的小塊畫面（次像素），輸出每格位置。
// 做法：第一格（或 --ref 秒）取樣板，之後每格都和這個固定樣板比對（js/sports/shared/ncc.js 的 makeTemplate／matchTemplate，
// 拋物線內插到次像素）；固定樣板不會累積漂移，適合「幾乎不動」的量測。比對分數掉下來就記成 null。
// 用法：node tools/feas_track.mjs <影片> <輸出.json> --pt x,y,r [--pt x,y,r ...] [--start 秒] [--dur 秒] [--maxSide 1920]
//   [--search 像素（預設 r 的一半，至少 6）] [--minScore 0.5] [--update 0|1（1＝每格更新樣板，跟得上大動作但會漂移）]
//   座標是原始影片的像素。輸出只放版本庫以外的暫存資料夾。
import fs from 'node:fs';
import { grayFrames, probe } from './frames.mjs';
import { makeTemplate, matchTemplate } from '../js/sports/shared/ncc.js';

const args = process.argv.slice(2);
const [file, out] = args;
const all = (k) => args.flatMap((a, i) => a === '--' + k ? [args[i + 1]] : []);
const opt = (k, d) => all(k)[0] ?? d;
const pts = all('pt').map(s => { const [x, y, r] = s.split(',').map(Number); return { x, y, r }; });
if (!file || !out || !pts.length) { console.error('用法：node tools/feas_track.mjs <影片> <輸出.json> --pt x,y,r ...'); process.exit(2); }
const start = +opt('start', 0), dur = opt('dur', null) ? +opt('dur') : null, maxSide = +opt('maxSide', 1920);
const minScore = +opt('minScore', 0.5), update = opt('update', '0') === '1';
const info = probe(file);
const tracks = pts.map(() => []);
let tpls = null, sc = 1, scores = pts.map(() => []);
for await (const { gray, w, h, t, scale } of grayFrames(file, { maxSide, start, duration: dur })) {
  sc = scale;
  if (!tpls) {
    tpls = pts.map(p => ({ tpl: makeTemplate(gray, w, h, p.x * scale, p.y * scale, p.r * scale, { coarseHalf: 10, fineHalf: 1e9 }), x: p.x * scale, y: p.y * scale, r: p.r * scale }));
  }
  tpls.forEach((T, i) => {
    const search = +opt('search', Math.max(6, T.r * 0.5));
    const m = matchTemplate(gray, w, h, T.tpl, T.x, T.y, search);
    scores[i].push(m.score);
    if (m.score < minScore) { tracks[i].push(null); return; }
    tracks[i].push([+(m.x / scale).toFixed(3), +(m.y / scale).toFixed(3)]);
    if (update) { T.x = m.x; T.y = m.y; T.tpl = makeTemplate(gray, w, h, m.x, m.y, T.r, { coarseHalf: 10, fineHalf: 1e9 }); }
  });
}
fs.writeFileSync(out, JSON.stringify({ file, fps: info.fps, width: info.width, height: info.height, start, scale: sc, pts, tracks, scores: scores.map(s => s.map(v => +v.toFixed(3))) }));
console.log(out, `frames=${tracks[0].length} lost=${tracks.map(t => t.filter(v => !v).length).join('/')}`);
