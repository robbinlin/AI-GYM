// 換邊（雙打每一局結束後、第 3 局 11 分時兩隊交換場地）的自動偵測。純函式。
// 做法：轉播切鏡頭之前與之後，比較兩個半場球員的上衣顏色（觀測的 persons[].hist）。同一個主鏡頭的區段裡球員不會過網，
// 所以每個區段可以算出「近端那一隊」與「遠端那一隊」的顏色；兩隊顏色互換而且之後一直維持互換，就在那次切鏡頭提出換邊。
// 每個區段的方向（和第一個區段相同＝0、相反＝1）用兩狀態的 Viterbi 決定（換邊要付一點代價，單一區段的雜訊不會造成換邊），
// 兩隊的顏色反覆從目前的方向估出來。每一次換邊另外算信心：換邊前後兩段的每個區段，各自和另一段的平均顏色比，
// 「互換比較像」的程度取平均、除以標準誤（加上雜訊下限），再看兩隊的顏色本身分不分得開。
import { viewSegments, groundOf, TRACK_DEFAULTS } from './track.js';
import { HALF_W, HALF_LEN } from './court.js';
import { GAMES_TO_WIN } from '../vocab.js';
import { renumberSideChanges } from '../rules.js';

export const SIDE_DEFAULTS = {
  minPersons: 12,      // 區段裡每個半場至少要有這麼多個有顏色的人（格數 × 人數）
  margin: 0.8,         // 球場線外多遠以內的人才算球員（公尺）
  switchCost: 0.35,    // Viterbi：換一次邊的代價（和顏色距離同單位）
  iterations: 5,
  noise: 0.1,          // 每個區段的顏色證據的雜訊下限（標準誤用）
  zMid: 3,             // 信心 0.5 的 z 值
  minContrast: 0.2,    // 兩隊顏色的距離至少這麼大才分得開（Hellinger）
  minMargin: 0.12,     // 每個區段平均「互換比較像」至少這麼多才算明顯
  applyConf: 0.8,      // 信心到這個以上才直接套用（否則只當建議）
  suggestConf: 0.3,    // 信心到這個以上才列出來當建議
};

/** 兩個直方圖的 Hellinger 距離（0–1）。 */
export function histDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.sqrt(Math.max(0, a[i] * b[i]));
  return Math.sqrt(Math.max(0, 1 - s));
}
const norm = (h) => { const s = h.reduce((a, v) => a + Math.max(0, v), 0); return s > 0 ? h.map(v => Math.max(0, v) / s) : null; };
const mean = (list) => { const L = list.filter(Boolean); if (!L.length) return null; const out = new Array(L[0].length).fill(0); for (const h of L) for (let i = 0; i < out.length; i++) out[i] += h[i] / L.length; return out; };

/**
 * 每個主鏡頭區段兩個半場的平均上衣顏色。frames：normalizeFrames 的結果；cam：校正結果。
 * 回傳 [{ t0, t1, N, F（平均直方圖或 null）, nN, nF }]（近端 N＝球場座標 y < 0）。
 */
export function segmentColours(frames, cam, opts = {}) {
  const P = { ...SIDE_DEFAULTS, ...opts };
  const segs = opts.segments || viewSegments(frames, { ...TRACK_DEFAULTS, ...(opts.track || {}) });
  return segs.map(s => {
    const acc = { N: [], F: [] };
    for (let i = s.i0; i <= s.i1; i++) {
      const f = frames[i];
      if (f.view < (opts.track?.viewThr ?? TRACK_DEFAULTS.viewThr)) continue;
      for (const p of f.persons) {
        if (!p.hist || !p.hist.length) continue;
        const g = groundOf(cam, p);
        if (!g || Math.abs(g.x) > HALF_W + P.margin || Math.abs(g.y) > HALF_LEN + P.margin || Math.abs(g.y) < 0.2) continue;
        const h = norm(p.hist);
        if (h) acc[g.y < 0 ? 'N' : 'F'].push(h);
      }
    }
    const ok = (L) => L.length >= P.minPersons;
    return { t0: s.t0, t1: s.t1, N: ok(acc.N) ? mean(acc.N) : null, F: ok(acc.F) ? mean(acc.F) : null, nN: acc.N.length, nF: acc.F.length };
  });
}

