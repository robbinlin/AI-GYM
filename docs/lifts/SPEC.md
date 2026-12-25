# 重量訓練擴充：臥推、硬舉、抓舉、挺舉 — 規格書

狀態：規劃完成，待實作（分支 `feature/lifts`，從含平台重構 R7 的主線開）。實作時發現規格有錯或做不到，**改這份文件並寫明原因**。

| 平台登記 | |
|---|---|
| id | 沿用 `lift`（不新增運動；在「動作」選單加項目） |
| 名稱 | 重量訓練 |
| 群組 | strength |
| 用到的共用能力 | pose、viewer3d、camera（既有的即時深蹲）、history（既有的負荷速度紀錄） |
| 程式前綴 | `js/core/exercises/`、`js/core/*`（既有）、`js/app/lift-*.js`、`css/lift.css`、`tests/unit/lifts-*.test.mjs`、`tools/e2e_lifts*.cjs`、`docs/lifts/` |

平台約定見 `docs/PLATFORM.md`。本規格的前提：平台重構 R7 已把重量訓練的介面搬到 `js/app/lift-main.js`。

---

## 1. 範圍

**做：**

1. **L0 重構**：把散在各處的 `exercise === 'squat'` 判斷收進「每個動作一個模組」，行為不變。
2. **硬舉**（`deadlift`）：從「只有速度」升級成速度＋姿勢指標＋診斷。
3. **臥推**（`bench`）：從「只有速度」升級成速度＋槓鈴路徑＋停頓與節奏。姿勢角度只在看得清楚時顯示。
4. **抓舉**（`snatch`，新）與**挺舉**（`cnj`，新）：分期（第一拉、過渡、第二拉、翻腕／下蹲接槓、站起；挺舉另有預蹲、上挺、接槓）、槓鈴路徑、各期速度、接槓深度。

**不做（v1）：**

- 正面或斜角拍攝的分析（膝內夾、左右不對稱、槓鈴傾斜）。偵測到角度偏離就照既有規則警告、不給姿勢結論。
- 下背圓不圓。`docs/TEST_REPORT.md` 9e 已量過：手機姿勢模型的脊椎沒有點，候選指標在動作正常時的變動就和要偵測的變化一樣大，**硬舉也不做**。
- 舉重的成功／失敗判定、裁判規則（壓肘、觸膝）、功率與力量（需要槓重與加速度的效度，先不給）。
- 奧舉的負荷-速度曲線與 1RM 推估（文獻沒有支持用平均速度推奧舉 1RM；選單與卡片對這兩個動作隱藏）。
- 高翻、懸垂式、借力推等變化式；相撲硬舉的姿勢診斷（速度照給，姿勢卡片標示「相撲站姿不適用」由使用者勾選）。
- 即時相機模式（仍然只有深蹲）。
- 自動找槓片的改善（`ROADMAP.md` 限制 1 照舊：自動結果只是建議，手動對位是正常流程）。

---

## 2. 使用流程與畫面

沿用既有流程：首頁選「動作」→ 選影片 → 對位槓片 → 分析 → 結果頁。

### 2.1 首頁「動作」選單（`#settings [name="exercise"]`）

| value | 顯示文字 |
|---|---|
| `squat` | 背蹲舉（速度＋姿勢診斷） |
| `bench` | 臥推（速度＋槓鈴路徑） |
| `deadlift` | 硬舉（速度＋姿勢診斷） |
| `snatch` | 抓舉（分期＋槓鈴路徑） |
| `cnj` | 挺舉（分期＋槓鈴路徑） |
| `other` | 其他槓鈴動作（只有速度） |
| `cmj` | 垂直跳（跳躍高度，不用槓鈴） |

括號裡的字依上線分級調整（第 9 節）：降成「只給數字」的動作寫「（速度與數字，參考值）」。選項文字由動作模組的 `label` 產生，不寫死在 `index.html`。

選了動作後，表單下方顯示該動作的「怎麼拍」（模組的 `guide`，第 3 節），取代現在只有垂直跳才有的提示。奧舉另外顯示一行：「抓舉和挺舉很快，請用 60 fps 以上拍；30 fps 的峰值速度會偏低，分期時間只能到 ±0.03 秒。」

### 2.2 結果頁（`#view-result`）

既有卡片照舊（速度、路徑、角度、診斷、資料品質）。依動作模組的 `capabilities` 顯示或隱藏，不再用 `res.exercise === 'squat'` 判斷。新增：

- **奧舉「分期」卡片**（`snatch`、`cnj`）：一條橫向時間帶，各期一段顏色＋名稱＋秒數；下面是指標表（第 5.3 節）。點一段，影片跳到那一期的開頭。一支影片有多次試舉時，上方有「第 1 次／第 2 次…」切換。
- **奧舉的槓鈴路徑圖**：沿用 `pathChart`，路徑依分期上色，畫一條通過離地點的鉛直參考線；標出最靠身體、最往前、最高點、接槓點。橫軸正方向一律是「遠離選手」。
- **奧舉的速度圖**：沿用 `lineChart`，加分期的直線標記與峰值速度點。
- **臥推「停頓與節奏」列**：每一下的下放時間、胸口停頓、推起時間。
- **硬舉的指標表**：起槓姿勢（髖角、膝角、軀幹角、槓鈴相對足中）、髖先起、鎖定。

卡片用 `h()` 產生，掛在 `#view-result` 內由 R7 預留的 `<div id="lift-extra">`。樣式放 `css/lift.css`（新增的類別以 `.lift-` 開頭）。

### 2.3 文字

| 情況 | 文字 |
|---|---|
| 奧舉、幀率 < 50 | 「這支影片實際約 {fps} fps。抓舉、挺舉的槓鈴最快每秒超過 2 公尺，這個幀率下峰值速度會偏低、分期時間只能到 ±{1/fps} 秒。建議用 60 fps 或慢動作模式重拍。」 |
| 奧舉、膝蓋被槓片擋住 | 「靠鏡頭這一側的膝蓋有 {pct}% 的影格看不清楚（常被槓片擋住），所以沒有切出『第一拉／過渡』，只給整段提拉的數字。」 |
| 奧舉、追蹤率不足 | 「槓片在最快的那一段追丟了（只追到 {pct}%）。奧舉需要整片槓片從地面到頭頂全程在畫面裡。請重新對位，或站遠一點重拍。」 |
| 臥推、姿勢看不清楚 | 「躺著的姿勢模型常常抓不準，這次只給槓鈴的數字，不顯示手肘角度。」 |
| 硬舉、相撲站姿 | 「你勾選了相撲站姿：側面看不到髖的外展，姿勢診斷不適用，這次只給槓鈴速度與路徑。」 |

