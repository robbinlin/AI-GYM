// 匹克球自動分析的核心（docs/SPORTS_SCIENCE_SPEC.md C.1、C.2）：校正 → 四位球員的軌跡 → 回合切分，全部交給平台共用的
// js/sports/shared/court-auto.js（羽球自動分析「複製並參數化」的版本），這裡只給匹克球的球場規格與參數，並把結果整理成
// 「每位球員一條比賽座標的軌跡＋每個樣本的位置不確定度」。純函式，不碰 DOM；不 import 別的運動。
//
//   analyzePickleball({ frames, cam | calibPoints, width, height, fps, audio, nearTeam }, { params })
//     → { ok, camera, players:[{ code, team, idx, samples:[{ t, x, y, conf, meas, far, sig, sx, sy }] }], rallies:[{ tStart, tEnd, hits, served, src }],
//         segments, audio, warnings, nearTeam, fps, span:{ t0, t1 }, timing }
//   x、y 是比賽座標（我方 y < 0）；sig、sx、sy 是這個樣本的位置不確定度（1 個標準差，公尺；見 posSigma）。
//
// 身分：共用的追蹤在每一段主機位畫面裡每隊給兩條軌跡（切鏡頭後重新開始）。跨段接回用「上一段最後的位置」和「這一段一開始的位置」
// 的距離＋身高特徵（鼻子離地高度）挑兩種排列中成本小的一種（linkIdentities）。不知道誰是 A、誰是 B，所以畫面上叫「我方甲／乙」。
import { createCourtAuto, groundToImage, imageToGroundXY, toMatchFrame, TRACK_DEFAULTS, RALLY_DEFAULTS } from '../shared/court-auto.js';
import { propagate } from '../shared/estimate.js';
import { PICKLEBALL_SPEC, HALF_LEN } from './court.js';

export const AUTO = createCourtAuto(PICKLEBALL_SPEC);
export const PLAYER_CODES = ['Us0', 'Us1', 'Opp0', 'Opp1'];
export const PLAYER_NAME = { Us0: '我方甲', Us1: '我方乙', Opp0: '對方甲', Opp1: '對方乙' };
export const teamOfCode = (code) => (code.startsWith('Us') ? 'Us' : 'Opp');

/**
 * 匹克球的回合參數（給共用 rally.js 的 params.rally）。共用的發球判斷是羽球的：發球者站在前發球線後、接發者在對角發球區。
 * 匹克球的發球者與接發者都站在底線附近（離網約 6.7 m），所以把兩個站位的距離改到底線一帶；「發球者站 T 點」的加分在匹克球
 * 沒有意義（關掉）。仍然沿用的限制：共用的判斷要求發球者是自己這一隊比較靠網的人——匹克球雙打發球時搭檔常站在旁邊，
 * 這一點約一半的時候不成立；回合的開始仍會由「推測的發球」補上，但發球者是誰不可靠（我們本來就不用它）。
 * 回合切分的召回與精確在真實影片上還沒有驗證（C.3 第 2 點）。
 */
export const PB_RALLY = { serveDepth: [4.5, 8.7], recvDepth: [4.5, 8.7], centerWeight: 0, centerDepth: 4.5 };
export const PB_PARAMS = { rally: PB_RALLY };
/** 腳點在影像上的雜訊（px）：沿用共用追蹤的預設值。 */
export const FOOT_PX = TRACK_DEFAULTS.pxSigma;

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const r3 = (v) => Math.round(v * 1000) / 1000;

/**
 * 地面位置 (x, y)（球場座標）的不確定度：腳點像素誤差 pxSd（等向，1 個標準差）經過「影像 → 地面」的反投影傳遞
 * （estimate.js 的 propagate，數值微分）。回傳 { sx, sy, r（√(sx²＋sy²)）}，公尺。投影不到時回傳 null。
 */
export function posSigma(cam, x, y, pxSd) {
  const q = groundToImage(cam, x, y, 0);
  if (!q) return null;
  const inputs = [{ value: q[0], sd: pxSd }, { value: q[1], sd: pxSd }];
  const gx = propagate((u, v) => imageToGroundXY(cam, u, v, 0)?.x ?? NaN, inputs);
  const gy = propagate((u, v) => imageToGroundXY(cam, u, v, 0)?.y ?? NaN, inputs);
  if (!fin(gx.err) || !fin(gy.err)) return null;
  return { sx: gx.err, sy: gy.err, r: Math.hypot(gx.err, gy.err) };
}
/** 腳點的像素誤差：追蹤的腳點雜訊與校正的重投影誤差，平方和。 */
export const pixelSd = (cam) => Math.hypot(FOOT_PX, fin(cam?.rmsPx) ? cam.rmsPx : 0);

