// 球員追蹤（場地型運動共用；複製自 js/sports/badminton/auto/track.js，球場尺寸改成參數，見 docs/PLATFORM.md「D.0 實作紀錄」）。
// 腳點反投影到地面 → 等速 Kalman → 匈牙利法配對 → RTS 平滑。純函式。
// 每隊固定 1 或 2 條軌跡，隊伍由所在半場決定（不能過網）；場邊的人用「離球場多遠」排除。
// 主機位畫面（view 高）連續的一段叫一個「區段」；切鏡頭後重新開始配對（跨區段的身分由各運動自己接回）。
// 座標：球場座標（近端 y < 0），公尺。球場尺寸：opts.court = { halfW（邊線 x = ±halfW）, halfLen（底線 y = ±halfLen）}，必要。
// 和羽球原檔唯一的差別：HALF_W／HALF_LEN 改成 opts.court；nearTeamAt 搬進來（原本在 badminton/rules.js）。
import { imageToGround, groundSigmaOf } from '../../volleyball/calib.js';
import { hungarian } from '../../volleyball/linalg.js';

/** 時刻 t 靠近鏡頭的隊：initial（影片開始時）＋ 換邊清單（t 之前最後一次換邊）。changes：[{ t, nearTeam }]。（複製自 badminton/rules.js） */
export function nearTeamAt(changes, t, initial = 'Us') {
  let n = initial === 'Opp' ? 'Opp' : 'Us';
  for (const c of changes || []) if (Number.isFinite(c?.t) && c.t <= t + 1e-9 && (c.nearTeam === 'Us' || c.nearTeam === 'Opp')) n = c.nearTeam;
  return n;
}
/** 檢查球場尺寸參數。 */
export function courtDims(court) {
  if (!court || !(court.halfW > 0) || !(court.halfLen > 0)) throw new Error('需要球場尺寸：court = { halfW, halfLen }（公尺）');
  return court;
}

export const TRACK_DEFAULTS = {
  viewThr: 0.5,        // view 低於這個的格子不算主機位
  dipSec: 0.35,        // view 短暫掉下來（不到這麼久）不切斷區段
  minSegSec: 0.8,      // 區段至少這麼長才分析
  ankleZ: 0.08,        // 腳踝離地高度（用姿勢的腳踝反投影時用這個平面）
  pxSigma: 3.0,        // 腳點在影像上的雜訊（px）
  floor: 0.12,         // 地面量測雜訊下限（m）
  q: 30,               // 加速度白雜訊譜密度（m²/s³）；羽球步法急停急起（其他運動可以調）
  gate: 25,            // 馬氏距離平方門檻
  gateMin: 1.2,        // 不論共變異數，離預測這麼近（m）一定可以配
  vmax: 9,             // 兩次量測之間的速度上限（m/s）
  maxCoast: 1.0,       // 沒偵測到最多補這麼久（秒），之後標示缺
  sideMargin: 1.6,     // 邊線外多遠以內還算球員
  backMargin: 2.0,     // 底線外多遠以內還算球員
  initMargin: 0.9,     // 新軌跡要從球場線外這麼近以內開始（場邊人員不會被當成球員）
  outPenalty: 3.0,     // 配對成本：在界外每公尺加多少（偏好界內的人）
  histWeight: 4.0,     // 上衣顏色差異的權重（有 hist 時）
  heightSigma: 0.05,   // 鼻子離地高度的差異尺度（m）
  heightCap: 6,        // 身高差異的成本上限
  swapDist: 0.9,       // 同隊兩人距離小於這個，記為可能互換身分的時間點
};

/** 把 B 的觀測（或其他接近的格式）整理成 11.4 的 frame：score／s、poses 平行陣列、缺 view 當成 1。 */
export function normalizeFrames(frames) {
  return (frames || []).map(f => {
    const persons = (f.persons || []).map((p, k) => {
      const lm = p.lm !== undefined ? p.lm : (f.poses ? f.poses[k] || null : null);
      return { box: p.box, score: p.score ?? p.s ?? 1, foot: p.foot || null, lm: lm && lm.length >= 33 ? lm : null, hist: p.hist || null };
    });
    return { t: f.t, view: Number.isFinite(f.view) ? f.view : 1, persons };
  }).filter(f => Number.isFinite(f.t)).sort((a, b) => a.t - b.t);
}