---

## 3. 拍攝指引（每個動作模組的 `guide`）

共同：手機固定（腳架或靠穩）、橫拍或直拍皆可、正側面（鏡頭光軸垂直於槓鈴的長軸，看到的槓片是正圓）、靠鏡頭這一側的**整片槓片全程在畫面內**、不要用超廣角（0.5×）、光線足。

| 動作 | 鏡頭高度 | 距離 | 入鏡範圍 | 幀率 | 其他 |
|---|---|---|---|---|---|
| 硬舉 | 膝到髖之間（約 0.5–0.9 m） | 3–4 m | 全身＋地上的槓片 | ≥ 30，建議 60 | 影片從槓鈴靜止在地上開始；槓片不要被另一側的槓片架或旁人擋住 |
| 臥推 | 與槓鈴最低點同高（約臥推椅面上方 20–30 cm） | 2.5–3.5 m | 槓片從架上、胸口到鎖定全程；選手的肩、肘、腕最好也在 | ≥ 30，建議 60 | 架子的立柱常擋住槓片：鏡頭略往腳的方向移，讓槓片在立柱前後都看得到；保護者不要站在鏡頭和槓片之間 |
| 抓舉、挺舉 | 髖高（約 1 m） | 4–6 m | 站直後手臂舉到最高時，槓片上緣離畫面上緣還有 10% 以上；腳與地面都在 | **≥ 60**（或慢動作 120／240） | 用 45 cm 的膠片；直拍比較容易把整個行程放進畫面；一次試舉一支影片最準，多次也可以（中間槓鈴要放回地上） |

比例尺：照舊用槓片直徑（預設 45 cm）。奧舉的行程大（約身高的 1.2 倍），槓片在畫面裡會比較小：半徑 < 24 px 時照既有規則警告（`plate_small`）；奧舉另加一條，半徑 < 30 px 時「槓鈴路徑的前後位移解析度約 {mPerPx×100} cm／像素，3 cm 以內的差異請不要解讀」。

---

## 4. L0：每個動作一個模組（先做，行為不變）

### 4.1 結構

```
js/core/exercises/
  index.js        // EXERCISES、getExercise(id)、EXERCISE_IDS（選單順序）
  squat.js bench.js deadlift.js snatch.js cnj.js other.js
  olympic.js      // 抓舉與挺舉共用的分期與指標（純函式）
  synth.js        // 各動作的合成槓鈴軌跡與骨架（示範與單元測試共用）
```

`cmj` 不進這個表（它走 `jump-session.js` 的另一條路），`index.js` 只匯出常數 `JUMP_ID = 'cmj'` 讓介面判斷。

每個動作模組匯出一個物件：

```js
export default {
  id: 'deadlift',
  name: '硬舉',                         // 結果頁標題、CSV、摘要文字
  label: '硬舉（速度＋姿勢診斷）',       // 選單
  kind: 'rep',                          // 'rep'（多下、每下一個向心）| 'olympic'（一次試舉分期）
  minRomM: 0.15,                        // 取代 session.js 的 MIN_ROM
  v1rm: 0.25,                           // 取代 lvp.js 的 V1RM_DEFAULT；null＝不提供負荷速度曲線
  capabilities: { poseDiag: true, repScore: false, poseOnly: false, live: false, lvp: true, footRef: true },
  barAnchor(lm, side) → { x, y },       // 自動找槓片時槓鈴大概在身體的哪裡（取代 plate-init.js 的判斷）
  tracker: { search: null },            // 給 createPlateTracker 的參數；null＝預設
  guide: [ '…', '…' ],                  // 拍攝指引（第 3 節）
  thresholds: { … },                    // 這個動作的暫定門檻，集中一處
  segment(k, opts) → reps | lifts,      // k＝buildKinematics 的輸出
  poseMetrics(series, units, opts) → [],// 每一下（每次試舉）的姿勢指標；可回傳 null
  diagnose(units, pose, ctx) → { main, notes, good, warnings },
  score: null | (unit, pose, ctx) => …, // 逐下評語；目前只有深蹲有
  csv(res) → { header: [], rows: [[]] },// 這個動作多出來的 CSV 欄位
  summary(res, meta) → string,          // 「複製摘要」的文字
  demo: null | () => raw,               // 示範資料
};
```

### 4.2 要改掉的分支（重構前先 `grep -n "exercise" js/core js/app/lift-*.js js/app/analyze.js` 列清單，改完再 grep 一次確認只剩查表）

| 位置（重構前的檔案） | 現況 | 改成 |
|---|---|---|
| `session.js` `MIN_ROM` | 寫死的表 | `ex.minRomM` |
| `session.js` 診斷 | `if (exercise === 'squat') diagnoseSquat … else 過濾後的深蹲規則` | `ex.diagnose(…)`；`other.js` 的 `diagnose` 就是現在 else 那一段（搬過去，文字不變） |
| `session.js` `repScores` | `exercise === 'squat' ? … : null` | `ex.score ? … : null` |
| `session.js` `repsToCsv`、`summaryText` 的 `EX_LABEL` | 寫死 | `ex.name`、`ex.csv`、`ex.summary` |
| `session.js` `no_reps` 訊息 | 用 `MIN_ROM` | `ex.minRomM`；奧舉另有自己的訊息 |
| `lvp.js` `V1RM_DEFAULT` | 寫死的表 | 保留匯出（相容），內容改由 `EXERCISES` 產生 |
| `plate-init.js` `barAnchor(lm, exercise, side)` | `exercise === 'squat'` 用肩，其餘用手腕中心 | 內部改呼叫 `getExercise(exercise).barAnchor`；函式簽名不變 |
| `analyze.js` 兩處 `exercise !== 'cmj'`／`=== 'cmj'` | — | 改用 `JUMP_ID`（行為不變） |
| 介面（R7 後在 `lift-main.js`）：`EX_NAME`、`poseOnlyBtn.hidden`、`#diag-sub` 與空狀態文字、`renderResults` 裡 `P.length && res.exercise === 'squat'`、`const pose = res.poseReps && res.exercise === 'squat'`、示範固定用 `'squat'`、負荷速度卡 | 約 10 處 | 一律查 `ex.capabilities`／`ex.name`；示範用「目前選的動作的 `demo`，沒有就用深蹲的」 |
| `index.html` 的 `<option>` | 寫死 | 由 `EXERCISE_IDS` 產生（保留 `value`，舊設定檔照樣對得上） |
| `diagnose.js`、`rep-score.js`、`live-squat.js` | 深蹲專用 | 檔案不搬；`squat.js` 匯入它們並掛到模組上 |

