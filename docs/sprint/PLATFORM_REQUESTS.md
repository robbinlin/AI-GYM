# 短跑起跑：對平台的請求

平台測試與 `e2e_platform` 都從登記表讀，沒有擋住短跑起跑的請求。

另外一個可有可無的請求（不擋上線）：`js/core/jump.js` 的 `edgeFit`（格與格之間的離地／落地時刻）沒有匯出，短跑照規格 7 自己寫了一份直線外推的簡化版（`js/sports/sprint/contacts.js`）。若平台把它搬到 `js/sports/shared/`，兩邊可以共用。

## v2 P1 → 整合者（P0 的檔案）

**要套用，不套用 ± 會退回預設值。** `session-v2.js` 把每次觸地的「腳通過門檻有多快」（`eventEdge`）交給 `strideMetrics`，把每個事件自己的時刻誤差交給 `anglesAt`，把身高交給合理性檢查。不套用時：`b_TD`、`b_TO` 用固定的 0.012 秒，而且**被遮擋拆成兩段的觸地不會被認出來**（12 個種子：全部形狀一起開時觸地時間的 2σ 涵蓋率 98 → 87 %、著地距離 95 → 70 %；擺動腳很低時步的時間 100 → 65 %）。`sprint-stride.test.mjs` 最後一個測試在複本上套用這份差異並檢查；套用之後它自動改用真的檔案。

```diff
--- a/js/sports/sprint/session-v2.js
+++ b/js/sports/sprint/session-v2.js
@@ -10,7 +10,7 @@
 import { normalizePose } from './pose-source.js';
 import { buildCalib } from './calib.js';
 import { MODES, modeRefusal } from './modes.js';
-import { footSigma, keypointSigma } from './uncert.js';
+import { footSigma, keypointSigma, eventEdge, eventInputs } from './uncert.js';
 import { strideMetrics, strideSummary, startMetrics } from './stride.js';
 import { anglesAt, ANGLE_KEYS } from './angles.js';
 import { asymmetry } from './asym.js';
@@ -88,7 +88,8 @@
   const ts = F.map(f => f.t);
   const fps = base?.quality.fpsEff ?? opts.fps ?? 1 / median(ts.slice(1).map((t, i) => t - ts[i]));
   const det = internal?.det ?? null;
-  const contacts = (internal?.contacts ?? []).map(c => ({ ...c, footSd: footSigma(c, det) }));
+  const contacts = (internal?.contacts ?? []).map(c => ({ ...c, footSd: footSigma(c, det), edge: eventEdge(c, det, fps) }));
+  const E = eventInputs(contacts, fps);
   pose.sigmaKpPx = contacts.length ? keypointSigma(contacts, det) : null;
   const lengthOk = calib.ok && !calib.noLength && !(base ? base.quality.cameraMoving : opts.cam?.known && opts.cam.moving);
   const useCalib = lengthOk ? calib : null;
@@ -117,8 +118,9 @@
     const here = { scaleRel: lengthOk ? relAt(c.xPx, next?.xPx) : NaN };
     const m = Object.fromEntries(Object.entries(rawM[i]).map(([k, e]) => [k, gate(k, e, here)]));
     const angles = {};
-    for (const [point, t] of [['td', c.tTouch], ['mid', (c.tTouch + c.tOff) / 2], ['to', c.tOff]]) {
-      const a = anglesAt(F, det.tracks, t, { calib: useCalib, sigmaKpPx: pose.sigmaKpPx, width, track: c.track >= 0 ? c.track : null, dirSign, fps, point });
+    const sTd = Math.hypot(E.td[i].sd, E.bTD.sd), sTo = Math.hypot(E.to[i].sd, E.bTO.sd);
+    for (const [point, t, sigmaT] of [['td', c.tTouch, sTd], ['mid', (c.tTouch + c.tOff) / 2, Math.hypot(sTd, sTo) / 2], ['to', c.tOff, sTo]]) {
+      const a = anglesAt(F, det.tracks, t, { calib: useCalib, sigmaKpPx: pose.sigmaKpPx, width, track: c.track >= 0 ? c.track : null, dirSign, fps, point, sigmaT });
       angles[point] = Object.fromEntries(ANGLE_KEYS.map(k => [k, gate(ANGLE_GATE[k], a[k], { point })]));
     }
     return { index: i + 1, contactIndex: c.index ?? null, foot: foot(i), tTouch: c.tTouch, tOff: levelFor('contact', ctx) === 'hidden' ? null : c.tOff, m, angles, flags: [...c.notes] };
@@ -158,7 +160,7 @@
   };
 
   const result = { v: 2, ok: true, refused: null, mode, base, pose, calib: publicCalib(calib), steps, asym, com, splits, fly, start, sanity: [], summary, quality: { algo: ALGO, ...(base?.quality || {}), fpsEff: fps, fpsBand: fpsBand(fps), scaleRel: fin(ctx.scaleRel) ? ctx.scaleRel : null, lengthOk } };
-  result.sanity = sanityCheck(result);
+  result.sanity = sanityCheck(result, { heightM: opts.heightM });
   for (const s of result.sanity) if (s.step != null) steps[s.step - 1]?.flags.push(s.id);
   return result;
 }
```