/** 一個區段和兩隊顏色（a＝方向 0 時的近端、b＝遠端）比：回傳 [方向 0 的距離, 方向 1 的距離]。 */
const costs = (s, a, b) => [histDistance(s.N, a) + histDistance(s.F, b), histDistance(s.N, b) + histDistance(s.F, a)];

/**
 * 偵測換邊。frames：normalizeFrames 的結果；cam：校正結果；opts：SIDE_DEFAULTS 的覆寫。
 * 回傳 { segments（segmentColours）, orientation:[0|1|null…]（每個區段；顏色不夠的為 null）,
 *   changes:[{ t（切鏡頭的中點）, gap:[前一段結束, 下一段開始], conf, z, margin, contrast, n }] }。
 * changes 只說「在這裡兩隊互換」；換成哪一隊在近端由呼叫的人依影片開始時的近端推（sideChangeList）。
 */
export function detectSideChanges(frames, cam, opts = {}) {
  const P = { ...SIDE_DEFAULTS, ...opts };
  const segs = segmentColours(frames, cam, P);
  const known = segs.map((s, i) => ({ s, i })).filter(x => x.s.N && x.s.F);
  const orientation = segs.map(() => null);
  if (known.length < 2) return { segments: segs, orientation, changes: [] };
  let A = known[0].s.N, B = known[0].s.F, o = known.map(() => 0);
  for (let it = 0; it < P.iterations; it++) {
    // Viterbi（第一個區段定義方向 0）
    let V = [0, Infinity];
    const back = [];
    known.forEach((x, k) => {
      const c = costs(x.s, A, B);
      if (k === 0) { V = [c[0], Infinity]; back.push([0, 0]); return; }
      const nv = [0, 0], bp = [0, 0];
      for (const st of [0, 1]) {
        const stay = V[st], sw = V[1 - st] + P.switchCost;
        nv[st] = Math.min(stay, sw) + c[st]; bp[st] = stay <= sw ? st : 1 - st;
      }
      V = nv; back.push(bp);
    });
    const next = new Array(known.length).fill(0);
    let st = V[1] < V[0] ? 1 : 0;
    for (let k = known.length - 1; k >= 0; k--) { next[k] = st; st = back[k][st]; }
    const nA = mean(known.map((x, k) => (next[k] ? x.s.F : x.s.N))), nB = mean(known.map((x, k) => (next[k] ? x.s.N : x.s.F)));
    const same = next.every((v, k) => v === o[k]);
    o = next; A = nA; B = nB;
    if (same && it > 0) break;
  }
  known.forEach((x, k) => { orientation[x.i] = o[k]; });
  // 換邊的位置與信心
  const flips = [];
  for (let k = 1; k < known.length; k++) if (o[k] !== o[k - 1]) flips.push(k);
  const changes = flips.map((k, j) => {
    const lo = j > 0 ? flips[j - 1] : 0, hi = j + 1 < flips.length ? flips[j + 1] : known.length;
    const before = known.slice(lo, k).map(x => x.s), after = known.slice(k, hi).map(x => x.s);
    const Bn = mean(before.map(s => s.N)), Bf = mean(before.map(s => s.F));
    const An = mean(after.map(s => s.N)), Af = mean(after.map(s => s.F));
    // 每個區段：和另一段的平均比，互換比較像的程度（正＝互換）
    const ev = [
      ...after.map(s => { const c = costs(s, Bn, Bf); return c[0] - c[1]; }),
      ...before.map(s => { const c = costs(s, An, Af); return c[0] - c[1]; }),
    ];
    const n = ev.length, m = ev.reduce((a, v) => a + v, 0) / n;
    const sd = n > 1 ? Math.sqrt(ev.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1)) : 0;
    const se = Math.sqrt((sd * sd + P.noise * P.noise) / n);
    const z = m / se;
    const contrast = (histDistance(Bn, Bf) + histDistance(An, Af)) / 2;
    const conf = (1 / (1 + Math.exp(-1.2 * (z - P.zMid)))) * Math.min(1, contrast / P.minContrast) * Math.min(1, Math.max(0, m) / P.minMargin);
    // 換邊發生在前一段最後一個區段和後一段第一個區段之間；中間有好幾次切鏡頭時取最長的那一段空檔
    const iA = known[k - 1].i, iB = known[k].i;
    let gap = [segs[iA].t1, segs[iA + 1].t0];
    for (let q = iA + 1; q < iB; q++) if (segs[q + 1].t0 - segs[q].t1 > gap[1] - gap[0]) gap = [segs[q].t1, segs[q + 1].t0];
    return { t: Math.round((gap[0] + gap[1]) / 2 * 100) / 100, gap, conf: +conf.toFixed(3), z: +z.toFixed(2), margin: +m.toFixed(3), contrast: +contrast.toFixed(3), n };
  });
  return { segments: segs, orientation, changes };
}