`computeResults(raw)` 的回傳形狀不變，另加 `res.ex`（動作 id）與 `res.lifts`（只有奧舉有，第 5.3 節）。`kind: 'olympic'` 時 `res.reps` 是空陣列、`res.summary` 是 null，介面依 `kind` 顯示。

### 4.3 L0 的驗收

- 既有 `tests/unit/core.test.mjs`、`squat-feedback.test.mjs`、`jump.test.mjs` 不改一行就通過。
- 新測試 `tests/unit/lifts-registry.test.mjs`：每個模組的欄位齊全；對示範資料與 `tests/synth.mjs` 的軌跡，`computeResults` 在重構前後的輸出深度相等（重構前先把輸出存成 JSON 放 `tests/fixtures/lifts/squat_baseline.json`——這是合成資料，可以進版本庫）。
- `grep -rn "=== 'squat'" js/core js/app/lift-*.js js/app/analyze.js` 沒有結果（`exercises/squat.js` 自己的 id 定義除外）。
- 合成影片跑 `tools/e2e.cjs`，結果頁數字與重構前逐位相同。

---

## 5. 指標定義

符號：槓鈴位置來自槓片追蹤，`y` 向上為正（公尺，起點為 0），`x` 為前後（公尺）。`vy`、`ay` 由 `buildKinematics`（Savitzky–Golay）給。姿勢角度沿用 `pose-metrics.js` 的定義：`knee`＝髖–膝–踝夾角、`hip`＝肩–髖–膝夾角（180° 是完全伸直）、`trunk`＝軀幹偏離鉛直的角度（前傾為正）、`shin`＝小腿偏離鉛直。`facing`＝選手面向畫面左（−1）或右（+1）。所有時間是真實秒數。

**「往前」的定義**：`xf = (x − x0) × facing`，正＝遠離選手（往選手面對的方向）。沒有姿勢、判斷不出 `facing` 時，路徑只給「左右」的絕對值並說明。

### 5.1 硬舉（`kind: 'rep'`）

切分：沿用 `detectReps`（上升段＝向心），`minRomM = 0.15`。硬舉第一下之前沒有離心段，`rep.ecc` 為 null 是正常的。

| 指標 | 定義 | 單位 |
|---|---|---|
| 平均速度 MV、峰值速度 PV、行程 ROM、向心時間、卡點 | 既有（`reps.js`） | m/s、m、s |
| 離地時刻 `tLift` | 向心段內 `y` 第一次超過起點 1 cm 且之後 0.1 秒內 `vy` 都 > 0.03 m/s | s |
| 起槓姿勢 | `tLift` 前 0.1 秒內的中位數：`hipStart`、`kneeStart`、`trunkStart` | ° |
| 槓鈴相對足中（起槓） | `barVsFootStart = (x_bar − midFootX) × facing ÷ pxPerM`（沿用 `repPoseMetrics` 的算法） | cm，正＝在足中前方 |
| 髖先起 `hipLead` | 向心前 40% 時間內：髖上升占全程比例 − 肩上升占全程比例（沿用深蹲的定義） | 比例 |
| 過膝時刻、過膝位置 | 槓鈴高度等於起槓時膝關節高度的那一刻；`romAtKneePct` | s、% |
| 槓鈴飄離 `barDrift` | 向心段內 `xf` 的最大值 − 起點值 | cm |
| 鎖定 `lockHip`、`lockKnee` | 向心終點後 0.3 秒內的最大值 | ° |
| 鎖定後仰 `lockLean` | 終點時 `trunk` 的最小值（負＝後仰） | ° |
| 放回方式 | 兩下之間槓鈴在最低點附近（±2 cm）停留的時間 `floorPause` | s |
| 速度流失、行程變異 | 既有 | % |

診斷規則（門檻全部**暫定**，放 `deadlift.js` 的 `thresholds`；同一問題至少 2 下才列為主要問題，沿用 `minRepsForMain`）：

| id | 條件 | 訊息重點 | 門檻的依據 |
|---|---|---|---|
| `dl_hip_shoot` | `hipLead > 0.18` 且向心前段 `trunk` 增加 > 8° | 髖先起、變成用背拉 | 沿用深蹲的 `hipLead 0.16`／`trunkRise 7°` 再放寬一點（硬舉起槓本來就髖高）；待教練校正 |
| `dl_bar_fwd_start` | `barVsFootStart > 6 cm` | 起槓時槓鈴離身體太遠 | 一般教學「槓在足中上方」；6 cm ≈ 腳長的四分之一 |
| `dl_bar_drift` | `barDrift > 6 cm` | 拉的過程槓鈴飄離身體 | 同上 |
| `dl_soft_lock` | `lockHip < 165°` 或 `lockKnee < 165°` | 最後沒有站直鎖定 | 2D 角度站直時常只有 165–175°，所以不用 180° |
| `dl_over_lean` | `lockLean < −12°` | 鎖定時過度後仰 | 暫定 |
| `dl_hitch` | 向心段中途（ROM 20–90%）`vy < 0` 超過 0.08 秒 | 中途停住又再拉 | 會被 `risingSegments` 切成兩段：硬舉模組要先把「間隔 < 0.4 秒、第二段起點高於第一段起點 15 cm 以上」的兩段併成一下再判定 |
| `vel_loss`、`rom_var`、`sticking` | 既有 | — | — |
| `dl_ok_*` | 上述都沒有時列在「做得好」 | — | — |

姿勢規則只在拍攝角度 `view.level !== 'poor'`、該側髖膝踝可見度 ≥ 0.5 的影格 ≥ 70% 時評；否則只給槓鈴相關的規則並說明。

### 5.2 臥推（`kind: 'rep'`）

切分：沿用 `detectReps`，`minRomM = 0.08`。出槓與回槓的小動作靠既有的「相對最大行程 60%」規則濾掉；另外把**水平位移大於垂直行程**的上升段丟掉（出槓、回槓是橫移）。

