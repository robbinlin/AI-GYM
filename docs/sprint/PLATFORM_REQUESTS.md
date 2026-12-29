# 短跑起跑：對平台的請求

平台測試與 `e2e_platform` 都從登記表讀，沒有擋住短跑起跑的請求。

另外一個可有可無的請求（不擋上線）：`js/core/jump.js` 的 `edgeFit`（格與格之間的離地／落地時刻）沒有匯出，短跑照規格 7 自己寫了一份直線外推的簡化版（`js/sports/sprint/contacts.js`）。若平台把它搬到 `js/sports/shared/`，兩邊可以共用。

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