/** 一個人的地面位置（球場座標）：有姿勢且兩腳踝看得到 → 腳踝中點反投影到腳踝高度；否則腳點或外框底邊中點反投影到地面。 */
export function groundOf(cam, p, P = TRACK_DEFAULTS) {
  let uv = null, z = 0;
  const lm = p.lm;
  if (lm && (lm[27][2] ?? 1) >= 0.5 && (lm[28][2] ?? 1) >= 0.5) { uv = [(lm[27][0] + lm[28][0]) / 2, (lm[27][1] + lm[28][1]) / 2]; z = P.ankleZ; }
  else if (p.foot) uv = p.foot;
  else if (p.box) uv = [p.box[0] + p.box[2] / 2, p.box[1] + p.box[3]];
  if (!uv) return null;
  const g = imageToGround(cam, uv[0], uv[1], z);
  return g ? { x: g[0], y: g[1], u: uv[0], v: uv[1] } : null;
}

/** 在球場線外多遠（界內為 0）。 */
const outside = (x, y, C) => Math.hypot(Math.max(0, Math.abs(x) - C.halfW), Math.max(0, Math.abs(y) - C.halfLen));

/** 依 view 切出主機位的區段：[{ i0, i1（含）, t0, t1 }]。 */
export function viewSegments(frames, P = TRACK_DEFAULTS) {
  const segs = [];
  let cur = null, lastGood = -1;
  frames.forEach((f, i) => {
    if (f.view >= P.viewThr) {
      if (cur && f.t - frames[lastGood].t > P.dipSec + 1e-6) { segs.push(cur); cur = null; }
      if (!cur) cur = { i0: i, i1: i };
      cur.i1 = i; lastGood = i;
    }
  });
  if (cur) segs.push(cur);
  return segs.map(s => ({ ...s, t0: frames[s.i0].t, t1: frames[s.i1].t })).filter(s => s.t1 - s.t0 >= P.minSegSec);
}

// ---- 等速 Kalman（狀態 [x, y, vx, vy]）----
const I4 = () => [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
const mm = (A, B) => A.map(r => B[0].map((_, j) => r.reduce((s, v, k) => s + v * B[k][j], 0)));
const tr = (A) => A[0].map((_, j) => A.map(r => r[j]));
function kfPredict(s, P, dt, q) {
  const F = [[1, 0, dt, 0], [0, 1, 0, dt], [0, 0, 1, 0], [0, 0, 0, 1]];
  const d3 = q * dt ** 3 / 3, d2 = q * dt ** 2 / 2, d1 = q * dt;
  const Q = [[d3, 0, d2, 0], [0, d3, 0, d2], [d2, 0, d1, 0], [0, d2, 0, d1]];
  const Pn = mm(mm(F, P), tr(F)).map((r, i) => r.map((v, j) => v + Q[i][j]));
  return { s: [s[0] + dt * s[2], s[1] + dt * s[3], s[2], s[3]], P: Pn, F };
}
function kfInnov(s, P, z, R) {
  const y = [z[0] - s[0], z[1] - s[1]];
  const S = [[P[0][0] + R[0][0], P[0][1] + R[0][1]], [P[1][0] + R[1][0], P[1][1] + R[1][1]]];
  const det = S[0][0] * S[1][1] - S[0][1] * S[1][0];
  const Si = [[S[1][1] / det, -S[0][1] / det], [-S[1][0] / det, S[0][0] / det]];
  return { y, Si, d2: y[0] * (Si[0][0] * y[0] + Si[0][1] * y[1]) + y[1] * (Si[1][0] * y[0] + Si[1][1] * y[1]) };
}
function kfUpdate(s, P, z, R) {
  const { y, Si } = kfInnov(s, P, z, R);
  const K = [0, 1, 2, 3].map(i => [P[i][0] * Si[0][0] + P[i][1] * Si[1][0], P[i][0] * Si[0][1] + P[i][1] * Si[1][1]]);
  const sn = s.map((v, i) => v + K[i][0] * y[0] + K[i][1] * y[1]);
  const Pn = [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => P[i][j] - (K[i][0] * P[0][j] + K[i][1] * P[1][j])));
  return { s: sn, P: Pn };
}
function inv4(A) {
  const n = 4, M = A.map((r, i) => [...r, ...I4()[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let j = 0; j < 2 * n; j++) M[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c]; if (f) for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j]; }
  }
  return M.map(r => r.slice(n));
}