| 指標 | 定義 | 單位 |
|---|---|---|
| MV、MPV、PV、ROM、向心時間、卡點（位置 % ROM） | 既有 | m/s、m、s |
| 下放時間 `eccSec`、下放平均速度 | 既有 `rep.ecc` | s、m/s |
| 胸口停頓 `pauseSec` | 最低點附近 `|vy| < 0.03 m/s` 的連續時間 | s |
| 反彈指標 `bounce` | `pauseSec < 0.10` 且向心起點後 0.1 秒內的峰值加速度 `ay > 6 m/s²` | 是／否（只列為觀察） |
| 路徑水平位移 `dxUp` | 向心終點的 `x` − 向心起點的 `x`，換成「往頭的方向為正」（方向由架子位置決定：出槓前槓鈴所在的那一端是頭端；判斷不出來就給絕對值） | cm |
| 路徑來回差 `dxLoop` | 同一高度（ROM 50%）下放與推起的 `x` 差 | cm |
| 最低點一致性 | 各下最低點 `y` 的標準差 | cm |
| 鎖定高度一致性 | 各下最高點 `y` 的標準差 | cm |
| 手肘角（最低點、鎖定） | 靠鏡頭那一側 肩–肘–腕 夾角；只在該側肩肘腕可見度 ≥ 0.6 的影格 ≥ 70% 時顯示 | ° |

診斷：臥推 v1 **預設「只給數字」**（躺姿的姿勢模型沒有驗證過，路徑的好壞也沒有公認門檻）。只保留與速度有關的既有規則（`vel_loss`、`rom_var`、`sticking`），加兩條觀察（不列為主要問題）：`bp_touch_var`（最低點標準差 > 3 cm：「每一下碰胸的位置不一樣」）、`bp_bounce`（一半以上的下數 `bounce` 為真）。門檻暫定。

### 5.3 抓舉與挺舉（`kind: 'olympic'`，共用 `olympic.js`）

#### 事件（由槓鈴與膝角決定）

先找試舉：槓鈴從地面基準（開頭靜止段的 `y` 中位數）上升超過 `0.55 × 身高`（身高來自設定；沒有姿勢時用 0.9 m）的每一段。兩次試舉之間槓鈴要回到基準 ±10 cm。

| 事件 | 定義 |
|---|---|
| `tLiftoff` 離地 | `y` 超過基準 1.5 cm，且之後 0.1 秒 `vy > 0.05 m/s`；往回內插到 `y = 基準` |
| `tKnee1` 第一拉結束 | `tLiftoff` 之後，膝角的第一個局部最大值（平滑後，突出量 ≥ 5°） |
| `tKnee2` 過渡結束（二次屈膝最深） | `tKnee1` 之後、`tPV` 之前，膝角的局部最小值（比 `tKnee1` 的值低 ≥ 5°） |
| `tPV` 第二拉結束 | `tLiftoff` 到最高點之間 `vy` 的最大值 |
| `tPeak` 最高點 | `tPV` 之後 `vy` 由正轉負的時刻（內插） |
| `tCatch` 接槓 | `tPeak` 之後 1.0 秒內 `y` 的局部最小值（槓鈴停止下降） |
| `tStand` 站起完成 | `tCatch` 之後 `|vy| < 0.05 m/s` 持續 0.3 秒的第一刻，且膝角 ≥ 160°（沒有姿勢時只看槓鈴） |
| 挺舉另有 `tDip0`、`tDipLow`、`tPV2`、`tPeak2`、`tCatch2`、`tStand2` | 上膊站起並靜止 ≥ 0.3 秒之後：槓鈴下降 8–30 cm（預蹲）→ 停頓 < 0.25 秒 → 上升且峰值速度 ≥ 1.0 m/s（上挺）→ 最高點 → 下降後停住（接槓）→ 靜止（站起）。最後的槓鈴高度要比上膊架槓高度高 ≥ 25 cm，否則不算上挺 |

**分期**：第一拉＝`tLiftoff→tKnee1`；過渡＝`tKnee1→tKnee2`；第二拉＝`tKnee2→tPV`；翻腕下蹲＝`tPV→tCatch`（其中 `tPV→tPeak` 槓鈴仍上升）；站起＝`tCatch→tStand`。挺舉的上挺：預蹲＝`tDip0→tDipLow`；發力＝`tDipLow→tPV2`；下蹲接槓＝`tPV2→tCatch2`；站起＝`tCatch2→tStand2`。

**膝蓋看不清楚時不硬切**：`tLiftoff→tPV` 之間，靠鏡頭那一側髖膝踝可見度 ≥ 0.5 的影格 < 70%（常被槓片擋住），或找不到符合條件的 `tKnee1`／`tKnee2` → 不輸出第一拉／過渡／第二拉，改成一段「提拉」（`tLiftoff→tPV`），指標表對應欄位顯示「—」並說明原因。**不用槓鈴高度去猜膝蓋的時刻。**

#### 指標

| 指標 | 定義 | 單位 |
|---|---|---|
| 各期時間 | 相鄰事件的時間差 | s |
| 峰值速度 `PV`（挺舉另有 `PV2`） | `vy(tPV)` | m/s |
| 第一拉平均速度、第一拉結束時速度 | `(y(tKnee1) − y(tLiftoff)) ÷ 時間`；`vy(tKnee1)` | m/s |
| 過渡期速度下降 `transDip` | `1 − min(vy[tKnee1..tKnee2]) ÷ vy(tKnee1)`；速度沒有下降記 0 | % |
| 最高點高度 `hMax` | `y(tPeak)`；同時給占身高的比例 | m、% |
| 槓鈴下落距離 `drop` | `y(tPeak) − y(tCatch)` | cm |
| 接槓時槓鈴高度 | `y(tCatch)` | m |
| 接槓深度 | `tCatch ± 0.15 秒` 內：大腿角最小值 `thighCatch`（沿用深蹲的定義，0°＝髖膝同高，負＝比平行更低）、髖高占站直髖高的比例 `hipCatchPct` | °、% |
| 路徑：最靠身體 `dxBack` | `tLiftoff→tPV` 之間 `xf` 的最小值（負＝往選手靠） | cm |
| 路徑：最往前 `dxFwd` | `tKnee2→tPeak` 之間 `xf` 的最大值 − `dxBack` 的位置 | cm |
| 路徑：接槓位置 `dxCatch` | `xf(tCatch)`（相對離地點的鉛直線） | cm，正＝往前 |
| 路徑：回勾量 `dxLoop` | `dxFwd` 的位置 − `xf(tCatch)` | cm |
| 起槓姿勢 | `tLiftoff` 前 0.1 秒的髖角、膝角、軀幹角、槓鈴相對足中 | °、cm |
| 第二拉結束時的伸展 | `tPV ± 0.05 秒` 內髖角、膝角的最大值 | ° |
| 腳的移動 | 接槓後腳踝水平位置 − 起槓時腳踝水平位置（`× facing`） | cm，正＝往前跳 |