/**
 * 把偵測到的換邊（只有時刻）換成 meta.sideChanges 的格式：每換一次，近端的隊伍對調；局數依序是開始那一局的下一局、再下一局，
 * 到第 3 局之後的那一次算第 3 局的中場換邊（game＝null）。initialNear：影片開始時的近端；startGame：影片開始時的局數。
 */
export function sideChangeList(changes, initialNear = 'Us', startGame = 1) {
  let near = initialNear === 'Opp' ? 'Opp' : 'Us', game = startGame || 1;
  const maxGame = 2 * GAMES_TO_WIN - 1;
  return (changes || []).map(c => {
    near = near === 'Us' ? 'Opp' : 'Us';
    let g = null;
    if (game < maxGame) { game++; g = game; }
    return { t: c.t, nearTeam: near, game: g };
  });
}

// ---------- 檢查畫面編輯換邊（純函式，介面與測試共用） ----------
const flipTeam = (t) => (t === 'Us' ? 'Opp' : 'Us');
const sortedSides = (list) => (Array.isArray(list) ? list : []).filter(c => c && Number.isFinite(c.t)).map(c => ({ ...c })).sort((a, b) => a.t - b.t);
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * 加一個換邊。list：目前的換邊（[{ t, nearTeam, game }]）；item：{ t, nearTeam?, game? }。
 * 有給 nearTeam（例如套用偵測的建議，那是偵測自己的結論）就照用，之後的換邊不動；
 * 沒給（「從這裡開始兩隊換邊」）＝在這裡兩隊對調：近端是前一個時段的相反，之後每一個換邊的近端也跟著對調。
 * game 沒給（undefined）＝能開新局就開；null＝第 3 局中場換邊。局數全部依時間重新編號（renumberSideChanges）。
 * opts：{ initialNear（影片開始時的近端）, startGame（影片開始時的局數）}。回傳新的清單（依時間排序）。
 */
export function addSideChange(list, item, opts = {}) {
  const L = sortedSides(list), init = opts.initialNear === 'Opp' ? 'Opp' : 'Us';
  let k = L.findIndex(c => c.t > item.t); if (k < 0) k = L.length;
  const before = k > 0 ? L[k - 1].nearTeam : init;
  const given = item.nearTeam === 'Us' || item.nearTeam === 'Opp';
  const c = { t: round2(item.t), nearTeam: given ? item.nearTeam : flipTeam(before), game: item.game === null ? null : item.game };
  const rest = given ? L.slice(k) : L.slice(k).map(x => ({ ...x, nearTeam: flipTeam(x.nearTeam) }));
  return renumberSideChanges([...L.slice(0, k), c, ...rest], opts.startGame || 1);
}
/**
 * 移除第 index 個換邊（依時間排序的位置）。那一個如果真的有對調（近端和前一個時段不同），之後的換邊近端也跟著對調回來；
 * 沒有對調的（偵測略過了中間一次信心低的換邊時會有）就只是拿掉。局數依時間重新編號。
 */
