// 高爾夫的參考骨架與總評一句話（docs/SPORTS_SCIENCE_SPEC.md A.7 的「隱藏」列）。純函式，不碰 DOM。
// 照網球的矯正版（js/sports/tennis/correct.js）的做法寫好：拿使用者自己的動作，只把轉肩改到暫定常見範圍的中間。
// **閘門關閉**（gates.js 的 refSkeleton、verdict 都是 'hidden'）：介面不畫參考骨架、不顯示總評。
// 打開條件：高爾夫升到「完整上線」——實拍 ≥ 20 桿、暫定範圍經教練確認（規格 A.7）。打開是一次獨立的提交。
import { METRIC } from './metrics.js';
import { fmtValue } from './view.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const smooth = (u) => { const x = Math.max(0, Math.min(1, u)); return x * x * (3 - 2 * x); };
const UPPER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];   // 頭、肩、手臂、手
export const MAX_SHIFT = 30;   // 最多改幾度

/**
 * 參考骨架：rep 的範圍（rep.a…rep.b）每一格的 3D 姿勢，上半身繞肩中點的垂直軸多轉 w(t)·Δ，
 * Δ＝轉肩暫定範圍的中間 − 量到的轉肩（最多 ±30°），w 在起桿是 0、頂點是 1、擊球回到 0（平滑）。
 * 回傳 { frames: [33×[x,y,z]], shift: Δ, metric } 或 null（量不到轉肩）。
 */
export function golfReference(res, rep) {
  const S = res.segments[rep.seg].S;
  const key = fin(rep.mq.shTurn?.value) ? 'shTurn' : fin(rep.mq.shTurn3D?.value) ? 'shTurn3D' : null;
  const ev = rep.events;
  if (!key || !ev.TOP || !ev.IMP) return null;
  const band = METRIC.shTurn.band;
  const target = (band[0] + band[1]) / 2;
  const shift = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, target - rep.mq[key].value));
  const iOf = (e) => Math.round(e.fi ?? (e.t - S.t0) * S.fps);
  const iTA = ev.TA ? iOf(ev.TA) : iOf(ev.AD ?? ev.TOP), iTOP = iOf(ev.TOP), iIMP = iOf(ev.IMP);
  // 轉身的方向：頂點的肩線朝向相對起桿（從上面看）
  const yaw = (p) => Math.atan2(p[12][2] - p[11][2], p[12][0] - p[11][0]);
  const dir = Math.sign(Math.sin(yaw(S.world[iTOP]) - yaw(S.world[iTA]))) || 1;
  const frames = [];
  const a = Math.max(0, rep.a ?? 0), b = Math.min(S.n - 1, rep.b ?? S.n - 1);
  for (let i = a; i <= b; i++) {
    const p = S.world[i];
    const w = i <= iTOP ? smooth((i - iTA) / Math.max(1, iTOP - iTA)) : smooth(1 - (i - iTOP) / Math.max(1, iIMP - iTOP));
    const th = dir * shift * w * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
    const o = [(p[11][0] + p[12][0]) / 2, (p[11][2] + p[12][2]) / 2];
    const q = p.map(v => v.slice());
    for (const j of UPPER) { const x = p[j][0] - o[0], z = p[j][2] - o[1]; q[j] = [o[0] + x * c - z * s, p[j][1], o[1] + x * s + z * c]; }
    frames.push(q);
  }
  return { frames, shift, metric: key, from: a };
}

/**
 * 總評一句話（隱藏）：有常見範圍的指標裡，落在範圍外的列出方向；都在範圍內時說「都在暫定的常見範圍內」。
 * 這是評價，所以只在 verdict 閘門打開時才可以顯示。
 */
export function golfVerdict(rep, res) {
  const outs = [];
  for (const key of res.metricKeys) {
    const m = METRIC[key], q = rep.mq[key];
    if (!m?.band || !q || !fin(q.value) || q.conf === 'low') continue;
    if (q.value < m.band[0]) outs.push(`${m.name}（${fmtValue(m, q.value)}）比暫定的常見範圍小`);
    else if (q.value > m.band[1]) outs.push(`${m.name}（${fmtValue(m, q.value)}）比暫定的常見範圍大`);
  }
  return outs.length ? `這一桿：${outs.join('；')}。` : '這一桿：量得到、有常見範圍的項目都在暫定的常見範圍內。';
}
