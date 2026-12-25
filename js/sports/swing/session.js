// 三個運動共用的分析流程骨架：序列 → 找每一次動作 → 事件 → 指標（含否決與信心）→ 一致性 → 摘要。純函式，不碰 DOM。
// 各運動提供 def（找動作、算指標的函式與指標定義），這裡負責手動修正、拍攝條件、評分與資料模型（規格第 8 節的 res）。
import { buildSwingSeries } from './series.js';
import { bodyScale, trunkRef, viewOf, viewNear } from './plane.js';
import { evaluate, minConf, CONF_NAME } from './confidence.js';
import { consistency } from './consistency.js';
import { shiftEvent } from './events.js';
import { J } from './vec.js';
import { summarizeCamera } from '../../core/camera.js';

/**
 * def（各運動提供）：
 *   sport, algo, judgeMode, metrics: [指標定義], events: [{ key, name }], noise: { [key]: 雜訊下限 }, mainEvent（手動修正與排序用的事件）,
 *   prefer（身高像素用哪一種算法：'A'｜'B'）, viewsOf(action)（這個動作支援的視角）,
 *   findReps(S, c) → { reps: [{ events, extra }], hand, handAuto, handGuess }
 *   repAt(S, t, c) → { events, extra } | null（使用者補一次時）
 *   compute(S, rep, c) → { [key]: out }（out 見 confidence.evaluate）
 *   addressFrames(S, rep, c) → 準備姿勢的格（視角檢查與身高像素用）
 *   summary(res) → [文字…]、diagnose(res) → { cards: [] }
 * raw：規格第 8 節；opts：{ hand, view, action, skip: [key…], add: [t…], shift: { [key]: { [事件]: 格數 } }, made: { [key]: true|false } }
 */