#### 判讀（門檻全部**暫定**；奧舉預設只列為「觀察」，通過第 9 節的門檻才升級成診斷卡）

| id | 條件 | 訊息重點 | 依據 |
|---|---|---|---|
| `ol_first_fwd` | 第一拉期間 `xf` 最大值 > +2 cm | 起槓後槓鈴先往前，離開身體 | 舉重教學與文獻（例如 Stone 等 1998、Gourgoulis 等 2000 對槓鈴軌跡的描述）都指出第一拉槓鈴應往選手靠；2 cm 取自追蹤雜訊的上界，待校正 |
| `ol_catch_fwd` | `dxCatch > +10 cm` 或 腳的移動 > +15 cm | 往前追槓、往前跳 | 同上；數字暫定 |
| `ol_loop_big` | `dxLoop > 20 cm` | 槓鈴甩得太遠再拉回來 | 暫定 |
| `ol_drop_big` | 抓舉 `drop > 25 cm`；上膊 `drop > 30 cm` | 拉得太高才下蹲，槓鈴掉下來才接到 | 暫定；實作者查證文獻的常見範圍後在本表補上出處，查不到就維持「觀察」 |
| `ol_early_arm` | `tPV` 之前 0.1 秒以前，肘角已比起槓時小 20° 以上（肘可見度 ≥ 0.6） | 提早彎手 | 暫定 |
| `ol_short_ext` | 第二拉結束時髖角 < 165° 或膝角 < 160° | 沒有完全伸展就下蹲 | 2D 角度的站直值約 165–175° |
| `ol_trans_stall` | `transDip > 25%` | 過膝後速度掉很多 | 暫定 |

介面與文件裡**不寫文獻出處與「菁英選手是多少」**，除非實作者實際查到並核對過原文；寫了就要在 `docs/lifts/TEST_REPORT.md` 附完整書目。

### 5.4 `res.lifts` 的資料模型

```js
res.lifts = [{
  index: 1, type: 'snatch' | 'cnj',
  events: { tLiftoff, tKnee1, tKnee2, tPV, tPeak, tCatch, tStand, /* cnj: */ tDip0, tDipLow, tPV2, tPeak2, tCatch2, tStand2 },   // 沒有的事件是 null
  phases: [{ id: 'pull1' | 'trans' | 'pull2' | 'pull' | 'turnover' | 'recover' | 'dip' | 'drive' | 'jerkCatch' | 'jerkRecover', name, t0, t1 }],
  metrics: { … 第 5.3 節 … },         // 算不出來的是 NaN，介面顯示「—」
  conf: 'high' | 'medium' | 'low',
  notes: ['knee_hidden', 'fps_low', …],
}];
```

CSV：每次試舉一列，欄位＝事件時間＋指標；檔頭照既有格式（`# exercise,snatch` …）。紀錄（`motionlab.history.v1`）對奧舉只存 `{ exercise, loadKg, pv, hMaxPct, drop, date }`，不進負荷速度圖。

---

## 6. 信心與拒絕規則

| 條件 | 處理 |
|---|---|
| 槓片追蹤率 < 60%（既有門檻） | `rep` 類動作：退回姿勢估計（既有行為）。**奧舉：不退回**（手腕當槓鈴在翻腕時不成立），直接說明並結束，不給數字 |
| 奧舉：`tLiftoff→tCatch` 之間追蹤率 < 90%，或其中「只靠外觀比對」的格 > 35% | 這次試舉 `conf = 'low'`，路徑的 cm 數字標「參考」；> 50% 追丟則這次試舉不輸出 |
| 奧舉：有效幀率 < 50 fps | `conf` 最高 `medium`；`PV` 旁標「可能偏低」；各期時間顯示到 0.01 秒但附 ±1 格；< 24 fps 不分析奧舉 |
| 拍攝角度 `view.level === 'poor'`（偏離側面太多）或槓片橢圓推估偏離 > 30° | 不給任何姿勢指標與路徑的前後判讀；垂直方向的速度照既有的橢圓修正給，並警告 |
| 鏡頭有移動 | 沿用既有規則；無法補償時，奧舉與硬舉的路徑判讀全部不給 |
| 判斷不出 `facing`（沒有姿勢） | 路徑只給絕對值，不給「往前／往後」的判讀 |
| 膝蓋看不清楚 | 5.3 的降級（不切第一拉／過渡） |
| 奧舉：找不到試舉（槓鈴沒有超過 0.55 × 身高） | 「沒有偵測到完整的試舉。請確認影片從槓鈴在地上開始、到舉起後站直。」 |
| 挺舉：只找到上膊、沒有上挺 | 照常輸出上膊，註明「沒有偵測到上挺」 |
| 臥推：手肘可見度不足 | 不顯示手肘角，其他照常 |
| 同一問題少於 2 下（`rep` 類） | 不列為主要問題（既有規則）。奧舉每次試舉獨立判讀，但只有 1 次試舉時所有判讀都標「只有一次，僅供參考」 |

`conf` 的訂法：`high`＝追蹤率 ≥ 95%、幀率 ≥ 50、角度 good、膝蓋可見；任一項不符降一級；兩項以上或上表標 low 的為 `low`。

---

## 7. 重用既有程式

| 需要 | 用什麼 |
|---|---|
| 讀影片、抽樣、找槓片、對位、追蹤 | `js/app/analyze.js`（`prepare`、`run`）、`js/core/plate.js`、`plate-init.js`、`ncc.js`（`createPlateTracker`）。奧舉的追蹤搜尋範圍：預設 `max(12 px, 0.45 × 半徑)`，60 fps、槓速 2.5 m/s、槓片半徑 40 px 時每格位移約 7 px，夠用；30 fps 時約 15 px，接近上限——`snatch.js`／`cnj.js` 的 `tracker.search` 設成 `0.8 × 半徑`，並在合成測試驗證（8.1） |
| 位移、速度、加速度 | `js/core/reps.js` 的 `buildKinematics`（奧舉的平滑窗用 `sgWindowFor(fps, 0.12)`，比深蹲的 0.25 秒短，避免把峰值削掉；窗長是 `buildKinematics` 的參數，沒有就加一個 `opts.spanSec`，預設值不變） |
| 每一下的切分 | `detectReps`、`summarizeSet` |
| 姿勢角度序列 | `pose-metrics.js` 的 `analyzeView`、`poseSeries`（加輸出肘角 `elbow`＝肩–肘–腕；新增欄位不影響既有呼叫）、`repPoseMetrics` 的 `barVsFoot` 算法 |
| 鏡頭移動 | `camera.js` |
| 圖表、回放、3D | `charts.js`（`pathChart` 加「依區段上色」的選項，預設行為不變）、`player.js`、`viewer3d.js` |
| 負荷速度 | `lvp.js`（硬舉、臥推照舊；奧舉不用） |
| 示範資料 | `demo.js` 的做法；各動作的合成資料放 `exercises/synth.js` |