/** 一條軌跡（一段裡的一個 slot）的摘要：第一個與最後一個有位置的樣本（比賽座標）、身高特徵。 */
function slotSummary(slot, nearTeam) {
  const ok = slot.samples.filter(s => s.x != null);
  if (!ok.length) return null;
  const m = (s) => toMatchFrame({ x: s.x, y: s.y }, nearTeam);
  return { first: { t: ok[0].t, ...m(ok[0]) }, last: { t: ok.at(-1).t, ...m(ok.at(-1)) }, stature: slot.stature?.median ?? null, n: ok.length };
}

/**
 * 跨段接回身分。tracks：共用 trackPlayers 的輸出。回傳每一段每隊的 [slot 編號 → 球員 idx（0／1）] 的對應：
 * [{ seg, map: { Us:[idx of slot0, idx of slot1], Opp:[…] } }]。
 * 第一段：x 小的（我方視角的左邊）是 0。之後每一段：兩種排列裡，選「上一次看到這位球員的位置到這一段開頭的位置」距離和、
 * 加上身高特徵差（每 5 cm 算 1 m）比較小的。
 */
export function linkIdentities(tracks, o = {}) {
  const wH = o.heightWeight ?? 20;   // 1 m 的身高差 ＝ 20 m 的距離（5 cm ≈ 1 m）
  const last = { Us: [null, null], Opp: [null, null] };
  const out = [];
  for (const seg of tracks.segments) {
    const nearTeam = seg.nearTeam || tracks.nearTeam || 'Us';
    const map = {};
    for (const team of ['Us', 'Opp']) {
      const side = (team === nearTeam) ? 'N' : 'F';
      const slots = seg.slots.filter(s => s.side === side).sort((a, b) => a.slot - b.slot);
      const sum = slots.map(s => slotSummary(s, nearTeam));
      let perm = [0, 1];
      const prev = last[team];
      if (prev.some(Boolean) && sum.length === 2) {
        const cost = (p) => p.reduce((c, idx, k) => {
          const a = prev[idx], b = sum[k];
          if (!a || !b) return c;
          const d = Math.hypot(a.last.x - b.first.x, a.last.y - b.first.y);
          const dh = a.stature != null && b.stature != null ? Math.abs(a.stature - b.stature) * wH : 0;
          return c + d + dh;
        }, 0);
        perm = cost([0, 1]) <= cost([1, 0]) ? [0, 1] : [1, 0];
      } else if (sum.length === 2 && sum[0] && sum[1]) {
        perm = sum[0].first.x <= sum[1].first.x ? [0, 1] : [1, 0];
      }
      map[team] = slots.map((s, k) => perm[k] ?? k);
      slots.forEach((s, k) => { if (sum[k]) last[team][perm[k] ?? k] = { last: sum[k].last, stature: sum[k].stature ?? last[team][perm[k] ?? k]?.stature ?? null }; });
    }
    out.push({ seg, map });
  }
  return out;
}

/**
 * 把共用追蹤的軌跡整理成四位球員的比賽座標軌跡（每段之間的空檔放一個 x＝null 的樣本，讓外部負荷在那裡切開）。
 * cam：校正好的相機（算每個樣本的位置不確定度）。
 */
export function playerTracks(tracks, cam) {
  const pxSd = pixelSd(cam);
  const links = linkIdentities(tracks);
  const by = Object.fromEntries(PLAYER_CODES.map(c => [c, []]));
  const sigCache = new Map();
  const sigAt = (x, y) => {
    const k = `${Math.round(x * 4)},${Math.round(y * 4)}`;   // 25 cm 的格子：不確定度在這個尺度上變化很小
    if (!sigCache.has(k)) sigCache.set(k, posSigma(cam, x, y, pxSd));
    return sigCache.get(k);
  };
  for (const { seg, map } of links) {
    const nearTeam = seg.nearTeam || tracks.nearTeam || 'Us';
    for (const slot of seg.slots) {
      const team = slot.side === 'N' ? nearTeam : (nearTeam === 'Us' ? 'Opp' : 'Us');
      const slots = seg.slots.filter(s => s.side === slot.side).sort((a, b) => a.slot - b.slot);
      const idx = map[team][slots.indexOf(slot)] ?? slot.slot;
      const arr = by[`${team}${idx}`];
      if (arr.length) arr.push(gapSample(seg.t0 - 1e-3));
      for (const s of slot.samples) {
        if (s.x == null) { arr.push(gapSample(s.t)); continue; }
        const p = toMatchFrame({ x: s.x, y: s.y }, nearTeam);
        const sg = sigAt(s.x, s.y);
        // 不確定度是球場座標的 x、y；比賽座標只差正負號（旋轉 180°），大小不變
        arr.push({ t: r3(s.t), x: r3(p.x), y: r3(p.y), conf: +(s.conf ?? 0).toFixed(2), meas: !!s.meas, far: s.y > 0,
          sig: sg ? +sg.r.toFixed(3) : null, sx: sg ? +sg.sx.toFixed(3) : null, sy: sg ? +sg.sy.toFixed(3) : null });
      }
    }
  }
  for (const c of PLAYER_CODES) by[c].sort((a, b) => a.t - b.t);
  // 校正本身的誤差（重投影誤差 rmsPx）在這位球員的中位位置換成公尺：外部負荷的比例尺不確定度用它（auto-metrics.js）
  const calOf = (arr) => {
    const ok = arr.filter(s => s.x != null);
    if (!ok.length || !fin(cam?.rmsPx)) return null;
    const med = (v) => { const b = v.slice().sort((p, q) => p - q); return b[b.length >> 1]; };
    const sgn = ok.filter(s => s.far).length > ok.length / 2 ? 1 : -1;   // 球場座標：遠端 y > 0
    const g = posSigma(cam, 0, sgn * med(ok.map(s => Math.abs(s.y))), cam.rmsPx);   // 中線上、這位球員離網的中位距離
    return g ? +g.r.toFixed(3) : null;
  };
  return PLAYER_CODES.map((code, k) => ({ code, team: teamOfCode(code), idx: k % 2, calSig: calOf(by[code]), samples: by[code] }));
}

