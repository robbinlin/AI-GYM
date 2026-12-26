// 高爾夫的新呈現與運科估計（docs/SPORTS_SCIENCE_SPEC.md A.7、B.3）：science.js、view.js、correct.js、gates.js。
// 真值：tests/unit/shared-synth.mjs 的 synthSwing（各段峰值的時刻與大小是給定的；引導手＝右手球員的左手）、golf/demo.js 的合成揮桿、手寫的紀錄。
// 每個公式各有一個「故意改壞」：把模組改壞一處寫成暫存檔載入，下面的檢查至少要有一項失敗（檔尾）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { synthSwing } from './shared-synth.mjs';
import { makeGolfRaw, demoGolfRaw } from '../../js/sports/golf/demo.js';
import { analyzeGolf } from '../../js/sports/golf/session.js';
import { METRIC, NOISE_SD } from '../../js/sports/golf/metrics.js';
import { GOLF_GATES } from '../../js/sports/golf/gates.js';
import { gateOf } from '../../js/sports/shared/estimate.js';
import { NEUTRAL_NAME } from '../../js/sports/shared/compare.js';
import { createStore, memoryStorage } from '../../js/app/shared/progress-store.js';
import * as SCI0 from '../../js/sports/golf/science.js';
import * as VIEW0 from '../../js/sports/golf/view.js';
import * as COR0 from '../../js/sports/golf/correct.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLF = path.join(here, '../../js/sports/golf');
const ORDER = ['pelvis', 'trunk', 'arm', 'hand'];
const TRUE_T = { pelvis: 1.0, trunk: 1.04, arm: 1.08, hand: 1.12 };
const STATURE = 0.42 + 0.45 + 0.5 + 0.25 * 1.55;
const BANNED = /矯正|建議|太|不足/;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (±${tol})`);

/** 合成序列的畫面座標（全部看得清楚）與拍攝條件（人夠大）：拒絕條件不會被觸發。 */
const imgOf = (worlds) => worlds.map(w => w.map(p => [640 + p[0] * 300, 680 - p[1] * 300, 0, 1]));
const OK_BASE = { U: 510, H: 720 };
/** synthSwing（動的是右手臂）包成 golfScience 吃的 res：左手球員（引導手＝右手）、一段序列、一次揮桿，頂點 0.85 秒、擊球 1.12 秒。
 *  （synthSwing 的 spec.hand 同時是手那一段的參數，給了就只能是右手臂，所以用左手球員來測「引導手」。） */
function synthRes(fps, { noise = 0.002, seed = 3, v = 16 } = {}) {
  const sw = synthSwing({ fps, dur: 2.0, noise, seed, pelvis: { t: TRUE_T.pelvis }, trunk: { t: TRUE_T.trunk }, arm: { t: TRUE_T.arm }, hand: { t: TRUE_T.hand, v } });
  const S = { fps, n: sw.frames.length, t0: 0, world: sw.frames.map(f => f.world), img: imgOf(sw.frames.map(f => f.world)), gap: new Uint8Array(sw.frames.length) };
  const rep = { index: 0, seg: 0, events: { AD: { t: 0.3 }, TOP: { t: 0.85 }, IMP: { t: TRUE_T.hand } } };
  return { res: { hand: 'L', view: { declared: 'front', ok: null, measured: null }, quality: { fps }, segments: [{ S, base: OK_BASE }], reps: [rep] }, truth: sw.truth };
}
const DEMO = {}, REJ = {};
const demoRes = (view = 'front') => (DEMO[view] ??= analyzeGolf(demoGolfRaw(view), { view }));   // 檢查都不改 res；共用一份（故意改壞的那幾輪也是）
const confirmAll = (res, raw, view) => analyzeGolf(raw, { view, confirm: Object.fromEntries(res.reps.map(r => [r.key, ['TA']])) });

// ---------- science.js ----------
const SCI_CHECKS = [
  ['閘門表：參考骨架、總評、峰值角速度、分離再增加量隱藏；順序、間隔、手速、頭部公分數是估計', () => {
    for (const k of ['refSkeleton', 'verdict', 'segPeakOmega', 'xStretch']) assert.equal(gateOf(GOLF_GATES, k), 'hidden', k);
    for (const k of ['seqOrder', 'seqGap', 'handSpeed', 'headCm']) assert.equal(gateOf(GOLF_GATES, k), 'estimate', k);
    assert.ok(Object.isFrozen(GOLF_GATES));
  }],
  ['120／240 fps：頂點 → 擊球的時間窗、引導手（左手球員的右手），順序全對、由近到遠、峰值與間隔誤差 ≤ 1 格', (M) => {
    for (const [fps, noise] of [[120, 0.002], [240, 0.001]]) for (let seed = 1; seed <= 5; seed++) {
      const { res } = synthRes(fps, { noise, seed });
      const r = M.golfScience(res, { heightM: STATURE }).reps[0];
      assert.deepEqual(r.window, { t0: 0.85, t1: TRUE_T.hand + 0.02 });   // 擊球後 0.02 秒（寫死的期望值，不從模組的常數算）
      assert.equal(r.kin.resolvable, true, r.kin.reason);
      assert.deepEqual(r.kin.order, ORDER, `${fps} ${seed}`);
      assert.equal(r.kin.proximalToDistal, true);
      for (const p of r.kin.peaks) assert.ok(Math.abs(p.t - TRUE_T[p.seg]) * fps <= 1, `${fps} ${p.seg} ${((p.t - TRUE_T[p.seg]) * fps).toFixed(2)} 格`);
      r.kin.gaps.forEach((g, i) => { const tg = (TRUE_T[ORDER[i + 1]] - TRUE_T[ORDER[i]]) * 1000; assert.ok(Math.abs(g.ms - tg) <= 1000 / fps, `${g.ms} vs ${tg}`); });
      assert.ok(r.seq && r.seq.level === 'estimate');
    }
  }],
  ['60 fps：回報「幀率不足」，不給順序與間隔；手速 60 fps 可以給', (M) => {
    const { res } = synthRes(60);
    const r = M.golfScience(res, { heightM: STATURE }).reps[0];
    assert.equal(r.kin.resolvable, false); assert.equal(r.kin.order, null); assert.equal(r.kin.gaps, null);
    assert.match(r.kin.reason, /幀率不足/);
    assert.equal(r.handSpeed.show, true, r.handSpeed.reason);
    const r30 = M.golfScience(synthRes(30).res, { heightM: STATURE }).reps[0];
    assert.equal(r30.handSpeed.show, false); assert.match(r30.handSpeed.reason, /幀率不足/);
  }],
  ['引導手的峰值速度：120 fps 誤差 ≤ 10 %；± 由誤差傳遞算；沒填身高 →「填身高後顯示」；標題含「不是拍頭／桿頭速度」', (M) => {
    for (const v of [10, 16]) {
      const { res } = synthRes(120, { v });
      const sci = M.golfScience(res, { heightM: STATURE });
      const r = sci.reps[0];
      near(r.stature, STATURE, 0.02, '模型身高（每格 2 mm 雜訊讓肢段長度略偏長）');
      assert.equal(r.handSpeed.show, true, r.handSpeed.reason);
      assert.ok(Math.abs(r.handSpeed.value - v) / v <= 0.10, `${r.handSpeed.value} vs ${v}`);
      const rel = Math.sqrt(0.10 ** 2 + 0.05 ** 2 + (0.01 / STATURE) ** 2);   // 規格 B.3 的誤差模型：深度與平滑 10 %、比例尺 5 %、身高 1 cm（寫死）
      near(r.handSpeed.err, r.handSpeed.value * rel, 1e-4 * r.handSpeed.value, '±');
      const none = M.golfScience(res, {}).reps[0].handSpeed;
      assert.equal(none.show, false); assert.equal(none.value, null); assert.equal(none.reason, '填身高後顯示');
    }
    assert.match(M.HAND_TITLE, /不是拍頭／桿頭速度/);
    assert.equal(M.leadHand('R'), 'L'); assert.equal(M.leadHand('L'), 'R');
  }],
  ['骨盆、軀幹峰值角速度：合成資料誤差 ≤ 10 %，但隱藏（show:false）', (M) => {
    const { res, truth } = synthRes(240, { noise: 0.001 });
    const om = M.golfScience(res, { heightM: STATURE }).reps[0].segPeakOmega;
    for (const seg of ['pelvis', 'trunk']) { assert.equal(om[seg].level, 'hidden'); assert.equal(om[seg].show, false); assert.ok(Math.abs(om[seg].value - truth[seg].value) / truth[seg].value <= 0.10, `${seg} ${om[seg].value}`); }
  }],
  ['下桿初期分離再增加量（xStretch）：已知 +10°（頂點 40° → 下桿初期 50°）逐位核對；隱藏', (M) => {
    // 手寫：肩線在頂點轉 90°、骨盆 50°（分離 40°）；下桿前 30 % 骨盆先轉回 10°、肩膀不動（分離 50°），之後兩者一起轉回
    const fps = 120, n = 240, D = Math.PI / 180;
    const base = synthSwing({ fps, dur: 2, noise: 0 }).frames[0].world;
    const rot = (p, c, th) => [c[0] + (p[0] - c[0]) * Math.cos(th) - (p[2] - c[2]) * Math.sin(th), p[1], c[2] + (p[0] - c[0]) * Math.sin(th) + (p[2] - c[2]) * Math.cos(th)];
    const iTOP = 100, iIMP = 130;
    const world = Array.from({ length: n }, (_, i) => {
      let sh = 0, hp = 0;
      if (i <= iTOP) { const u = i / iTOP; sh = 90 * u; hp = 50 * u; }
      else if (i <= iTOP + 9) { sh = 90; hp = 50 - 10 * (i - iTOP) / 9; }
      else { const u = Math.min(1, (i - iTOP - 9) / (iIMP - iTOP - 9)); sh = 90 * (1 - u); hp = i < 122 ? 40 * (1 - u) : -60; }   // 下桿後半（時間範圍外）骨盆突然打開：不能算進去
      const p = base.map(q => q.slice());
      for (const j of [11, 12]) p[j] = rot(base[j], [0, 0, 0], sh * D);
      for (const j of [23, 24]) p[j] = rot(base[j], [0, 0, 0], hp * D);
      return p;
    });
    const S = { fps, n, t0: 0, world, img: imgOf(world), gap: new Uint8Array(n) };
    const rep = { index: 0, seg: 0, events: { AD: { t: 0, fi: 0 }, TOP: { t: iTOP / fps, fi: iTOP }, IMP: { t: iIMP / fps, fi: iIMP } } };
    const xs = M.xStretchOf(S, rep);
    near(xs.top, 40, 1e-6, 'top'); near(xs.value, 10, 1e-6, 'xStretch');
    const e = M.golfScience({ hand: 'R', view: { declared: 'front' }, quality: { fps }, segments: [{ S, base: OK_BASE }], reps: [rep] }, {}).reps[0].xStretch;
    assert.equal(e.level, 'hidden'); assert.equal(e.show, false); near(e.value, 10, 1e-6);
    assert.equal(e.err, NOISE_SD.xfactor);
  }],
  ['合成揮桿的整套分析：240 fps 列得出順序（四段都有峰值）；60 fps「幀率不足」；示範資料（120 fps）沒填身高時手速寫「填身高後顯示」', (M) => {
    const r240 = analyzeGolf(makeGolfRaw({ fps: 240, noisePx: 0.5, noise: 0.002, swings: [{}] }), { view: 'front' });
    const s240 = M.golfScience(r240, { heightM: 1.7 }).reps[0];
    assert.equal(s240.kin.resolvable, true, s240.kin.reason); assert.equal(s240.kin.order.length, 4);
    assert.ok(s240.window.t0 === r240.reps[0].events.TOP.t && Math.abs(s240.window.t1 - r240.reps[0].events.IMP.t - 0.02) < 1e-12);
    assert.equal(s240.handSpeed.show, true, s240.handSpeed.reason);
    near(s240.stature, 1.70, 0.12, '合成揮桿的模型身高');
    const r60 = analyzeGolf(makeGolfRaw({ fps: 60, noisePx: 0.5, swings: [{}] }), { view: 'front' });
    assert.match(M.golfScience(r60, { heightM: 1.7 }).reps[0].kin.reason, /幀率不足/);
    const d = demoRes();
    const sd = M.golfScience(d, {});
    assert.equal(sd.reps.length, d.reps.length);
    for (const r of sd.reps) { assert.equal(r.handSpeed.reason, '填身高後顯示'); assert.ok(r.kin.peaks.length === 4); }
  }],
  ['幀率容許 0.5 fps：119.88 列得出順序、239.76 也是；119.4 不行，說明寫整數的「120」', (M) => {
    for (const fps of [119.88, 239.76]) {
      const { res } = synthRes(fps, { noise: 0.001 });
      const r = M.golfScience(res, { heightM: STATURE }).reps[0];
      assert.equal(r.kin.resolvable, true, `${fps}：${r.kin.reason}`);
      assert.deepEqual(r.kin.order, ORDER);
    }
    const r = M.golfScience(synthRes(119.4).res, { heightM: STATURE }).reps[0];
    assert.equal(r.kin.resolvable, false);
    assert.match(r.kin.reason, /^幀率不足（每秒 119 格；要每秒 120 格以上）/);
    assert.equal(M.golfScience(synthRes(59.94).res, { heightM: STATURE }).reps[0].handSpeed.show, true, '59.94 fps 的手速');
  }],
  ['幀率取序列與整段品質比較低的那個（res.quality.fps）：序列 120、品質只有 60 → 幀率不足', (M) => {
    const { res } = synthRes(120);
    res.quality.fps = 60;
    const r = M.golfScience(res, { heightM: STATURE }).reps[0];
    assert.equal(r.fps, 60); assert.equal(r.kin.resolvable, false); assert.match(r.kin.reason, /幀率不足/);
  }],
  ['時間窗前面的缺格（內插補上的）不拿來算：缺格裡放亂掉的座標，順序照樣全對', (M) => {
    const { res } = synthRes(240, { noise: 0.001 });
    const S = res.segments[0].S, iTop = Math.round(0.85 * 240);
    for (const i of [iTop - 2, iTop - 1]) { S.gap[i] = 1; S.world[i] = S.world[i].map(p => [p[0] + 3, p[1], p[2] - 3]); }
    const r = M.golfScience(res, { heightM: STATURE }).reps[0];
    assert.equal(r.kin.resolvable, true, r.kin.reason); assert.deepEqual(r.kin.order, ORDER);
    // 缺格在時間窗裡面 → 拒絕（有缺格）
    S.gap[iTop + 10] = 1;
    const r2 = M.golfScience(res, { heightM: STATURE }).reps[0];
    assert.equal(r2.kin.resolvable, false); assert.match(r2.kin.reason, /^量不到：/); assert.ok(r2.rejects.includes('gap'));
  }],
  ['拒絕條件和既有指標一樣（規格 0.2）：人太小、全部看不清楚、引導手被擋住、事件信心低、頭腳超出畫面、量不到幀率、鏡頭在動而且量不準；角度不符只降信心', (M) => {
    const base = demoGolfRaw('front');
    const variant = (fn) => { const raw = JSON.parse(JSON.stringify(base)); fn(raw); return raw; };
    const analyzeGolfC = (raw, o) => { const k = JSON.stringify([raw.fpsMeasured, raw.camera, raw.height, raw.frames[200].lm?.[13], raw.frames[200].lm?.[12], raw.frames[200].lm?.[23], raw.frames[200].lm?.[0], o.view]); return (REJ[k] ??= analyzeGolf(raw, o)); };
    const sciOf = (res) => M.golfScience(res, { heightM: 1.7 }).reps[0];
    const ok = sciOf(analyzeGolfC(base, { view: 'front' }));
    assert.equal(ok.kin.resolvable, true); assert.equal(ok.handSpeed.show, true); assert.deepEqual(ok.rejects, []);
    const cases = [
      ['small', variant(raw => { for (const f of raw.frames) if (f.lm) for (const q of f.lm) { q[0] *= 0.2; q[1] *= 0.2; } }), /人在畫面裡太小/],
      ['hidden', variant(raw => { for (const f of raw.frames) if (f.lm) for (const q of f.lm) q[3] = 0.2; }), /擋住|模糊/],
      ['hidden', variant(raw => { for (const f of raw.frames) if (f.lm) for (const j of [13, 15]) f.lm[j][3] = 0.1; }), /擋住|模糊/],   // 右手球員的引導手（左手）
      ['hidden', variant(raw => { for (const f of raw.frames) if (f.lm) f.lm[12][3] = 0.1; }), /擋住|模糊/],   // 後面那隻肩膀（右肩）
      ['hidden', variant(raw => { for (const f of raw.frames) if (f.lm) for (const j of [23, 24]) f.lm[j][3] = 0.1; }), /擋住|模糊/],   // 只有兩髖
      ['small', variant(raw => { raw.height = 4000; }), /人在畫面裡太小/],   // 只有「不到畫面高度的 1/4」：身高像素不變（≥ 150 px）
      ['fpsUnknown', variant(raw => { raw.fpsMeasured = false; }), /量不到影片的幀率/],
      ['camera', variant(raw => { raw.camera = { known: true, coverage: 1, maxPx: 40, rangePx: 40, moving: true, reliable: false, series: [] }; }), /鏡頭在動/],
    ];
    for (const [code, raw, re] of cases) {
      const res = analyzeGolfC(raw, { view: 'front' });
      const r = sciOf(res);
      assert.ok(r.rejects.includes(code), `${code}：${r.rejects.join()}`);
      assert.equal(r.kin.resolvable, false); assert.match(r.kin.reason, re);
      assert.equal(r.handSpeed.show, false); assert.match(r.handSpeed.reason, re);
      assert.equal(r.conf, 'low');
    }
    // 既有的指標在同樣的條件下也被拒絕（人太小、全部看不清楚：一項都沒有）
    const small25 = analyzeGolfC(cases[5][1], { view: 'front' });
    assert.ok(small25.U >= 150, `身高像素 ${small25.U}`);
    assert.equal(Object.values(small25.reps[0].mq).filter(q => q.value != null).length, 0, '既有指標也拒絕（不到 1/4）');
    for (const k of [0, 1]) assert.equal(Object.values(analyzeGolfC(cases[k][1], { view: 'front' }).reps[0].mq).filter(q => q.value != null).length, 0);
    const res = analyzeGolfC(base, { view: 'front' });
    const low = { ...res, reps: res.reps.map(r => ({ ...r, events: { ...r.events, TOP: { ...r.events.TOP, conf: 'low' } } })) };
    assert.ok(sciOf(low).rejects.includes('event'));
    const part = { ...res, reps: res.reps.map(r => ({ ...r, partial: true })) };
    assert.ok(sciOf(part).rejects.includes('partial'));
    const added = { ...res, reps: res.reps.map(r => ({ ...r, added: true })) };
    assert.equal(sciOf(added).kin.resolvable, true); assert.ok(sciOf(added).caps.includes('added'), '手動補的：信心最多中（和既有指標一樣）');
    const wrong = analyzeGolfC(base, { view: 'side' });   // 正面拍的、宣告成後方
    assert.equal(wrong.view.ok, false);
    const w = sciOf(wrong);
    assert.ok(w.caps.includes('viewMismatch') && w.conf === 'mid', JSON.stringify(w.caps));
    assert.ok(wrong.reps[0].mq.tDown.caps.includes('viewMismatch'), '兩個視角都適用的既有指標（下桿時間）也是降信心');
  }],
];

// ---------- view.js ----------
const VIEW_CHECKS = [
  ['數字總表：轉肩、轉髖、頭部位移、上桿、下桿、節奏（只列這個視角有的），每列有種類與信心', (V) => {
    for (const view of ['front', 'side']) {
      const res = demoRes(view), rep = res.reps[0];
      const rows = V.golfTableRows(rep, res, {});
      const keys = rows.map(r => r.key);
      assert.deepEqual(keys, V.TABLE_KEYS.filter(k => res.metricKeys.includes(k)), view);
      assert.ok(keys.includes('tBack') && keys.includes('tDown') && keys.includes('tempo'));
      assert.ok(view === 'front' ? keys.includes('shTurn') && keys.includes('headSwayTop') : keys.includes('shTurn3D') && keys.includes('headFwd'));
      for (const r of rows) { assert.ok(['量測', '估計', '參考'].includes(r.kind), r.kind); assert.ok(['高', '中', '低', '—'].includes(r.conf)); }
      const tempo = rows.find(r => r.key === 'tempo');
      assert.equal(tempo.ok, false); assert.match(tempo.text, /量不到/);   // 起桿沒確認
      for (const r of rows.filter(x => METRIC[x.key].unit === '倍身高')) { assert.equal(r.cm.show, false); assert.equal(r.cm.reason, '填身高後顯示'); }
    }
  }],
  ['頭部位移的公分數：值 × 身高；± 是誤差傳遞（雜訊下限、身高 ±1 cm、身高像素兩種算法的差）；誤差超過 30 % 不給數字', (V) => {
    const res = { scale: { diff: 0.04 } };
    const e = V.dispCmEst('headDown', 0.03, res, 1.70);
    near(e.value, 0.03 * 170, 1e-9);
    const want = Math.sqrt((NOISE_SD.headDown * 170) ** 2 + (0.03 * 1) ** 2 + (0.03 * 170 * 0.02) ** 2);
    near(e.err, want, 1e-6, '±');
    assert.equal(e.show, true); assert.equal(e.level, 'estimate');
    const small = V.dispCmEst('headDown', 0.004, res, 1.70);
    assert.equal(small.show, false); assert.match(small.reason, /估不準/);
    assert.equal(V.dispCmEst('headDown', 0.03, res, null).reason, '填身高後顯示');
    assert.ok(V.dispCmEst('headDown', 0.03, { scale: { diff: 0.2 } }, 1.7).err > e.err, '身高像素的差變大，± 變大');
  }],
  ['一行中性摘要：「這一桿：轉肩 …°、節奏 … : 1、頭部上下移動約 … cm」；沒有評價字眼', (V) => {
    const raw = demoGolfRaw('front'), res0 = analyzeGolf(raw, { view: 'front' }), res = confirmAll(res0, raw, 'front');
    for (const rep of res.reps) {
      const s = V.golfOneLine(rep, res, { heightM: 1.7 });
      assert.match(s, /^這一桿：轉肩 \d+°、節奏 \d\.\d : 1、頭部上下移動/, s);
      assert.doesNotMatch(s, BANNED);
      const hv = V.headVertical(rep), e = V.dispCmEst(hv.key, hv.v, res, 1.7);
      if (e.show) assert.ok(s.endsWith(`約 ${Math.round(Math.abs(e.value))} cm`), s);
    }
    const noTempo = V.golfOneLine(res0.reps[0], res0, {});
    assert.doesNotMatch(noTempo, /節奏/); assert.match(noTempo, /倍身高/);
    // 量得比較大的那一個方向
    assert.deepEqual(V.headVertical({ mq: { headUp: { value: 0.01 }, headDown: { value: 0.02 } } }), { key: 'headDown', v: 0.02 });
    assert.deepEqual(V.headVertical({ mq: { headUp: { value: 0.03 }, headDown: { value: 0.02 } } }), { key: 'headUp', v: 0.03 });
    assert.equal(V.headVertical({ mq: {} }), null);
  }],
  ['自動定格：上桿頂點與擊球各一次（時刻＝事件）；信心低的不標；還沒用實拍檢查過的帶註記；錨點在畫面上', (V) => {
    const res = demoRes('front'), rep = res.reps[0];
    const stops = V.golfFreezeStops(rep, res, { heightM: 1.7 });
    assert.deepEqual(stops.map(s => s.event), ['TOP', 'IMP']);
    assert.equal(stops[0].t, rep.events.TOP.t); assert.equal(stops[1].t, rep.events.IMP.t);
    const top = stops[0].labels.map(l => l.key);
    assert.ok(top.includes('shTurn') && top.includes('hipTurn'), top.join());
    for (const s of stops) for (const L of s.labels) {
      if (!L.key) continue;
      assert.ok(Number.isFinite(L.anchor[0]) && Number.isFinite(L.anchor[1]));
      assert.equal(L.note, METRIC[L.key].unverified ? V.UNVERIFIED_NOTE : null, L.key);
      assert.notEqual(rep.mq[L.key].conf, 'low');
      assert.doesNotMatch(`${L.title}${L.value}${L.note || ''}`, BANNED);
    }
    // 把轉肩的信心改成低 → 不標
    const low = { ...rep, mq: { ...rep.mq, shTurn: { ...rep.mq.shTurn, conf: 'low' } } };
    assert.ok(!V.golfFreezeStops(low, res, {})[0].labels.some(l => l.key === 'shTurn'));
    // 全部都量不到時照樣停，但只寫說明
    const none = { ...rep, mq: Object.fromEntries(Object.entries(rep.mq).map(([k, q]) => [k, { ...q, value: null }])) };
    const ns = V.golfFreezeStops(none, res, {});
    assert.equal(ns.length, 2); assert.equal(ns[0].labels.length, 1); assert.equal(ns[0].labels[0].key, null);
    const side = demoRes('side');
    assert.ok(V.golfFreezeStops(side.reps[0], side, {})[1].labels.some(l => l.key === 'spineImp'), '後方：擊球標軀幹前傾的變化');
  }],
  ['示意球桿：從雙手中點沿前臂平均方向、固定 1.0 公尺；量不到 → null；圖例文字', (V) => {
    const p = Array.from({ length: 33 }, () => [0, 0, 0]);
    p[13] = [-0.1, 1.2, 0]; p[15] = [-0.1, 0.9, 0]; p[14] = [0.1, 1.2, 0]; p[16] = [0.1, 0.9, 0];
    const s = V.clubSegment(p);
    assert.deepEqual(s[0], [0, 0.9, 0]);
    near(s[1][1], -0.1, 1e-12); near(Math.hypot(s[1][0] - s[0][0], s[1][1] - s[0][1], s[1][2] - s[0][2]), V.CLUB_LEN, 1e-12);
    const q = p.map(x => x.slice()); q[15] = q[13].slice();
    assert.equal(V.clubSegment(q), null);
    assert.equal(V.clubSegment(null), null);
    assert.equal(V.CLUB_LEGEND, '示意球桿：依雙手方向畫的，不是偵測到的');
  }],
  ['紀錄：只存數字與骨架片段（沒有身高、沒有影片）；讀回來檢查格式；存進共用的紀錄庫', (V) => {
    const res = demoRes('front');
    const rec = V.golfRecord(res, { demo: true, width: 1280, height: 720 });
    assert.equal(V.validateRecord(rec).ok, true, JSON.stringify(V.validateRecord(rec).errors));
    assert.ok(!JSON.stringify(rec).includes('height"') || rec.clip.height === 720);
    assert.equal(rec.reps.length, res.reps.length);
    assert.deepEqual(rec.reps[0].m.shTurn, [Math.round(res.reps[0].mq.shTurn.value * 1e4) / 1e4, res.reps[0].mq.shTurn.conf]);
    const back = JSON.parse(JSON.stringify(rec));
    assert.equal(V.validateRecord(back).ok, true);
    for (const bad of [{ ...back, view: 'top' }, { ...back, reps: [{ m: { nope: [1, 'high'] } }] }, { ...back, reps: [{ m: { shTurn: [1, 'great'] } }] }, { ...back, clip: { ...back.clip, frames: back.clip.frames.map(f => f.slice(0, 3)) } }, { ...back, clip: { ...back.clip, anchors: { TOP: 9999 } } }]) assert.equal(V.validateRecord(bad).ok, false);
    const store = createStore({ prefix: 'motionlab.golf.history.', storage: memoryStorage(), validate: V.validateRecord, summarize: V.summarizeRecord });
    const sv = store.save(rec);
    assert.equal(sv.ok, true, JSON.stringify(sv));
    const [row] = store.list();
    assert.equal(row.view, 'front'); assert.equal(row.n, res.reps.length); assert.equal(row.demo, true);
    near(row.shTurn, [...res.reps.map(r => r.mq.shTurn.value)].sort((a, b) => a - b)[2], 1e-3, '轉肩中位數');
    // 片段：錨點是準備、頂點、擊球；換成畫面座標後和原本的骨架一致
    const pane = V.clipPane(rec.clip, '之前');
    const S = res.segments[res.reps[0].seg].S;
    const k = rec.clip.anchors.TOP, iTop = Math.round(res.reps[0].events.TOP.fi);
    assert.ok(Math.abs(pane.frames[k].lm[0][0] - S.img[iTop][0][0]) < 0.2 * 1280 / 100, 'TOP 的鼻子 x');
    assert.ok(Math.abs(pane.frames[k].lm[27][1] - S.img[iTop][27][1]) < 3, 'TOP 的腳踝 y');
    assert.ok(pane.anchors.AD < pane.anchors.TOP && pane.anchors.TOP < pane.anchors.IMP);
  }],
  ['兩次對照：結論只有四種中性用語；同一筆比自己是「差不多」；改大一個數字是「數字變大」；角度不同不對照；版本不認得是「無法判定」', (V) => {
    const res = demoRes('front');
    const a = JSON.parse(JSON.stringify(V.golfRecord(res, { width: 1280, height: 720 })));
    const allowed = new Set(Object.values(NEUTRAL_NAME));
    const same = V.golfCompare(a, a);
    assert.equal(same.ok, true); assert.ok(same.rows.length >= 5);
    for (const r of same.rows) { assert.ok(allowed.has(r.verdict), r.verdict); assert.doesNotMatch(r.verdict + r.note, BANNED); }
    assert.ok(same.rows.filter(r => r.nA >= 3).every(r => r.code === 'same'), same.rows.map(r => `${r.key}:${r.code}`).join());
    const b = JSON.parse(JSON.stringify(a));
    for (const r of b.reps) if (r.m.shTurn) r.m.shTurn[0] += 25;
    const up = V.golfCompare(a, b).rows.find(r => r.key === 'shTurn');
    assert.equal(up.code, 'bigger'); assert.equal(up.verdict, '數字變大');
    const dn = V.golfCompare(b, a).rows.find(r => r.key === 'shTurn');
    assert.equal(dn.code, 'smaller'); assert.equal(dn.verdict, '數字變小');
    assert.doesNotMatch(up.verdict, /可能|進步|退步/);
    // 信心低的那幾次不算
    const c = JSON.parse(JSON.stringify(b)); for (const r of c.reps) if (r.m.shTurn) r.m.shTurn[1] = 'low';
    assert.equal(V.golfCompare(a, c).rows.find(r => r.key === 'shTurn').verdict, '無法判定');
    const side = { ...a, view: 'side' };
    const off = V.golfCompare(a, side);
    assert.equal(off.ok, false); assert.match(off.why, /拍攝角度不同/);
    assert.ok(V.golfCompare(a, { ...a, algo: 'gf-0' }).rows.every(r => r.code === 'unknown'));
    assert.ok(V.golfCompare(a, { ...a, viewOk: false }).rows.every(r => r.code === 'unknown'));
  }],
  ['定格的公分數帶 ±（和表格同一個格式）；沒填身高或估不準時不寫公分；後方的 3D 轉角標「參考」；未驗證的列在表格裡有標記', (V) => {
    const res = demoRes('front'), rep = res.reps[0];
    const imp = V.golfFreezeStops(rep, res, { heightM: 1.7 })[1].labels.find(l => l.key === 'headSwayImp');
    const e = V.dispCmEst('headSwayImp', rep.mq.headSwayImp.value, res, 1.7);
    assert.equal(e.show, true);
    assert.ok(imp.value.endsWith(`（約 ${Math.round(e.value)} ± ${Math.round(e.err)} cm，估計）`), imp.value);
    const noH = V.golfFreezeStops(rep, res, {})[1].labels.find(l => l.key === 'headSwayImp');
    assert.doesNotMatch(noH.value, /（約/);
    const tiny = { ...rep, mq: { ...rep.mq, headSwayImp: { ...rep.mq.headSwayImp, value: 0.002 } } };
    assert.doesNotMatch(V.golfFreezeStops(tiny, res, { heightM: 1.7 })[1].labels.find(l => l.key === 'headSwayImp').value, /（約/, '估不準時不寫公分');
    const side = demoRes('side');
    const top = V.golfFreezeStops(side.reps[0], side, {})[0].labels;
    assert.ok(top.length && top.every(l => /（參考）$/.test(l.value)), top.map(l => l.value).join('|'));
    const rows = V.golfTableRows(rep, res, {});
    assert.equal(rows.find(r => r.key === 'shTurn').unverified, true);
    assert.equal(rows.find(r => r.key === 'tDown').unverified, false);
    assert.equal(V.fmtValue(METRIC.shTurn, -0.4), '0°'); assert.equal(V.fmtValue(METRIC.shTurn, -1.4), '−1°');
  }],
];

// ---------- correct.js（隱藏）----------
const COR_CHECKS = [
  ['參考骨架：上半身在頂點多轉 Δ（＝常見範圍中間 − 量到的轉肩），擊球回到原樣；閘門關閉', (C) => {
    assert.equal(gateOf(GOLF_GATES, 'refSkeleton'), 'hidden');
    const res = demoRes('front');
    const rep = res.reps.find(r => Math.abs(r.mq.shTurn.value - 90) > 5) || res.reps[2];
    const ref = C.golfReference(res, rep);
    const S = res.segments[rep.seg].S;
    const yaw = (p) => Math.atan2(p[12][2] - p[11][2], p[12][0] - p[11][0]) * 180 / Math.PI;
    const wrap = (d) => ((d + 540) % 360) - 180;
    const iTOP = Math.round(rep.events.TOP.fi), iIMP = Math.round(rep.events.IMP.fi);
    near(Math.abs(wrap(yaw(ref.frames[iTOP - ref.from]) - yaw(S.world[iTOP]))), Math.abs(ref.shift), 1e-6, '頂點多轉 Δ');
    near(ref.shift, Math.max(-30, Math.min(30, 90 - rep.mq.shTurn.value)), 1e-9);
    near(wrap(yaw(ref.frames[iIMP - ref.from]) - yaw(S.world[iIMP])), 0, 1e-6, '擊球回到原樣');
    // 下半身不動
    assert.deepEqual(ref.frames[iTOP - ref.from][23], S.world[iTOP][23]);
  }],
  ['總評一句話：範圍外的列出方向、都在範圍內另一句；閘門關閉', (C) => {
    assert.equal(gateOf(GOLF_GATES, 'verdict'), 'hidden');
    const res = demoRes('front');
    const rep = { ...res.reps[0], mq: { ...res.reps[0].mq, shTurn: { ...res.reps[0].mq.shTurn, value: 60, conf: 'mid' } } };
    assert.match(C.golfVerdict(rep, res), /上桿頂點轉肩（60°）比暫定的常見範圍小/);
    const ok = { ...res.reps[0], mq: Object.fromEntries(Object.entries(res.reps[0].mq).map(([k, q]) => [k, METRIC[k]?.band ? { ...q, value: (METRIC[k].band[0] + METRIC[k].band[1]) / 2 } : q])) };
    assert.match(C.golfVerdict(ok, res), /都在暫定的常見範圍內/);
  }],
];

for (const [name, fn] of SCI_CHECKS) test(`golf science：${name}`, () => fn(SCI0));
for (const [name, fn] of VIEW_CHECKS) test(`golf view：${name}`, () => fn(VIEW0));
for (const [name, fn] of COR_CHECKS) test(`golf correct：${name}`, () => fn(COR0));

test('示意球桿不參與任何數字：science.js、metrics.js、session.js、view.js 的數字函式都沒有用到 clubSegment', () => {
  for (const f of ['science.js', 'metrics.js', 'session.js', 'swing.js', 'diagnose.js', 'correct.js']) assert.doesNotMatch(fs.readFileSync(path.join(GOLF, f), 'utf8'), /clubSegment|CLUB_LEN/, f);
  const v = fs.readFileSync(path.join(GOLF, 'view.js'), 'utf8');
  assert.equal((v.match(/clubSegment|CLUB_LEN/g) || []).length, 3, '只在定義的地方出現（常數、函式、預設參數）');
});

// ---------- 故意改壞 ----------
const MUTANTS = [
  ['science.js', SCI_CHECKS, [
    ['不檢查手速的幀率', [['if (!(fps >= HAND_MIN_FPS - FPS_TOL)) return est(', 'if (false) return est(']]],
    ['手速沒有除以模型身高', [['const p = propagate(({ v: a, H, U }) => a * H / U, inputs);', 'const p = propagate(({ v: a, H, U }) => a * H, inputs);']]],
    ['模型身高的脖子係數', [['median(seg.neck) * 1.55;', 'median(seg.neck);']]],
    ['用持桿的右手（不是引導手）', [['sequenceOf(S, window, fps, leadHand(res.hand))', 'sequenceOf(S, window, fps, res.hand)']]],
    ['時間窗從準備開始', [['return { t0: top.t, t1: imp.t + IMP_PAD_SEC };', 'return { t0: rep.events.AD?.t ?? top.t, t1: imp.t + IMP_PAD_SEC };']]],
    ['峰值角速度不看閘門', [["om[seg] = est(pk ? pk.value : null, pk ? pk.value * SEG_OMEGA_REL : null, { level: omegaLevel,", "om[seg] = est(pk ? pk.value : null, pk ? pk.value * SEG_OMEGA_REL : null, { level: 'estimate',"]]],
    ['分離角沒有扣掉頂點的值', [['return { value: mx - top, top, max: mx };', 'return { value: mx, top, max: mx };']]],
    ['分離角的時間範圍到擊球', [['Math.round(iTOP + (iIMP - iTOP) * XSTRETCH_FRAC)', 'iIMP']]],
    ['不看拒絕條件', [['    if (rj.reasons.length) kin = {', '    if (false) kin = {']]],
    ['手速不看拒絕條件', [['      handSpeed: rj.reasons.length ? est(', '      handSpeed: false ? est(']]],
    ['可見度不看兩肩', [['const js = [...new Set([11, 12, 23, 24, ...leadJoints(leadHand(res.hand))])];', 'const js = [23, 24, ...leadJoints(leadHand(res.hand))];']]],
    ['可見度不看兩髖', [['const js = [...new Set([11, 12, 23, 24, ...leadJoints(leadHand(res.hand))])];', 'const js = [11, 12, ...leadJoints(leadHand(res.hand))];']]],
    ['不檢查時間窗裡的可見度', [['if (js.some(j => !(p[j][3] >= 0.5))) hidden = true;', '']]],
    ['量不到幀率也照樣列', [["  if (c.fpsUnknown) reasons.push('fpsUnknown');", '']]],
    ['動力鏈的幀率不容許 0.5', [['minFps: SEQ_MIN_FPS - FPS_TOL });', 'minFps: SEQ_MIN_FPS });']]],
    ['幀率不看整段的品質', [['const fps = S ? Math.min(S.fps, res.quality?.fps ?? S.fps) : NaN;', 'const fps = S ? S.fps : NaN;']]],
    ['缺格也拿來算', [['world: S.gap?.[i] ? null : S.world[i] });', 'world: S.world[i] });']]],
    ['手速誤差的比例尺項', [['HAND_ERR = { scaleRel: 0.05,', 'HAND_ERR = { scaleRel: 0,']]],
    ['手速誤差的深度項', [['modelRel: 0.10,', 'modelRel: 0.01,']]],
    ['擊球後的時間窗', [['IMP_PAD_SEC = 0.02', 'IMP_PAD_SEC = 0.25']]],
  ]],
  ['view.js', VIEW_CHECKS, [
    ['公分數沒乘身高', [['const p = propagate(({ v: a, H, k }) => a * H * k, inputs);', 'const p = propagate(({ v: a, H, k }) => a * 170 * k, inputs);']]],
    ['身高像素的差沒有傳進 ±', [["const kSd = fin(res?.scale?.diff) ? res.scale.diff / 2 : 0;", 'const kSd = 0;']]],
    ['頭部上下取比較小的', [["return fin(dn) && (!fin(up) || dn >= up) ? { key: 'headDown', v: dn }", "return fin(dn) && (!fin(up) || dn < up) ? { key: 'headDown', v: dn }"]]],
    ['定格也標信心低的', [["if (!q || q.value == null || q.conf === 'low') continue;", 'if (!q || q.value == null) continue;']]],
    ['定格沒帶未驗證的註記', [['note: m.unverified ? UNVERIFIED_NOTE : null, anchor });', 'note: null, anchor });']]],
    ['示意球桿長度沒有正規化', [['return [hm, hm.map((x, k) => x + d[k] / l * len)];', 'return [hm, hm.map((x, k) => x + d[k] * len)];']]],
    ['片段的縱向用寬度換算', [['Math.round(p[j][1] / H * 10000)', 'Math.round(p[j][1] / W * 10000)']]],
    ['片段的格數不檢查', [['f.length !== CLIP_JOINTS.length * 2 ||', '']]],
    ['角度不同照樣對照', [['if (a.view !== b.view) return', 'if (false) return']]],
    ['信心低的也拿來比', [["filter(x => x && x[1] !== 'low')", 'filter(x => x)']]],
    ['不認得的版本照樣比', [["else if (metricChanged(a.algo, b.algo, m.key, ALGO_DEFS))", 'else if (false)']]],
    ['定格的公分數不帶 ±', [["value += `（約 ${fmtNum(e.value, 0)} ± ${fmtNum(e.err, 0)} cm，估計）`", "value += `（約 ${Math.round(e.value)} cm）`"]]],
    ['定格估不準也寫公分', [["const e = dispCmEst(key, q.value, res, heightM); if (e.show) value +=", "const e = dispCmEst(key, q.value, res, heightM); if (e.value != null) value +="]]],
    ['定格的 3D 轉角沒標參考', [["      if (m.kind === 'ref') value += '（參考）';\n", '']]],
    ['表格沒有未驗證的標記', [['unverified: !!m.unverified,', 'unverified: false,']]],
    ['一行摘要的頭部公分數沒取絕對值', [['頭部上下移動約 ${Math.round(Math.abs(e.value))} cm', '頭部上下移動約 ${Math.round(-Math.abs(e.value))} cm']]],
  ]],
  ['correct.js', COR_CHECKS, [
    ['擊球時沒有回到原樣', [['smooth(1 - (i - iTOP) / Math.max(1, iIMP - iTOP));', '1;']]],
    ['Δ 的方向反了', [['const shift = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, target - rep.mq[key].value));', 'const shift = Math.max(-MAX_SHIFT, Math.min(MAX_SHIFT, rep.mq[key].value - target));']]],
    ['範圍外的判斷反了', [['if (q.value < m.band[0]) outs.push(`${m.name}（${fmtValue(m, q.value)}）比暫定的常見範圍小`);', 'if (q.value > m.band[0]) outs.push(`${m.name}（${fmtValue(m, q.value)}）比暫定的常見範圍小`);']]],
  ]],
];
for (const [file, checks, mutants] of MUTANTS) {
  test(`golf ${file}：故意改壞每一個公式，檢查都會抓到（${mutants.length} 處）`, async () => {
    const src = fs.readFileSync(path.join(GOLF, file), 'utf8');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golf-mut-'));
    try {
      for (const [k, [name, pairs]] of mutants.entries()) {
        let m = src;
        for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${file}：${name}）：原檔改過了，請更新這個測試`); m = m.replace(from, to); }
        m = m.replace(/from '(\.{1,2}\/[^']+)'/g, (_, rel) => `from '${pathToFileURL(path.resolve(GOLF, rel)).href}'`);
        const f = path.join(dir, `${file.replace('.js', '')}-${k}.mjs`);
        fs.writeFileSync(f, m);
        const mod = await import(pathToFileURL(f).href);
        const failed = [];
        for (const [cname, fn] of checks) { try { fn(mod); } catch { failed.push(cname); } }
        assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