---

## 8. 測試

### 8.1 單元測試（合成資料，有真值；`tests/unit/lifts-*.test.mjs`）

`synth.js` 產生：槓鈴軌跡（分段多項式，事件時間與峰值由參數指定）＋對應的簡化側面骨架（髖、膝、踝、肩、肘、腕依槓鈴位置反推，角度序列已知）。在 30／60／120 fps 取樣，位置加 σ = 0.5 px 的雜訊（槓片半徑 40 px）。

| 測試 | 通過條件 |
|---|---|
| 登記表與 L0 等價 | 4.3 |
| 硬舉 5 下（含一下中途停住再拉） | 下數正確（停住那下算 1 下並標 `dl_hitch`）；MV 誤差 ≤ 4%（≥ 30 fps）；`hipLead` 誤差 ≤ 0.05；起槓角度 ≤ 3°；`barDrift` ≤ 1.5 cm |
| 硬舉的每條規則 | 門檻上下各一組資料，只在該觸發時觸發；角度偏離時姿勢規則不評 |
| 臥推 5 下（含出槓、回槓的橫移） | 下數 5（橫移不算）；`pauseSec` 誤差 ≤ 1 格；`dxUp` ≤ 1.5 cm |
| 抓舉 1 次（PV 2.0 m/s、hMax 1.25 m、drop 15 cm、已知的 S 形路徑） | 60／120 fps：各事件 ≤ ±1 格；PV 誤差 ≤ 5%；hMax ≤ 1.5 cm；drop ≤ 2 cm；`dxBack`、`dxCatch` ≤ 1.5 cm。30 fps：事件 ≤ ±1 格、PV 誤差 ≤ 12% 且 `conf ≠ 'high'` |
| 挺舉 1 次 | 上膊與上挺各自的事件與指標同上；只有上膊的資料 → 註明沒有上挺 |
| 一支影片兩次抓舉 | 找到 2 次，互不影響 |
| 膝蓋不可見（把該側膝的可見度設 0.2） | 只輸出「提拉」一段，沒有 `tKnee1`／`tKnee2`，其他指標照常 |
| 追蹤缺口（最快的 0.1 秒設為追丟） | `conf = 'low'`；缺口超過 50% → 不輸出 |
| 高舉重物但不是奧舉（深蹲軌跡選成抓舉） | 「沒有偵測到完整的試舉」 |
| 追蹤器的快速移動 | 用 `tests/synth.mjs` 的畫面產生器畫一個以 2.5 m/s 上升的圓，30 與 60 fps 的追蹤率 ≥ 95% |

### 8.2 瀏覽器 e2e（`tools/e2e_lifts.cjs`）

- 每個動作的示範：結果頁該出現的卡片出現、不該出現的沒出現（奧舉沒有負荷速度卡；臥推沒有姿勢診斷卡）。
- 合成影片（擴充 `tests/make_video.mjs`：加硬舉與抓舉的畫面）走完「選檔 → 對位 → 分析 → 結果」，數字與合成真值的差在 8.1 的範圍內（30 fps 放寬到兩倍）。
- 400×860 與 1280×900 不橫向溢出；沒有 console 錯誤；CSV 下載的欄位正確。
- 舊設定相容：`localStorage` 裡有 `exercise: 'bench'` 的舊設定與舊紀錄，載入後選單選在臥推、負荷速度圖照樣畫得出來。
- 既有 `tools/e2e.cjs`（深蹲）、`e2e_jump.cjs`、`e2e_live.cjs` 照樣通過。

---

## 9. 公開影片驗證與上線分級

政策見 `docs/PLATFORM.md` 第 11 節（來源、不可繞過限制、只留數字）。

### 9.1 找什麼

| 動作 | 搜尋方向 | 預期的困難 |
|---|---|---|
| 硬舉 | Wikimedia Commons：`deadlift`、`Category:Deadlift`、`Category:Videos of powerlifting`、`Kreuzheben`；Internet Archive：`deadlift technique`；Hugging Face 資料集：`deadlift`、`powerlifting`、`fitness exercise video`、`workout video dataset` | 多數是斜角或正面；`TEST_REPORT.md` 4d 已有 2 支可用度不明的硬舉 |
| 臥推 | Commons：`bench press`、`Category:Bench press`、`Bankdrücken`；Internet Archive：`bench press`；Hugging Face 同上 | 立柱與保護者遮擋；比賽影片多從頭端或斜角拍 |
| 抓舉、挺舉 | Commons：`snatch weightlifting`、`clean and jerk`、`Category:Videos of weightlifting`、`Category:Olympic weightlifting`、`Gewichtheben`、`haltérophilie`、`舉重`；Internet Archive：`weightlifting training`、`snatch slow motion`；Hugging Face：`weightlifting`、`olympic lifting`、`barbell trajectory` | 比賽轉播幾乎都是正面或 45°，側面的多半是訓練影片；30 fps 居多。**側面、固定鏡頭、槓片全程入鏡**的可能只有幾支 |

每個動作至少試著找 10 支，記錄每支能不能用與原因。能用的條件：偏離正側面 ≤ 25°（目視＋程式的估計）、鏡頭固定、槓片全程可見。

### 9.2 真值怎麼來（人工逐格）

- 下數／試舉次數：目視。
- 事件時刻：用逐格播放標出離地、最高點、接槓（槓鈴停止下降）、鎖定的格號。膝蓋的兩個事件只在目視看得清楚的影片標。
- 峰值速度與行程：在離地、最高點等 4–6 個時刻，人工在畫面上點槓片圓心，用槓片直徑換算，得到粗略的位移與分段平均速度（不是峰值的真值，只能檢查「量級對不對」）。
- 角度：每支取 3 格（起槓、過膝、鎖定／接槓），人工量髖角與膝角。

### 9.3 門檻