const gapSample = (t) => ({ t: r3(t), x: null, y: null, conf: 0, meas: false, far: null, sig: null, sx: null, sy: null });

/**
 * 同隊兩人可能互換身分的時刻：共用追蹤在同隊兩條軌跡靠得很近（< swapDist，0.9 m）時記下的時刻（seg.swaps），換成隊伍。
 * 追蹤器在這種時候可能把兩個人對調，之後「甲」「乙」的數字就混在一起（auto-metrics.js 依它決定要不要分開顯示兩個人）。
 * 回傳 { Us:[t…], Opp:[t…] }。
 */
export function swapRiskOf(tracks) {
  const out = { Us: [], Opp: [] };
  for (const seg of tracks.segments || []) {
    const near = seg.nearTeam || tracks.nearTeam || 'Us';
    for (const w of seg.swaps || []) out[w.side === 'N' ? near : (near === 'Us' ? 'Opp' : 'Us')].push(r3(w.t));
  }
  return out;
}

/** 回合整理成可存的樣子：{ tStart, tEnd, hits（拍數）, served, src:'auto' }。 */
const rallyOut = (r) => ({ tStart: r3(r.tStart), tEnd: r3(r.tEnd), hits: r.hits.length, served: !!r.served, src: 'auto' });

/**
 * 見檔頭。input.cam 可以是校正好的相機，或給 calibPoints（＋ width、height）現場校正。
 * opts.params：覆寫共用分析的參數（{ track, hits, rally }）；預設 PB_PARAMS。
 */
export function analyzePickleball(input, opts = {}) {
  const { frames, fps = 12.5, audio = null } = input;
  const nearTeam = input.nearTeam === 'Opp' ? 'Opp' : 'Us';
  let cam = input.cam;
  if ((!cam || !cam.P) && input.calibPoints) cam = AUTO.calibrate(input.calibPoints, { width: input.width || 1280, height: input.height || 720 });
  if (!cam || !cam.P || cam.ok === false) return { ok: false, reason: '校正失敗：算不出相機，請重新校正。', warnings: [] };
  const params = opts.params ?? PB_PARAMS;
  const res = AUTO.analyze({ frames, cam, fps, audio, meta: { doubles: true, nearTeam, sideChanges: [] } }, params);
  const players = playerTracks(res.tracks, cam);
  const swapRisk = swapRiskOf(res.tracks);
  const ts = (frames || []).map(f => f.t).filter(fin);
  const warnings = [...res.warnings];
  if (!res.rallies.length) warnings.push('沒有找到回合：外部負荷與非截擊區的統計改用整段主機位畫面，回合工作／休息不顯示。');
  return {
    ok: true, camera: cam, players, swapRisk, rallies: res.rallies.map(rallyOut), segments: res.segments, audio: res.audio, warnings, nearTeam, fps,
    span: { t0: ts.length ? Math.min(...ts) : 0, t1: ts.length ? Math.max(...ts) : 0 }, timing: res.timing,
    params: { rally: { ...RALLY_DEFAULTS, ...(params.rally || {}) } },
  };
}

/** 這位球員在遠端半場（離鏡頭遠）的樣本比例。 */
export function farShare(samples) {
  const ok = samples.filter(s => s.x != null);
  return ok.length ? ok.filter(s => s.far).length / ok.length : null;
}
export { HALF_LEN };
