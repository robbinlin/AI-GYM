# 短跑起跑：對平台的請求

## v2 請求的處理結果（整合者，2026-12-29）

| 請求 | 結果 | 理由 |
|---|---|---|
| P1 #1：`session-v2.js` 把 `edge`、`sigmaT`、`heightM` 交給 P1 的函式 | **已套用** | 照差異原樣；P1 的測試改用真的檔案 |
| P1 #2：`sprint-mutation-p0.mjs` 的假模組與一處改壞的字串 | **已套用** | 和 #1 配套 |
| P2 #1：接受 23.976 fps | **不套用** | 這種幀率會漏掉 0.12 秒的觸地（P2 的實測），維持 v1 的拒絕 |
| P2 #2：v1 由右往左跑時 `hip.v`、`vAtClear`、`touchAheadOfHipM` 反號 | **v1 不改** | v1 維持逐位相同而且不顯示；v2 用自己換算過方向的值，介面與 CSV 不讀這幾個 v1 欄位（`sprint-v2-contract.test.mjs` 的由右往左測試） |
| P4：`sprint-review.test.mjs` 的運動名稱 | **已套用** | |
| P4：`e2e_sprint.cjs` 的兩處讀法（去掉 `#` 列、讀 `.est-v`） | **接受** | 和 618018c 逐行比對過：判斷式（`check` 的條件）在 P4 的提交裡一個都沒有改，只有讀法與名稱 |
| 共用 `edgeFit`、`pickPoints` 的 `hitPx`（可有可無） | 沒有處理 | 不擋整合 |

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

## 短跑 v2：P2 的請求

### 1. 23.976 fps 被 v1 拒絕（建議先不要套用）

閘門容許 0.5 fps（23.976 算 24），但 v1 的 `fpsTier` 是 `< 24` 就拒絕，而且先跑。`modes.js`、`calib.js` 沒有辦法繞過：`fps` 由 `session-v2.js` 直接交給 v1。下面的改法只影響 v2 入口（不給 `fpsMin` 時 v1 逐位不變），已在暫存的複本上確認 23.976 fps 會被接受、23.4 fps 仍然拒絕：

```diff
--- a/js/sports/sprint/session.js
+++ b/js/sports/sprint/session.js
-import { buildSteps, fpsTier, lowerConf } from './steps.js';
+import { buildSteps, fpsTier, lowerConf, STEP_DEFAULTS } from './steps.js';
@@
-  const tier = fpsTier(fpsEff);
+  const tier = fpsTier(fpsEff, opts.fpsMin ? { ...STEP_DEFAULTS, fpsMin: opts.fpsMin } : STEP_DEFAULTS);   // fpsMin：只給 v2 入口（容許 23.976）
--- a/js/sports/sprint/session-v2.js
+++ b/js/sports/sprint/session-v2.js
-import { levelFor, gateInfo, gateEst, fpsBand, MIN_PER_FOOT } from './gates.js';
+import { levelFor, gateInfo, gateEst, fpsBand, MIN_PER_FOOT, FPS_BANDS, FPS_TOL } from './gates.js';
@@
-      edits: opts.edits, tier: opts.tier, params: opts.params, ground, keepDet: true,
+      edits: opts.edits, tier: opts.tier, params: opts.params, ground, keepDet: true, fpsMin: FPS_BANDS[FPS_BANDS.length - 1] - FPS_TOL,
```

**建議先不要套用**：合成資料（8 個種子、`fly`、6 次觸地）在 23.976 fps 每一支都漏掉 0.12 秒的那一次觸地；25 fps 也一樣，30 fps 全對。0.12 秒在這種幀率只有 2–3 格，漏在中間會讓步長、步的時間變成兩倍。這是 v1 在 24–27 fps 本來就有的弱點（T-CNT 只測到 30 fps），值得另外處理。

### 2. 由右往左跑時，v1 的速度是負的（既有的問題，P2 沒有改）

`session.js` 的 `vM` 是「公尺數的微分 × `dirSign`」，`dirSign` 是畫面上的方向；但公尺數照標記的距離走，標記沿跑的方向遞增時不需要再乘。`synthSprint({ mode: 'fly', dir: -1 })` 的 `hip.v` 是 −8.5 m/s，`start.vAtClear` 是 −2.3 m/s，`touchAheadOfHipM` 也反號。改法是用 `dirSign * Math.sign(toM(x + 1) - toM(x))` 當公尺座標的方向；會改變黃金快照裡 `dir` 那一組，所以要由整合者決定。

**P1、P3 要注意同一件事**：`calib.toM` 的公尺數不是「畫面往右為正」。`tdDist` 與 `comSpeed` 要用 `dirSign × sign(toMeters(x + 1) − toMeters(x))` 當方向，不能只乘 `dirSign`。身高換算的公尺數固定沿跑的方向遞增。

## P4：運動名稱改成「短跑」（要整合者套用）

`SPEC_V2.md` 開頭的平台登記把名稱改成「短跑」，P4 改了 `manifest.js`。`platform-registry.test.mjs` 要求樁檔文字是「〈名稱〉還在開發中。」，所以 `sprint-main.js` 也跟著改；`tests/unit/sprint-review.test.mjs` 寫死了舊名稱，不在 P4 的檔案清單裡，沒有改。**套用之前這一個測試會失敗**：

```diff
--- a/tests/unit/sprint-review.test.mjs
+++ b/tests/unit/sprint-review.test.mjs
@@ -155 +155 @@
-  assert.deepEqual(calls, ['短跑起跑還在開發中。', '短跑起跑還在開發中。', '短跑起跑還在開發中。']);
+  assert.deepEqual(calls, ['短跑還在開發中。', '短跑還在開發中。', '短跑還在開發中。']);
```

可有可無：共用的 `pickPoints` 沒有「離得很近的兩個點」的選項（例如 `hitPx` 或「不要抓舊的點」）。短跑的放法 (b) 用分兩輪點的方式避開。