| 分級 | 硬舉 | 臥推 | 抓舉、挺舉 |
|---|---|---|---|
| **完整上線**（數字＋診斷／判讀） | 合用影片 ≥ 5 支、共 ≥ 15 下；下數全對；追蹤率 ≥ 90% 的影片 ≥ 80%；起槓與鎖定時刻與人工標註相差 ≤ 2 格的 ≥ 85%；人工量的髖／膝角與程式相差的平均 ≤ 8°；分段平均速度與人工相差 ≤ 10% | v1 最高就是「只給數字」（5.2） | 合用影片 ≥ 5 支、共 ≥ 8 次試舉，其中 ≥ 3 支 ≥ 50 fps；試舉次數全對；`tLiftoff`、`tPeak`、`tCatch` 與人工相差 ≤ 2 格的 ≥ 85%；`hMax` 與人工點的相差 ≤ 4 cm；膝蓋看得清楚的影片中 `tKnee1`、`tKnee2` 相差 ≤ 3 格的 ≥ 70% |
| **只給數字** | 下數全對、追蹤達標，但角度或時刻未達標；或合用影片 3–4 支 | 合用影片 ≥ 3 支、共 ≥ 10 下；下數最多差 1（只允許在出槓／回槓）；追蹤率 ≥ 85% 的影片 ≥ 70% | 試舉次數全對、`tLiftoff`／`tPeak`／`tCatch` 達標，但膝蓋事件或影片數未達標：顯示分期時間、速度、路徑數字，判讀全部降為不顯示；膝蓋事件未達標則一律只輸出「提拉」 |
| **不上線** | 下數錯誤的影片 > 20%，或追蹤達標的影片 < 50%，或合用影片 < 3 支 | 同左 | 追蹤在最快段經常追丟（達標影片 < 50%），或合用影片 < 3 支：選單不出現這兩個動作，報告寫明原因 |

「不上線」的動作：`硬舉`、`臥推`退回現狀（只有速度）；`抓舉`、`挺舉`不出現在選單（模組與測試留著）。結果寫進 `docs/lifts/TEST_REPORT.md`。

---

## 10. 里程碑

| | 內容 | 完成條件 |
|---|---|---|
| **L0** | 每個動作一個模組（第 4 節） | 4.3 |
| **L1** | 硬舉：指標、診斷、合成資料、結果頁、示範 | 8.1 的硬舉測試、8.2 的硬舉項目 |
| **L2** | 臥推：指標、觀察、合成資料、結果頁 | 8.1、8.2 的臥推項目 |
| **L3** | `olympic.js`＋抓舉：事件、分期、指標、分期卡片、路徑與速度圖、示範 | 8.1 的抓舉測試、8.2 |
| **L4** | 挺舉（上膊＋上挺） | 8.1 的挺舉測試、8.2 |
| **L5** | 公開影片驗證，依 9.3 分級，調整選單文字與顯示；寫 `docs/lifts/TEST_REPORT.md` | 報告完成；分級結果反映在介面 |
| **L6** | 審查與修正第一輪：對照本規格逐條檢查；特別檢查拒絕規則有沒有真的擋住、暫定門檻有沒有標示、舊紀錄相容 | 問題列在 `docs/lifts/NOTES.md` 並修完 |
| **L7** | 審查與修正第二輪：重跑全部測試與公開影片；400 px 版面；文字用語 | 同上 |

順序固定：L0 → L1 → L2 → L3 → L4。L1 與 L2 可以對調；L3 之前一定要先完成 L0。

---

## 11. 還需要使用者決定的事

1. 奧舉的判讀門檻要不要請舉重教練看過再顯示（預設：沒通過 9.3 就不顯示判讀）。
2. 使用者手上若有**自己拍、可授權**的側面奧舉或硬舉影片（最好同時有線性位置傳感器或已知的槓速），可以直接取代公開影片當驗證資料，結果會可信得多。

---

## 12. 實作紀錄（L0–L7）與規格不同的地方

這一節是實作後寫的；和前面各節衝突時以這一節為準。

### 12.1 實際的檔案

| 類別 | 檔案 |
|---|---|
| 動作模組 | `js/core/exercises/index.js`（`MODULES`＝完整實作、`EXERCISES`＝套上線分級後介面與 `computeResults` 用的、`getExercise`、`EXERCISE_IDS`、`menuOptions`、`JUMP_ID`、`legacyOf`）、`squat.js`、`bench.js`、`deadlift.js`、`snatch.js`、`cnj.js`、`other.js`、`olympic.js`（抓舉與挺舉共用的事件、分期、指標、判讀與模組工廠）、`common.js`（共用小工具、「只有速度」的診斷、拍攝指引）、`synth.js`（合成資料） |
| 核心改動 | `session.js`（查表、奧舉分支、`computeResults(raw, { module })`）、`lvp.js`（`V1RM_DEFAULT` 由模組產生）、`plate-init.js`（`barAnchor` 查表，簽名不變）、`reps.js`（`detectReps` 多兩個選用參數 `mergeHitch`、`maxDxRatio`，不給就和以前一樣） |
| 介面 | `js/app/lift-main.js`（選單、拍攝指引、相撲站姿勾選、`lift-extra` 容器、依 `capabilities` 顯示）、`js/app/lift-olympic.js`（分期卡片、依分期上色的路徑、速度圖、紀錄）、`js/app/lift-cards.js`（硬舉指標卡、臥推停頓與節奏卡）、`js/app/analyze.js`（`JUMP_ID`、奧舉最多用 120 fps、模組的追蹤搜尋範圍、`sumo`）、`css/lift.css` |
| 測試 | `tests/unit/lifts-registry.test.mjs`、`lifts-deadlift.test.mjs`、`lifts-bench.test.mjs`、`lifts-olympic.test.mjs`、`lifts-tracker.test.mjs`、`lifts-baseline-util.mjs`；`tests/fixtures/lifts/squat_baseline.json`、`legacy_bench_deadlift.json`（重構前的輸出，合成資料） |
| e2e | `tools/e2e_lifts.cjs`（示範、相容、video 模式）、`tools/e2e_lifts_make_video.mjs`（合成影片）、`tools/e2e_lifts_real.cjs`（公開影片驗證用，只印數字） |

### 12.2 與規格的差異（含原因）