套用之後 `sprint-mutation-p0.mjs` 的假模組要跟著補匯出、一處改壞的字串要更新（在暫存複本上跑過：P0 的 12 項檢查與 84 處改壞、契約測試、黃金快照全部通過）：

```diff
--- a/tests/unit/sprint-mutation-p0.mjs
+++ b/tests/unit/sprint-mutation-p0.mjs
@@ -19,7 +19,7 @@
 const E = "import { est } from '../shared/estimate.js';\nconst e = (v, s) => est(v, s, { inputs: { v } });\n";
 const obj = (keys, v, s) => `Object.fromEntries(${JSON.stringify(keys)}.map(k => [k, e(${v}, ${s})]))`;
 export const FAKES = {
-  'uncert.js': 'export const UNCERT_DEFAULTS = {}; export const eventInputs = () => null, footSigma = () => 1.5, keypointSigma = () => 2;',
+  'uncert.js': 'export const UNCERT_DEFAULTS = {}; const i = (c) => c.map(() => ({ value: 0, sd: 0.01 })); export const eventInputs = (c) => ({ td: i(c), to: i(c), bTD: { value: 0, sd: 0.01 }, bTO: { value: 0, sd: 0.01 } }), eventEdge = () => null, footSigma = () => 1.5, keypointSigma = () => 2;',
   'stride.js': `${E}const K = ['contact','flight','stepTime','freq','length','stepSpeed','tdDist','duty','fcRatio'];
 export const strideMetrics = (c, o) => c.map((x, i) => ({ ...Object.fromEntries(K.map(k => [k, e(0.777, 0.01)])), tdDist: o.bodyX ? e(0, 0.05) : e(null, null) }));
 export const strideSummary = () => ${obj(['contact', 'flight', 'stepTime', 'freq', 'length', 'stepSpeed', 'meanSpeed', 'lastSpeed'], 0.777, 0.01)};
@@ -57,7 +57,7 @@
   seen.add(v);
   for (const k of Object.keys(v)) { fn(k, v[k], `${p}.${k}`); walk(v[k], fn, `${p}.${k}`, seen); }
 }
-const LEAK = ['internal', 'det', 'tracks', 'per', 'hraw', 'v1Ground', 'footSd', 'sdM', 'groundShift'];
+const LEAK = ['internal', 'det', 'tracks', 'per', 'hraw', 'v1Ground', 'footSd', 'edge', 'sdM', 'groundShift'];
 async function runFake(copy, o, a = {}, files = {}) {
   const c = copy.variant({ ...FAKES, 'calib.js': fakeCalib('markers', 0.02), ...files });
   const { analyzeSprintV2 } = await c.load('session-v2.js');
@@ -234,7 +234,7 @@
   one(S, '找到觸地之後沒有重新校正', ['calib = calibrate({ ...v1.internal.det, contacts: v1.internal.contacts });', '']),
   one(S, '不給長度時 v1 那一份照給', ['ground = { warnings: c.warnings, ...ground, ok: false,', 'ground = { warnings: c.warnings, ...ground,']),
   one(S, '身高換算沒有證據時 v1 那一份照給', ["return h?.level === 'hidden' && !c.noLength ?", 'return false ?']),
-  one(S, '合理性檢查拿到還沒遮蔽的數字', ['result.sanity = sanityCheck(result);', 'result.sanity = sanityCheck({ ...result, steps: rawSteps });']),
+  one(S, '合理性檢查拿到還沒遮蔽的數字', ['result.sanity = sanityCheck(result, {', 'result.sanity = sanityCheck({ ...result, steps: rawSteps }, {']),
   one(S, '比例尺誤差只看這一步的起點', ['relAt(c.xPx, next?.xPx)', 'relAt(c.xPx)']),
   one('session.js', '給了 ground 照樣用標記重算', ['ground = opts.ground || buildGround(opts.markers, opts.width ?? 1280);', 'ground = opts.markers ? buildGround(opts.markers, opts.width ?? 1280) : opts.ground;']),
   one('session.js', 'internal 一律回傳', ['const internal = opts.keepDet ? {', 'const internal = true ? {']),
```

**閘門（只是建議，由整合者決定）**：`GATES_VALIDATED` 的 `angKnee`、`angHip` 在觸地中點、所有非理想形狀一起開時涵蓋率不到 90 %（57、82 %），`contact`／`flight`／`duty` 在最極端的著地減速單獨看時也不到（76、71、55 %）。這幾項目前在上線分級都是 `hidden`，請維持。上線分級已經是 `estimate` 的 `freq`、`length`、`stepSpeed` 在網格合計 ≥ 95 %，但所有形狀一起開時它們的平均是 86–92 %。