export function analyzeSwing(raw, opts, def) {
  const action = opts.action || raw.action || def.defaultAction;
  const declared = opts.view || raw.view || 'front';
  const windows = raw.windows && raw.windows.length ? raw.windows : [{ a: -Infinity, b: Infinity }];
  const total = raw.frames.length, detected = raw.frames.filter(f => f.lm).length;
  const camera = raw.camera && raw.camera.known !== undefined ? raw.camera : summarizeCamera(raw.cam || null);
  const quality = { fps: Math.min(240, raw.fps || 30), fileFps: raw.fileFps ?? raw.fps, slow: raw.slow || 1, total, detected, filled: 0, sizeFrac: null, camera, model: raw.timing?.model, msPerFrame: raw.timing?.msPerFrame };
  const fail = (reason, msg) => ({ ok: false, reason, msg, algo: def.algo, sport: def.sport, action, view: { declared, w: null, ok: null, measured: null }, hand: opts.hand || 'R', handAuto: !opts.hand, U: null, T2: null, quality, reps: [], consistency: {}, diag: { cards: [] }, summary: [msg], judgeMode: def.judgeMode, segments: [] });
  if (!detected) return fail('no_person', '畫面裡沒有偵測到人。');
  const segments = [];
  for (const w of windows) {
    const S = buildSwingSeries(raw, { a: w.a, b: w.b, fps: quality.fps });
    if (S.n < Math.max(8, Math.round(0.5 * S.fps))) continue;
    segments.push({ S, a: w.a, b: w.b });
  }
  if (!segments.length) return fail('no_person', '畫面裡沒有穩定偵測到人。');
  quality.filled = segments.reduce((s, g) => s + g.S.filled, 0);
  // 每一段：找動作
  const handOpt = opts.hand || null;
  let found = [];
  const votes = { R: 0, L: 0 };
  for (const [si, seg] of segments.entries()) {
    const sc = bodyScale(seg.S, { prefer: def.prefer || 'A' });
    const base = { S: seg.S, U: sc.U, scale: sc.scale, T2: trunkRef(seg.S), action, declared, hand: handOpt, H: raw.height, W: raw.width, heightM: opts.heightM || raw.settings?.heightM || null };
    const r = def.findReps(seg.S, base);
    seg.base = base; seg.sc = sc;
    if (!handOpt && r.handGuess) votes[r.handGuess] += r.reps.length || 0.5;
    for (const rep of r.reps) found.push({ ...rep, seg: si });
  }
  const hand = handOpt || (votes.L > votes.R ? 'L' : 'R');
  // 自動判斷的慣用手和用來找動作的不同時，用判斷出來的手再找一次
  if (!handOpt) {
    found = [];
    for (const [si, seg] of segments.entries()) {
      seg.base.hand = hand;
      for (const rep of def.findReps(seg.S, seg.base).reps) found.push({ ...rep, seg: si });
    }
  }
  // 依主要事件的時間排序、去掉重疊的視窗裡重複找到的同一次
  const tMain = (r) => r.events[def.mainEvent]?.t ?? Infinity;
  found.sort((a, b) => tMain(a) - tMain(b));
  const dedup = [];
  for (const r of found) { const last = dedup[dedup.length - 1]; if (last && Math.abs(tMain(r) - tMain(last)) < (def.minGapSec || 0.5)) continue; dedup.push(r); }
  for (const r of dedup) r.key = keyOf(tMain(r));
  // 沒有主要事件的不算一次（排序、手動修正都靠它）
  for (let i = dedup.length - 1; i >= 0; i--) if (!Number.isFinite(tMain(dedup[i]))) dedup.splice(i, 1);
  // 手動修正：移除、補一次、移格
  const skip = new Set((opts.skip || []).map(keyOf));
  let reps = dedup.filter(r => !skip.has(r.key)).map(r => ({ ...r, manual: false }));
  for (const t of opts.add || []) {
    const si = segments.findIndex(g => t >= g.S.t0 && t <= g.S.t0 + (g.S.n - 1) / g.S.fps);
    if (si < 0) continue;
    if (reps.some(r => Math.abs(tMain(r) - t) < (def.minGapSec || 0.5))) continue;
    const seg = segments[si];
    const r = def.repAt(seg.S, t, { ...seg.base, hand });
    if (r) reps.push({ ...r, seg: si, key: keyOf(t), manual: true, added: true });
  }
  reps.sort((a, b) => tMain(a) - tMain(b));
  // 拍攝條件：視角（準備姿勢的肩寬 ÷ U）
  const ws = [];
  for (const r of reps) { const seg = segments[r.seg]; const fr = def.addressFrames(seg.S, r, seg.base); const w = shoulderWidth(seg.S, fr) / seg.base.U; if (Number.isFinite(w)) ws.push(w); }
  const w = ws.length ? ws.slice().sort((x, y) => x - y)[ws.length >> 1] : null;
  const measured = w == null ? null : viewOf(w);
  const viewOk = measured == null ? null : measured === declared || measured === 'oblique' ? measured === declared : false;
  const seg0 = segments[reps[0]?.seg ?? 0];
  quality.sizeFrac = seg0.base.U / (raw.height || 720);
  const out = reps.map((r, index) => {
    const seg = segments[r.seg], S = seg.S;
    const shift = opts.shift?.[r.key] || {};
    const confirmed = new Set(opts.confirm?.[r.key] || []);
    const events = {};
    for (const [k, ev] of Object.entries(r.events)) events[k] = shift[k] ? shiftEvent(S, ev, shift[k]) : confirmed.has(k) && ev ? { ...ev, manual: true, confirmed: true } : ev;
    const rep = { ...r, events };
    const c = { ...seg.base, hand, fps: S.fps, sizeFrac: seg.base.U / (raw.height || 720), view: measured || declared, declared, viewCap: measured === 'oblique' || viewNear(w, declared), camera, scale: seg.sc.scale, events, partial: !!r.partial || outOfFrame(S, r, raw), rep };
    const outs = def.compute(S, rep, c);
    const mq = {}, metrics = {};
    for (const m of def.metrics) {
      if (m.actions && !m.actions.includes(action)) continue;
      const q = evaluate(m, c, outs[m.key]);
      mq[m.key] = q; metrics[m.key] = q.value;
    }
    const evConf = Object.values(events).some(e => !e) ? 'low' : minConf(...Object.values(events).map(e => e.conf));
    return {
      index, key: r.key, manual: r.manual || Object.keys(shift).length > 0 || confirmed.size > 0, added: !!r.added, seg: r.seg,
      a: r.a ?? 0, b: r.b ?? S.n - 1, t: tMain(r), events, metrics, mq, extra: r.extra || {}, flags: [], conf: evConf,
      tag: { made: opts.made?.[r.key] ?? null }, partial: c.partial,
    };
  });
  const keys = def.metrics.filter(m => !m.actions || m.actions.includes(action)).filter(m => m.views?.includes(declared) ?? true).map(m => m.key);
  const cons = consistency(out, keys.filter(k => !def.metrics.find(m => m.key === k)?.noCons), def.noise || {});
  const res = {
    ok: out.length > 0, reason: out.length ? null : 'no_rep', algo: def.algo, sport: def.sport, action,
    view: { declared, w, ok: viewOk, measured }, hand, handAuto: !handOpt, U: seg0.base.U, T2: seg0.base.T2, scale: seg0.sc,
    quality, reps: out, consistency: cons, judgeMode: def.judgeMode, segments, metricKeys: keys,
  };
  res.diag = def.diagnose ? def.diagnose(res) : { cards: [] };
  res.summary = def.summary ? def.summary(res) : [];
  if (!out.length) res.msg = def.noRepMsg || '找不到動作。';
  return res;
}
/** 手動修正用的鍵：主要事件的時間（秒，取到 0.01）。 */
export const keyOf = (t) => Math.round(t * 100) / 100;
function shoulderWidth(S, frames) {
  const v = frames.map(i => Math.abs(S.img[i][J.rSh][0] - S.img[i][J.lSh][0])).sort((a, b) => a - b);
  return v.length ? v[v.length >> 1] : NaN;
}
/** 頭或腳超出畫面（規格 6.3 partial）：這一次的範圍裡，超過 10% 的格鼻子或腳踝在畫面外。 */
function outOfFrame(S, r, raw) {
  if (!raw.width || !raw.height) return false;
  const a = Math.max(0, r.a ?? 0), b = Math.min(S.n - 1, r.b ?? S.n - 1);
  let bad = 0, n = 0;
  const mx = raw.width * 0.01, my = raw.height * 0.01;
  for (let i = a; i <= b; i++) {
    const p = S.img[i]; n++;
    for (const j of [J.nose, J.lAnk, J.rAnk]) { const q = p[j]; if (q[0] < -mx || q[0] > raw.width + mx || q[1] < -my || q[1] > raw.height + my) { bad++; break; } }
  }
  return n > 0 && bad / n > 0.1;
}