1. **`index.html` 不能改**（共用檔案）：選單的 `<option>` 由 `lift-main.js` 在建立時依 `menuOptions()` 重建（value 不變）；`#lift-extra` 容器、拍攝指引 `#lift-guide`、相撲站姿勾選 `#lift-sumo` 也由 `lift-main.js` 用 `h()` 插入。`css/lift.css` 由 `lift-main.js` 自己插入（重量訓練是 `preload` 的運動，平台不會替它載入樣式）。請求寫在 `docs/lifts/PLATFORM_REQUESTS.md`。
2. **`charts.js` 不改**（PLATFORM.md 5.2 把它列為共用）：奧舉的「依分期上色的路徑」在 `lift-olympic.js` 自己畫（樣式沿用 `.chart` 類別）；速度圖沿用 `lineChart`，分期用 `bands`、峰值用一條兩點的線。
3. **`poseSeries` 不改**：肘角與奧舉用的較短平滑（0.08 秒）在 `common.js` 的 `fastPoseSeries` 另算。原因：`poseSeries` 的 0.22 秒平滑會把 0.1–0.2 秒的過渡期抹平。
4. **`buildKinematics` 的平滑窗**：本來就有 `smoothSec` 參數，不用新增 `spanSec`。奧舉用 0.12 秒；另外在 `olympic.js` 從平滑後的位置再算兩份速度：0.25 秒窗的 `vyS`（判斷「靜止」：站起、地面、預蹲停頓）與再平均 0.04 秒的 `vyP`（峰值速度）。原因：σ 0.5 px 的雜訊下，0.12 秒窗的速度雜訊約 0.1 m/s，比「|vy| < 0.05」的門檻還大。
5. **事件時刻的修正**（平滑會把「突然起動、突然停住」的時刻抹開）：
   - 奧舉離地：離開基準 0.5–4 cm 這段，√(y − 基準) 對時間擬合直線、外推到 0（等加速度假設）。
   - 接槓：下降最快之後、速度還低於 30% 的那段擬合直線（等減速）外推到 0；**槓鈴幾乎沒有往下掉**（借力式接槓）時，改用「最高點之後速度持續 0.1 秒在 ±0.05 m/s 內的第一刻」（公開影片的高翻幾乎不下落，原本的規則會整次試舉不輸出）。
   - 硬舉：`detectReps` 的起訖點在「離地就有加速度」時偏早（合成資料平均速度偏低，60 fps 最多 −37%），但在 min-jerk 那種慢慢起步時反而準。硬舉模組另外算一份「第一次高於起點 2 cm 的那一格以等加速度往回推」的起訖點（`tStartRefined`、`tEndRefined`、`mvRefined`，CSV 另列），**不取代** `mv`、`duration`、`mpv`、`tStart`、`tEnd`。原因（第 1 輪審查 F1、F2）：兩種定義相差 3–20%（每一下不同），換定義會讓舊的負荷–速度紀錄和新的混在同一條線上；修正後的定義在 min-jerk 剖面上偏高約 10%，真實槓速剖面又還沒驗證。數字見 `docs/lifts/TEST_REPORT.md` 第 1 節。中途停住又再拉的那一下也照舊版（只算停住之後那一段），合併兩段只拿來標「中途停頓」，整下的數字另存（第 2 輪審查 R2-1）。
   - 臥推胸口停頓：規格的「|vy| < 0.03 的連續時間」在 0.25 秒平滑下會短 0.05–0.1 秒，雜訊也會把它切斷。改成：從原始軌跡重算 0.1 秒窗的位置與速度，下放最後 2 cm 以等減速外推到停住、推起最初 2 cm 以等加速外推到起動，兩者之間的時間。
6. **合成資料上的容許誤差**（8.1 寫的是 ±1 格；σ 0.5 px、槓片半徑 40 px 的雜訊下做不到）：奧舉離地、最高點、接槓 60 fps ±2 格、120 fps ±3 格（25 ms）、30 fps ±2 格；`tPV` ±0.03 秒（峰值附近速度很平，位置本來就不確定）；膝蓋事件同上。臥推停頓 ±0.07 秒（規格 ±1 格）。PV、hMax、drop、路徑、硬舉的各項照規格。
7. **追蹤缺口**：除了第 6 節的「< 90% 或只靠外觀比對 > 35% → low」，加一條：**最快的一段（第二拉到最高點）有 > 0.05 秒追丟 → low**。原因：8.1 的「最快的 0.1 秒追丟 → conf = low」在 1.6 秒的試舉裡只占 6%，照原規則只會降到 medium；而峰值速度正是在那一段內插出來的。
8. **最高點高度**：`hMax` 照規格是升高（相對離地點）；介面和紀錄的「占身高的比例」用「槓鈴中心離地高度 ＝ hMax ＋ 槓片半徑」÷ 身高（槓片放在地上時槓鈴中心離地就是半徑），比較有意義。
9. **試舉的地面基準**：用「靜止、在最低 10 cm 內」的格的中位數；每次試舉另用離地前 1 秒內靜止的格當局部基準。
10. **站起（tStand）**：有姿勢時「靜止 0.3 秒＋膝角 ≥ 160°＋槓鈴比接槓時高」；沒有姿勢時「靜止 0.3 秒＋槓鈴比接槓時高 10 cm 以上」（避免把蹲在最低點的停頓當成站起；挺舉的上膊架槓也能找到）。
11. **上線分級的實作**：每個模組有 `release: 'full' | 'numbers' | 'off'`。rep 類 `off` → `legacyOf`：退回重構前的行為（只有速度，選單寫「（只有速度）」，單元測試確認和重構前逐位相同；臥推保留自己的合成示範）；rep 類 `numbers` → 需要模組提供 `numbersDiagnose`（沒有就報錯）：姿勢判讀不給、只留速度規則，**拒絕規則照樣跑**（`gatesOf`：看不清楚、角度偏、鏡頭在動、相撲站姿），對應的數字在卡片與 CSV 拿掉（`shownPose`）；奧舉 `off` → 不出現在選單，`numbers` 的奧舉判讀全部不顯示。完整實作仍在 `MODULES`，單元測試用 `computeResults(raw, { module })` 直接測；`lifts-registry.test.mjs` 把這一版的分級寫死。
12. **CSV 欄名**：臥推的胸口停頓叫 `chest_pause_s`（`pause_s` 已經是既有的離心停頓欄）。奧舉的 CSV 取代每一下的列：每次試舉一列。
13. **`capabilities` 多兩個**：`extraCard`（`'deadlift' | 'bench' | null`）、`sumo`；深蹲的姿勢表叫 `poseTable: 'depth'`（避免和規格的 grep 檢查撞名）。
14. **公開影片**：結果與分級見 `docs/lifts/TEST_REPORT.md`。