/** 量測雜訊（2×2 共變異數）：影像 pxSigma 換算到地面（遠處、沿視線方向比較大），加上下限。 */
function measR(cam, x, y, P) {
  const g = groundSigmaOf(cam, x, y);
  const s2 = P.pxSigma * P.pxSigma, f2 = P.floor * P.floor;
  return [[g.cov[0][0] * s2 + f2, g.cov[0][1] * s2], [g.cov[1][0] * s2, g.cov[1][1] * s2 + f2]];
}

const histDist = (a, b) => {
  if (!a || !b || a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.sqrt(Math.max(0, a[i] * b[i]));
  return Math.sqrt(Math.max(0, 1 - s));   // Hellinger 距離 0–1
};

/** 在 times 的每個時刻把區段切開（換邊的時刻落在區段中間時）；切開後太短的段落照樣丟掉。 */
export function splitSegments(frames, segs, times, P = TRACK_DEFAULTS) {
  const ts = (times || []).filter(Number.isFinite).sort((a, b) => a - b);
  if (!ts.length) return segs;
  const out = [];
  for (const s of segs) {
    let i0 = s.i0;
    for (const t of ts) {
      if (t <= frames[i0].t || t > frames[s.i1].t) continue;
      let j = i0; while (j <= s.i1 && frames[j].t < t) j++;
      out.push({ i0, i1: j - 1 }); i0 = j;
    }
    out.push({ i0, i1: s.i1 });
  }
  return out.filter(s => s.i1 >= s.i0).map(s => ({ ...s, t0: frames[s.i0].t, t1: frames[s.i1].t })).filter(s => s.t1 - s.t0 >= P.minSegSec);
}

/**
 * 追蹤球員。frames：11.4 的 frame（建議先 normalizeFrames）；cam：校正結果；opts：{ court: { halfW, halfLen }（必要）, doubles, nearTeam, sideChanges }。
 * 追蹤本身用「近端／遠端」N／F 分隊；每個區段的 nearTeam（那一段靠近鏡頭的隊）由影片開始時的 nearTeam 與換邊
 * （sideChanges：[{ t, nearTeam }]，換邊的時刻落在區段中間時把區段切開）決定。
 * 回傳 { segments:[{ i0, i1, t0, t1, nearTeam, slots:[{ side:'N'|'F', slot, samples:[{ t, fi, x, y, vx, vy, conf, meas, pi, lm, box }] }], swaps:[{ t, side }] }], frames }。
 * samples 每一格一筆（區段內），meas＝這一格有量到；conf：量到為量測品質，補的時候隨時間遞減，超過 maxCoast 之後為 0（缺）。
 * x、y 是平滑後（RTS）的位置。pi 是 frame.persons 的索引（沒量到為 -1）。
 */
export function trackPlayers(frames, cam, opts = {}, params = {}) {
  const P = { ...TRACK_DEFAULTS, ...params };
  const C = courtDims(opts.court);
  const K = opts.doubles === false ? 1 : 2;
  const changes = (opts.sideChanges || []).filter(c => Number.isFinite(c?.t));
  const segs = splitSegments(frames, viewSegments(frames, P), changes.map(c => c.t), P);
  const near0 = opts.nearTeam === 'Opp' ? 'Opp' : 'Us';
  const out = [];
  for (const seg of segs) {
    // 每格的量測（依半場分隊）
    const meas = [];
    for (let i = seg.i0; i <= seg.i1; i++) {
      const f = frames[i];
      const list = [];
      if (f.view >= P.viewThr) f.persons.forEach((p, pi) => {
        const g = groundOf(cam, p, P);
        if (!g) return;
        if (Math.abs(g.x) > C.halfW + P.sideMargin || Math.abs(g.y) > C.halfLen + P.backMargin) return;
        const nh = p.lm && (p.lm[0][2] ?? 1) >= 0.5 ? noseHeight(cam, g.x, g.y, p.lm[0][1]) : null;
        list.push({ x: g.x, y: g.y, side: g.y < 0 ? 'N' : 'F', pi, p, out: outside(g.x, g.y, C), R: measR(cam, g.x, g.y, P), nh: nh > 0.8 && nh < 2.4 ? nh : null });
      });
      meas.push(list);
    }
    const slots = [];
    const swaps = [];
    for (const side of ['N', 'F']) {
      const sgn = side === 'N' ? -1 : 1;
      const tracks = Array.from({ length: K }, (_, k) => ({ side, slot: k, st: null, Pm: null, lastMeas: -Infinity, hist: null, hist0: [] }));
      for (let k = 0; k < meas.length; k++) {
        const i = seg.i0 + k, f = frames[i], t = f.t;
        const ms = meas[k].filter(m => m.side === side);
        // 預測
        for (const tk of tracks) {
          if (!tk.st) continue;
          const dt = t - tk.tLast;
          const pr = kfPredict(tk.st, tk.Pm, dt, P.q);
          tk.pred = pr; tk.st = pr.s; tk.Pm = pr.P; tk.tLast = t;
          if (t - tk.lastMeas > P.maxCoast) { tk.st = null; tk.Pm = null; }
        }
        // 配對成本
        const live = tracks.filter(tk => tk.st);
        const cost = live.map(tk => ms.map(m => {
          const { d2 } = kfInnov(tk.st, tk.Pm, [m.x, m.y], m.R);
          const d = Math.hypot(m.x - tk.st[0], m.y - tk.st[1]);
          const reach = P.gateMin + P.vmax * Math.max(0, t - tk.lastMeas);
          if (d2 > P.gate && d > P.gateMin) return Infinity;
          if (d > reach) return Infinity;
          // 身高（鼻子離地高度）：同隊兩人衣服一樣時，靠身高差分辨（屈膝會讓它上下變動，所以權重小、有上限）
          const hcost = tk.nh != null && tk.nhN >= 5 && m.nh != null ? Math.min(P.heightCap, ((m.nh - tk.nh) / P.heightSigma) ** 2) : 0;
          return d2 + P.outPenalty * m.out + (tk.hist && m.p.hist ? P.histWeight * histDist(tk.hist, m.p.hist) : 0) + hcost;
        }));
        const asg = hungarian(cost);
        const used = new Set();
        live.forEach((tk, a) => {
          const j = asg[a];
          if (j < 0) { tk.cur = null; return; }
          const m = ms[j];
          used.add(j);
          const up = kfUpdate(tk.st, tk.Pm, [m.x, m.y], m.R);
          tk.st = up.s; tk.Pm = up.P; tk.lastMeas = t; tk.cur = m;
          if (m.p.hist) tk.hist = tk.hist ? tk.hist.map((v, q) => 0.9 * v + 0.1 * (m.p.hist[q] || 0)) : m.p.hist.slice();
          if (m.nh != null) { tk.nh = tk.nh == null ? m.nh : 0.92 * tk.nh + 0.08 * m.nh; tk.nhN = (tk.nhN || 0) + 1; }
        });
        // 新軌跡：空著的位置，用界內（或很靠近界線）的人開始；同時有多個人時取界內、分數高的
        const free = tracks.filter(tk => !tk.st);
        if (free.length) {
          const cands = ms.map((m, j) => ({ m, j })).filter(c => !used.has(c.j) && c.m.out <= P.initMargin)
            // 不要從已經有的軌跡旁邊開始（同一個人被切成兩個框）
            .filter(c => live.every(tk => Math.hypot(c.m.x - tk.st[0], c.m.y - tk.st[1]) > 0.7))
            .sort((a, b) => a.m.out - b.m.out || (b.m.p.score || 0) - (a.m.p.score || 0));
          for (const tk of free) {
            const c = cands.shift();
            if (!c) break;
            tk.st = [c.m.x, c.m.y, 0, 0];
            tk.Pm = [[c.m.R[0][0], c.m.R[0][1], 0, 0], [c.m.R[1][0], c.m.R[1][1], 0, 0], [0, 0, 4, 0], [0, 0, 0, 4]];
            tk.tLast = t; tk.lastMeas = t; tk.cur = c.m; tk.pred = null;
            tk.hist = c.m.p.hist ? c.m.p.hist.slice() : null;
            tk.nh = c.m.nh; tk.nhN = c.m.nh != null ? 1 : 0;
          }
        }
        // 記錄（RTS 要用的前向結果）
        for (const tk of tracks) {
          (tk.fw ||= []).push(tk.st ? { t, fi: i, s: tk.st.slice(), P: tk.Pm.map(r => r.slice()), F: tk.pred?.F || null, Ppred: tk.pred?.P || null, meas: tk.cur || null, lastMeas: tk.lastMeas } : { t, fi: i, s: null });
          tk.cur = null; tk.pred = null;
        }
        // 可能互換身分：同隊兩人很近
        if (K === 2 && tracks[0].st && tracks[1].st && Math.hypot(tracks[0].st[0] - tracks[1].st[0], tracks[0].st[1] - tracks[1].st[1]) < P.swapDist) {
          if (!swaps.length || swaps.at(-1).side !== side || t - swaps.at(-1).t > 1) swaps.push({ t, side });
        }
      }
      // RTS 平滑（每一段連續的軌跡各自做）
      for (const tk of tracks) {
        const fw = tk.fw || [];
        const sm = fw.map(e => (e.s ? { s: e.s.slice(), P: e.P } : null));
        for (let k = fw.length - 2; k >= 0; k--) {
          const e = fw[k], n = fw[k + 1];
          if (!e.s || !n.s || !n.F || !n.Ppred) continue;
          const C = mm(mm(e.P, tr(n.F)), inv4(n.Ppred));
          const ds = sm[k + 1].s.map((v, j) => v - (n.F[j][0] * e.s[0] + n.F[j][1] * e.s[1] + n.F[j][2] * e.s[2] + n.F[j][3] * e.s[3]));
          sm[k].s = e.s.map((v, j) => v + C[j].reduce((a, c, q) => a + c * ds[q], 0));
        }
        const samples = fw.map((e, k) => {
          if (!e.s) return { t: e.t, fi: e.fi, x: null, y: null, conf: 0, meas: false, pi: -1, lm: null, box: null };
          const s = sm[k].s;
          const since = e.t - e.lastMeas;
          const conf = e.meas ? Math.min(1, 0.4 + 0.6 * (e.meas.p.score ?? 1)) : Math.max(0, 0.6 * (1 - since / P.maxCoast));
          const y = sgn * Math.max(0.05, sgn * s[1]);   // 不過網
          return { t: e.t, fi: e.fi, x: s[0], y, vx: s[2], vy: s[3], conf, meas: !!e.meas, pi: e.meas ? e.meas.pi : -1, lm: e.meas ? e.meas.p.lm : null, box: e.meas ? e.meas.p.box : null };
        });
        slots.push({ side, slot: tk.slot, samples, stature: statureOf(cam, samples) });
      }
    }
    out.push({ ...seg, slots, swaps, nearTeam: nearTeamAt(changes, (seg.t0 + seg.t1) / 2, near0) });
  }
  return { segments: out, nearTeam: near0, doubles: K === 2 };
}

/**
 * 鼻子離地的高度（公尺）：腳的地面位置 (x, y) 正上方、在影像上和鼻子同一列的那一點。
 * 投影沿著鉛直線是單調的，可以直接解：v·(P₂·X) = P₁·X，X = (x, y, z, 1)。
 */
export function noseHeight(cam, x, y, v) {
  const P = cam.P;
  const a1 = P[1][0] * x + P[1][1] * y + P[1][3], b1 = P[1][2];
  const a2 = P[2][0] * x + P[2][1] * y + P[2][3], b2 = P[2][2];
  const den = v * b2 - b1;
  return Math.abs(den) > 1e-9 ? (a1 - v * a2) / den : null;
}
/**
 * 一條軌跡的「身高」特徵：鼻子離地高度的中位數（公尺，約身高的 0.93 倍）。同隊兩人衣服一樣時，
 * 跨切鏡頭接回身分可以參考它（shots.js）。樣本少於 5 個回傳 null。
 */
export function statureOf(cam, samples) {
  const hs = [];
  for (const s of samples) {
    if (!s.meas || !s.lm || s.x == null || (s.lm[0][2] ?? 1) < 0.5) continue;
    const h = noseHeight(cam, s.x, s.y, s.lm[0][1]);
    if (h != null && h > 0.8 && h < 2.4) hs.push(h);
  }
  if (hs.length < 5) return null;
  hs.sort((a, b) => a - b);
  return { median: hs[hs.length >> 1], n: hs.length, mad: hs.map(h => Math.abs(h - hs[hs.length >> 1])).sort((a, b) => a - b)[hs.length >> 1] };
}

/** 軌跡在時刻 t 的位置（線性內插相鄰樣本；缺的時候回傳 null）。 */
export function slotAt(slot, t) {
  const s = slot.samples;
  if (!s.length || t < s[0].t - 0.05 || t > s.at(-1).t + 0.05) return null;
  let lo = 0, hi = s.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s[m].t <= t) lo = m; else hi = m - 1; }
  const a = s[lo], b = s[Math.min(lo + 1, s.length - 1)];
  if (a.x == null) return b.x != null && Math.abs(b.t - t) < 0.1 ? { x: b.x, y: b.y, conf: b.conf } : null;
  if (b.x == null || b.t === a.t) return { x: a.x, y: a.y, conf: a.conf };
  const u = Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t)));
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, conf: Math.min(a.conf, b.conf) };
}