export function removeSideChange(list, index, opts = {}) {
  const L = sortedSides(list), init = opts.initialNear === 'Opp' ? 'Opp' : 'Us';
  if (!(index >= 0 && index < L.length)) return renumberSideChanges(L, opts.startGame || 1);
  const before = index > 0 ? L[index - 1].nearTeam : init;
  const swapped = L[index].nearTeam !== before;
  const rest = L.slice(index + 1).map(x => (swapped ? { ...x, nearTeam: flipTeam(x.nearTeam) } : x));
  return renumberSideChanges([...L.slice(0, index), ...rest], opts.startGame || 1);
}
/** 改第 index 個換邊是不是開新局（newGame：true＝開新局，局數依時間編；false＝第 3 局中場換邊）。局數依時間重新編號。 */
export function setSideChangeGame(list, index, newGame, opts = {}) {
  const L = sortedSides(list);
  if (index >= 0 && index < L.length) L[index].game = newGame ? undefined : null;
  return renumberSideChanges(L, opts.startGame || 1);
}

/**
 * 手動換邊的時刻對齊（使用者在換邊之後才把影片停下來，停的時刻常常已經在下一個回合裡）：
 * - 已經在主鏡頭的空檔（切鏡頭）裡：照用。
 * - 在某一段主鏡頭裡、前面有切鏡頭：移到前面那次切鏡頭空檔的中間（轉播換邊一定在切鏡頭時）。
 * - 前面沒有切鏡頭（固定機位、或在第一段）：落在某個回合裡時移到那一回合開始之前（和上一回合結束的中間），不在回合裡就照用。
 * 這樣追蹤的區段不會在回合中間被切開（splitSegments）。
 * ctx：{ segments：match.track.segments（[[t0, t1]…]，沒有＝整段都是主鏡頭）, rallies：match.rallies（tStart、tEnd、shots[].t）}。
 * 回傳 { t, how: 'gap'|'cut'|'rally'|'between' }。
 */
export function snapSideChangeTime(t, ctx = {}) {
  const segs = (ctx.segments || []).filter(s => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1])).slice().sort((a, b) => a[0] - b[0]);
  const k = segs.findIndex(([a, b]) => t >= a && t <= b);
  if (segs.length && k < 0) return { t, how: 'gap' };
  if (k > 0) return { t: round2((segs[k - 1][1] + segs[k][0]) / 2), how: 'cut' };
  const tOf = (r) => (Number.isFinite(r.tStart) ? r.tStart : (r.shots || []).find(s => Number.isFinite(s.t))?.t ?? null);
  const endOf = (r) => (Number.isFinite(r.tEnd) ? r.tEnd : (r.shots || []).filter(s => Number.isFinite(s.t)).at(-1)?.t ?? tOf(r));
  const R = (ctx.rallies || []).filter(r => tOf(r) != null).map(r => ({ a: tOf(r), b: Math.max(tOf(r), endOf(r)) })).sort((x, y) => x.a - y.a);
  const j = R.findIndex(r => t >= r.a && t <= r.b);
  if (j < 0) return { t, how: 'between' };
  const lo = j > 0 ? R[j - 1].b : Math.max(segs[0]?.[0] ?? 0, R[j].a - 1);
  return { t: round2(Math.min(R[j].a - 0.05, (lo + R[j].a) / 2)), how: 'rally' };
}