/** CSV 儲存格的防呆（照 tennis/session.js 的 csvSafe）：以 = + - @、Tab、CR 開頭的文字前面加單引號；單純的數字不改。 */
export const csvSafe = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s; };
export const csvLine = (cells) => cells.map(x => `"${csvSafe(x).replace(/"/g, '""')}"`).join(',');
export const BOM = '\uFEFF';
/**
 * 每次動作一列的 CSV（規格第 8 節）：序號、時間、各事件時刻、各指標值（量不到寫「量不到」、不適用寫「不適用」）、各指標信心、（籃球）進球。
 */
export function swingCsv(res, def, { madeCol = false } = {}) {
  const ms = def.metrics.filter(m => !m.actions || m.actions.includes(res.action));
  const evs = def.events.filter(e => !e.actions || e.actions.includes(res.action));
  const head = ['次', '時間(秒)', ...evs.map(e => `${e.name}(秒)`), ...ms.map(m => `${m.name}(${m.unit})`), ...ms.map(m => `${m.name}信心`), ...(madeCol ? ['進球'] : [])];
  const rows = res.reps.map(r => [
    r.index + 1, r.t.toFixed(3),
    ...evs.map(e => (r.events[e.key] ? r.events[e.key].t.toFixed(3) : '')),
    ...ms.map(m => { const q = r.mq[m.key]; if (!q) return '不適用'; if (m.views && !m.views.includes(res.view.declared)) return '不適用'; return q.value == null ? '量不到' : (m.fmtCsv ? m.fmtCsv(q.value) : q.value.toFixed(m.digits ?? 1)); }),
    ...ms.map(m => { const q = r.mq[m.key]; return !q || (m.views && !m.views.includes(res.view.declared)) ? '不適用' : CONF_NAME[q.conf]; }),
    ...(madeCol ? [r.tag.made == null ? '' : r.tag.made ? '進' : '沒進'] : []),
  ]);
  return BOM + [head, ...rows].map(csvLine).join('\r\n') + '\r\n';
}
