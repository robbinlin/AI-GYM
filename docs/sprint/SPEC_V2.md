# 短跑 v2（起跑與加速、飛行區、途中跑）— 規格書

狀態：規劃完成，待實作（分支 `feature/sprint-v2`，從 main 開）。**只有規格，沒有程式。**
讀者：整合者（P0）、四位工程師（P1–P4）、兩輪審查者、負責核對文獻的人。
基礎文件：`docs/sprint/SPEC.md`（v1，仍然有效；本文件只寫新增與改動，衝突時以本文件為準）、`docs/sprint/TEST_REPORT.md`、`docs/PLATFORM.md`、`docs/SPORTS_SCIENCE_SPEC.md` 0.3–0.4（量測／估計 ±／隱藏、誤差傳遞、用語）。
實作時發現規格有錯或做不到，**改這份文件並寫明原因**，不要默默偏離；第 11.2 節的數字門檻只能記成「沒達到」，不能改。

| 平台登記 | |
|---|---|
| id | 沿用 `sprint` |
| 名稱 | `短跑`（原「短跑起跑」；v2 不只起跑） |
| 群組／排序 | track／10 |
| 用到的共用能力 | pose、points、history、viewer3d（`figure3d`）、share（`summary-card`）；audio 這一版不用 |
| 程式前綴 | `js/sports/sprint/`、`js/app/sprint-*.js`、`css/sprint.css`、`tests/unit/sprint*.test.mjs`、`tools/e2e_sprint*.cjs`、`docs/sprint/` |
| manifest `status` | **維持 `planned`**（第 11.5 節） |

---

## 1. 目標與界線

對照對象是 SprintLab（MIT，© 2025 Hadid；桌機 Electron＋Python，GPU 上跑 RTMPose）。它功能很多，但沒有公開任何效度資料，數字沒有誤差範圍，文件裡有訓練處方與「常模」。v2 的定位：

| 我們要做得比較好的 | 做法 |
|---|---|
| 手機瀏覽器直接用、不安裝、影片不上傳 | 沿用平台；400 px 寬為準 |
| **每一個數字都有算出來的 ±** | 第 5 節的誤差模型，全部經 `js/sports/shared/estimate.js` 的 `propagate`／`est`；不寫死百分比 |
| **量不準就不顯示** | 閘門依幀率、比例尺品質、樣本數、姿勢來源四件事決定（5.3）；± 超過上限時顯示原因而不是數字 |
| 不把估計說成量測、不給處方 | 沒有好壞判讀、沒有訓練建議、沒有「常模」目標；合理性檢查只用來抓設定錯誤（第 8 節） |
| 把「跑者不在標記那個平面上」算進去 | SprintLab 用「點在腳的路徑上」迴避；我們另外把殘餘的平面誤差算進每一個長度與速度的 ±（4.3） |
| ± 本身要被檢查 | 合成資料上檢查 ± 的涵蓋率（11.2 T-COV），SprintLab 沒有對應的東西 |
| 和既有功能接起來 | 兩支影片對照、成長歷史、總結卡、3D 人形、自動定格（第 9 節） |

**比不上、也不假裝比得上的：**

1. **姿勢準確度。** 我們用瀏覽器裡的 MediaPipe Pose（BlazePose）；GPU 上的 RTMPose-X 在腳部、快速擺動的肢體、畫面裡很小的人身上都比較準。另一個研究正在量小型 RTMPose 能不能用 onnxruntime-web 在瀏覽器裡跑；**v2 不依賴它**，只把姿勢來源做成可抽換（第 3 節）。
2. **處理速度與片長。** 手機上每格約 0.1–0.3 秒，240 fps 的 3 秒影片要一到數分鐘；片長上限維持真實時間 12 秒。
3. **看得到的距離。** 固定的單一手機看不到 25 m 以上的加速段，所以由影片推力—速度曲線這件事 v2 不顯示（第 7 節）。SprintLab 也有同樣的限制，只是沒有說。
4. SprintLab 有而我們**不做**的：診斷矩陣與訓練處方、把反應時間加進成績的開關、標記與身高比例尺的加權融合（我們只交叉檢查，不混合）、二次多項式的鏡頭校正（透視的正確模型是投影變換，4.2）、大腿角速度／剪刀角／前側比例（對撞地瞬間的角度再微分，雜訊太大，隱藏）、由騰空÷觸地換算的垂直力（`SPORTS_SCIENCE_SPEC` 0.4 不做力）。

---

## 2. 三種模式

模式代碼：`start`、`flyzone`、`pass`。v1 的 `'fly'`（途中的幾步）就是 v2 的 `pass`。**v1 的 `analyzeSprint` 不改**（它的 `mode` 仍然是 `'start'`／`'fly'`）：對應由 `session-v2.js` 做（`pass`、`flyzone` 都以 `'fly'` 呼叫 v1），紀錄的遷移把舊值 `'fly'` 讀成 `pass`（v1 沒有上線過，不會有使用者的舊紀錄，遷移只為了測試資料）。

| | `start` 起跑與加速（v1 已有） | `flyzone` 飛行區計時（新） | `pass` 途中跑（v1 的途中模式，放寬） |
|---|---|---|---|
| 量什麼 | 起跑事件、前 3–6 步、0→標記的分段 | 通過兩個標記的時間與平均速度、區內的步 | 畫面內任取的 3–6 步、畫面內的平均速度 |
| 影片內容 | 從預備不動開始，到跑出畫面 | 助跑後等速通過；兩個標記都在畫面內、各留 ≥ 1 m | 任何速度通過畫面 |
| 鏡頭 | 固定、正側面、高約 1 m；離跑道 6–10 m | 固定、正側面；距離 `D ≥ (區長 + 2) ÷ 1.27`（1 倍鏡頭水平視角約 65°）：5 m 區 5.5 m、10 m 區 9.5 m、20 m 區 17.5 m | 同 `start` |
| 分析解析度 | 長邊 1280（v1） | 長邊 1920；跑者 < 160 像素警告、< 100 拒絕（v1 規則）。20 m 區只有 4K 原檔才夠大，介面預設 10 m | 長邊 1280 |
| 幀率 | 任何 ≥ 24；觸地時間要 ≥ 100 | 任何 ≥ 24 都給區間時間（± 隨幀率變大）；觸地時間要 ≥ 100 | 同 `start` |
| 比例尺 | 標記（≥ 2，建議 3：0／2.5／5 m）或身高換算 | **一定要兩個實體標記**（區的兩端）；身高換算不能用（沒有實體的起訖點） | 標記或身高換算 |
| 沒有比例尺時 | 只有時間類 | 拒絕這個模式，改用 `pass` | 只有時間類 |

「有效幀率」一律指**分析時每真實秒取樣的格數**（`runPosePass` 的 `fps`），不是拍攝時的設定。

`flyzone` 的結果不叫「最高速度」，名稱固定是「飛行區平均速度」。區內速度還在上升（區尾 − 區頭 > 0.3 m/s 且超過兩者的 ±）時加一句「跑者在區內還在加速，這個數字會比他能跑到的速度低」。

---

## 3. 姿勢來源（可抽換，不依賴 RTMPose）

- 所有純計算只吃一種格式：v1 的影格 `{ t, tv, lm: 33×[x, y, z, vis] | null, world }`（MediaPipe 的 33 點編號）。
- `js/sports/sprint/pose-source.js`（純計算）：`normalizePose(frames, meta) → { frames, meta: { source, model, hasFeet, hasWorld } }`。內建三個轉接：`mediapipe`（原樣）、`halpe26`（腳跟→29／30、大腳趾→31／32，其餘對應到 33 點，沒有的點可見度 0）、`coco17`（沒有腳點：`hasFeet = false`）。
- `hasFeet = false` → 不做觸地偵測，只給質心速度與軀幹角；`hasWorld = false` → 不顯示 3D 人形。
- `js/app/sprint-pose.js`：`PROVIDERS = { mediapipe: () => runPosePass(...) }`。之後加 RTMPose 是「加一個 provider＋用既有轉接」，不動純計算。
- **閘門依姿勢來源分開**：`GATES[source]`。某個來源沒有跑過第 11.4 節的真實影片門檻，它的所有項目一律 `hidden`，不能沿用別的來源的證據。
- 誤差模型不認模型名稱，只認**這支影片量到的關節點雜訊**：`σ_kp`＝支撐腳在觸地期間的位置殘差（腳應該不動；v1 `detectContacts` 的 `noise` 是腳的高度對平滑值的殘差，可以當起點，v2 改成只取觸地期間、水平與垂直都算），所以換來源時 ± 會自己跟著變。

---

## 4. 校正（`js/sports/sprint/calib.js`，包住 v1 的 `ground.js`，不改它）

### 4.1 比例尺來源與標記的三種放法

| `calib.kind` | 來源 |
|---|---|
| `markers` | 使用者量過距離的標記（v1） |
| `preset` | 跑道上的標準畫線（4.4），其餘同 `markers` |
| `height` | 身高換算，沒有標記（4.5） |
| `none` | 都沒有：只有時間類 |

每個標記要選放法（預設 a）：

| 放法 | 使用者做什麼 | 程式做什麼 | 側向不確定 `σ_Δz` |
|---|---|---|---|
| (a) 在跑者腳踩的線上 | 膠帶貼在道中央，點貼地點 | 直接用 | 0.15 m |
| (b) 橫跨跑道的線（起跑線、終點線、接力區線、橫貼的膠帶） | 點線的近端與遠端 | 姿勢分析前取中點；找到觸地後改取**這條線和腳的著地連線的交點**，重解一次比例尺 | 0.10 m |
| (c) 在分道線上（角錐） | 點貼地點，選「靠鏡頭／遠離鏡頭」，偏移預設 0.61 m | 平面修正（4.3），需要鏡頭距離 `D` | 0.20 m |

### 4.2 沿地面線的座標、傾斜與偏轉

- **軸**：通過標記的最小平方直線，單位向量 `e`。畫面上任一點 `P` 的沿線座標 `u = (P − P0)·e`，`calib.toM(x, y) = m(u)`。腳在地面線上時 `u` 只和 `x` 有關，所以提供 `toMeters(x) = toM(x, groundY(x))` 給 v1 用；髖與質心一律用 `toM(x, y)`（鏡頭沒放平時 v1 用 `toMeters(x)` 算髖會偏幾公分）。
- 地面線傾斜 > 6°：沿用 v1 的警告與降級。
- **2 個標記**：`m(u)` 是直線，鏡頭左右偏轉 `ψ` 無法由標記得知。局部比例尺的誤差是 `2·|tan θ(x)|·σ_ψ`（`tan θ = (x − W/2) ÷ f`，`f = (W/2) ÷ tan 32.5°`；由 v1 的 `cos²θ ÷ cos²(θ+ψ)` 對 `ψ` 微分得到）。`σ_ψ` 預設 3°；畫面邊緣（θ ≈ 25°）約 5 %，中央為 0。
- **3 個以上**：v1 的一維投影變換 `m = (a·u + b) ÷ (c·u + 1)`，連同 v1 的隱含偏轉檢查（> 15° 拒絕、> 4° 要確認、> 10° 且沒有身高 → 信心低）原樣保留；`σ_persp = 0`（4 個以上用殘差估）。
- **體型梯度（只當檢查，不修正）**：跑者沿一條和畫面平面夾 `ψ` 的直線跑時，`1/深度` 對畫面 `x` 是直線，所以大腿＋小腿的像素長度 `S(x)` 對 `x` 的斜率給出 `tan ψ = −斜率 × f ÷ S̄`。`markers`／`preset` 模式下它只用來 (i) 和標記隱含的偏轉對不上時警告、(ii) 2 個標記時 `σ_ψ = max(3°, |估計值|, 標準誤)`：只能把 ± 變大，不能變小（第一輪審查第 14 項）。**真實影片驗證前不用它改任何數字**（SprintLab 直接拿它修正；我們沒有證據）。
- **鏡頭變形**：不修正。首頁寫「不要用 0.5× 超廣角」；使用者勾選「用了超廣角」→ 不給長度與速度。4 個以上標記的殘差 > 5 cm 沿用 v1 的拒絕。

### 4.3 平面誤差（跑者不在標記那個平面上）

跑者比標記平面靠鏡頭 `Δz` 時，畫面上換算出來的長度要乘 `(D − Δz) ÷ D`（Sih et al. 2001 的出平面修正）。

- 放法 (c)：用這個式子修正，`Δz` 是使用者選的偏移。
- 所有放法都把殘餘的不確定算進比例尺：`σ_plane = √(σ_Δz² + (Δz·σ_D/D)²) ÷ D`。
- `D` 的來源（依序）：使用者填的（步測，`σ_D/D = 10 %`）→ 兩條放法 (b) 的橫線（每條線兩端在畫面上的水平差換成公尺 ÷ 線長＝`tan θ_i`，線長預設是分道寬 1.22 m、可改；`D = 兩線距離 ÷ (tan θ_1 − tan θ_2)`；`σ` 由點選誤差 2 像素傳遞）→ 由比例尺與視角假設 `D ≈ f × 公尺每像素`（視角 50–80°，`σ_D/D = 20 %`）。
- 身高換算沒有這一項（比例尺就是在跑者自己的平面上量的）。有標記又有身高時，兩者的比值是平面誤差的獨立檢查（v1 的身高合理性檢查 0.85–1.0，原樣保留）。

### 4.4 跑道預設

預設只提供**距離**與放法，點還是使用者點。全部是橫跨跑道的線或線上的記號：

| 預設 | 距離 | 放法 |
|---|---|---|
| 110 m 欄起跑線 ↔ 100 m 起跑線 | 10.00 m | (b) |
| 女子 100 m 欄：起跑線→第一欄、欄間 | 13.00 m、8.50 m | 欄架記號在分道線上：兩側都點＝(b)，只點一側＝(c) |
| 男子 110 m 欄：起跑線→第一欄、欄間 | 13.72 m、9.14 m | 同上 |
| 4×100 m 接力區 | 30.00 m | (b) |
| 自訂 | 使用者填 | 使用者選 |

**只在測試入口提供**（第一輪審查第 11 項）。距離取自世界田徑規則（條號**待核對**）。預設的距離不確定度取 0.02 m；介面寫「只適用標準 400 m 跑道；學校操場的畫線可能不準」。分道寬 1.22 m 垂直於跑的方向，不拿來當比例尺。

### 4.5 身高換算（沒有標記）

- 每格量 `S = 大腿（髖→膝）＋小腿（膝→踝）`（左右平均）`＋ 軀幹（兩髖中點→兩肩中點）`，只用可見度 ≥ 0.5 的點。出平面的節段只會變短，所以沿 `x` 分成 8 段、每段取第 85 百分位，再對 `x` 做穩健直線 `S_fit(x)`（梯度不顯著時用常數）。
- `公尺每像素(x) = K × 身高 ÷ S_fit(x)`。`K` 暫定 **0.77**（Drillis & Contini 的節段比例加總約 0.77–0.78；de Leva 1996 的男女節段長度換算約 0.75–0.79。**數值待核對**，而且 MediaPipe 的髖、肩點不等於關節中心，真正的 `K` 要在 11.4 的 H 項用真實影片量）。
- 地面線：沒有標記，用低速的腳點做穩健直線（4.6）；原點取影片裡第一次著地的位置（`start` 模式取前腳靜止時的腳尖）。
- 不確定度（平方和）：`K` 的個人差異 5 %、關節點相對關節中心的偏差 4 %、身高輸入 1 cm、`S_fit` 的擬合標準誤（下限 2 %）。合計約 **±7–8 %，以算出來的為準；11.4 的 H 項通過前不得小於 7 %**。這是每一個長度與速度的 ± 的主要來源（標記模式約 2 %）。
- 結果頁固定顯示說明 C3。

### 4.6 沒有標記時的地面線

v1 沒有標記時用「兩腳最低點第 95 百分位的水平線」，鏡頭沒放平就會錯。`calib.js` 另外提供穩健斜線：取腳的水平速度 < 0.25 × 髖速的腳點，做 8 次反覆加權最小平方（在線上方的點權重降低，Huber 門檻 0.01 H）；水平分布 < 20 % 畫面寬時退回水平線。只在 `height`／`none` 且走 v2 入口時使用；**v1 的 `analyzeSprint` 不給 `opts.ground` 時行為不變**。

### 4.7 什麼時候拒絕（不給長度、速度、分段；時間類照給）

| 條件 | 處理 |
|---|---|
| v1 的所有條件（標記太近、殘差 > 5 cm、隱含偏轉 > 15°、鏡頭移動、身高檢查不過…） | 原樣 |
| **比例尺的相對誤差 `σ_scale` > 10 %**（任何來源，取所有著地點位置的最大值） | 不給任何長度與速度：「比例尺估不準（±N %）」並列出最大的一項 |
| 放法 (c) 沒有 `D` 可用，或 `Δz ÷ D > 15 %` | 不給 |
| 使用者勾選超廣角 | 不給 |
| `height`：沒填身高；跑者 < 160 像素；有效影格 < 30 或涵蓋不到跑過距離的 40 %；`S_fit` 兩端相差 > 20 %；殘差的離散 > 6 % | 不給，說明是哪一條 |
| `flyzone`：少於兩個標記；任一標記離畫面邊緣 < 5 % 畫面寬；質心沒有通過兩個標記 | 拒絕這個模式，建議改用 `pass` |

---

## 5. 誤差模型與閘門

### 5.1 輸入的不確定度（`js/sports/sprint/uncert.js`；全部「暫定」，寫在 `DEFAULTS`）

| 符號 | 意思 | 值 |
|---|---|---|
| `σ_q` | 一個事件時刻的量化誤差（已做格間內插） | `0.5 ÷ fps` |
| `b_TD`、`b_TO` | 著地、離地判定的**形狀偏差**，整支影片所有步共用同一個（不是每步獨立） | 標準差 0.005、0.004 秒（`TEST_REPORT` 第 6 節 `landingCurv = 0.5` 的平均偏差；真實影片驗證後換成量到的） |
| `σ_foot` | 著地位置（觸地期間腳尖的中位數） | `max(觸地期間的離散 ÷ √格數, 0.03 m)`（原本 0.01；理由見實作紀錄） |
| `σ_kp` | 關節點雜訊 | 這支影片支撐腳的殘差（第 3 節） |
| `σ_scale(x)` | 比例尺的相對誤差 | `√(標記² + 平面² + 透視²)` 或身高換算（4.5）；標記項＝點選 2 像素 × √2 ÷ 像素跨距 ⊕ 皮尺 1 cm ÷ 跨距 |
| `σ_com` | 質心水平位置的系統誤差 | 0.03 m ⊕ 男女兩組係數算出的差 |
| `σ_v0` | 瞬時質心速度的下限 | 0.25 m/s（Needham et al. 2021：多機位無標記、Kalman 平滑後 ±0.26 m/s；單一手機沒有資料，只會更差） |
| `σ_seg`、`σ_joint` | 節段角、關節角的模型偏差下限 | 3°、5°（Van Hooren et al. 2023 的量級；暫定） |

### 5.2 誤差傳遞的規則

1. **一律以事件時刻為獨立輸入**：例如觸地時間 `f = (to + b_TO) − (td + b_TD)`，輸入是 `td`、`to`（各 `σ_q`）與 `b_TD`、`b_TO`。不可以拿「觸地時間」「騰空時間」當獨立輸入去算比值：兩者共用離地時刻，誤差方向相反。步的時間（著地到著地）裡 `b_TD` 互相抵消，所以比觸地時間準。
2. 長度類一律含 `L × σ_scale` 與兩端的 `σ_foot`；速度類再加時間項。
3. 全部呼叫 `propagate(fn, inputs)`；介面與 CSV 的 ± 是 1 個標準差。
4. 差值類的指標（值可以接近 0）不用「誤差 ÷ 數值」，改用絕對上限：著地距離 ± ≤ 0.08 m、角度 ± ≤ 8°、兩腳差 ± ≤ 5 個百分點才顯示（`est` 的 `maxRel` 設成無限大，另外比絕對值）。其他指標沿用 `MAX_REL = 30 %`。

### 5.3 閘門（`js/sports/sprint/gates.js`）

- `GATES[source][key] = 'measure' | 'estimate' | 'hidden'`。**上線分級的規則只寫在這裡（11.5 指到這裡）：一項要離開 `hidden`，必須通過 11.4 對應的真實影片項目。合成資料不能讓任何一項離開 `hidden`。** 目前沒有合用的真實影片，所以 `GATES.mediapipe` 全部是 `hidden`（包含「標記之間的時間」），上線分級一個數字都沒有（9.1）。把一項打開是一次獨立的提交，訊息指向 `TEST_REPORT` 的真實影片證據。
- 合成資料的涵蓋率只決定**候選**（`gates.js` 的 `CANDIDATES`）：± 的 2σ 涵蓋率在每一格（模式 × 幀率、所有非理想形狀一起開，以及最極端的著地減速）都 ≥ 90 % 的項目，連同它還要通過 11.4 的哪一項。候選表只是紀錄，閘門不讀它。
- `GATES_VALIDATED` 是第 6 節表裡「通過 11.4 之後」的等級，只給測試入口 `tier: 'full'` 用（等同 v1 的 `TIER_FULL`）。
- 單步與全段平均各有自己的鍵（`stepTime`／`stepTimeMean` 等，`MEAN_KEY`）：兩者的誤差模型不同，證據也分開。
- `levelFor(key, ctx)`＝閘門表、幀率分級、比例尺來源、樣本數四者取最嚴格的。
- 幀率分級（容許 0.5 fps，119.88 算 120）：≥ 200／100–199／50–99／24–49／< 24 拒絕。
- 樣本數：平均值要 ≥ 3 步；兩腳差要每隻腳 ≥ 3 次著地；速度曲線要 ≥ 0.5 秒連續的有效質心；力—速度見第 7 節。
- 不顯示的數字**在結果物件裡就拿掉**（v1 第一輪審查第 1 項的規則），不只是畫面不畫。**說明文字也算**：v1 的說明一律經過 `texts.js`。唯一的例外是 `base` 的數值欄位（要和 v1 逐位相同，介面與輸出都不讀）。

---

## 6. 指標

表中等級是**通過 11.4 的真實影片門檻之後**的等級，四欄依序是有效幀率 ≥ 200｜100–199｜50–99｜24–49；「量」＝量測（仍附 ±）、「估」＝估計 ±、「隱」＝隱藏、「均」＝只給全段平均（估計 ±）。誤差是照拍攝指引拍、標記放法 (a)／(b)、3 個標記時的預期值；身高換算時長度與速度類改成約 ±8 %。

### 6.1 時間類（不需要比例尺）

| 代碼 | 定義與公式 | 依據 | 預期誤差（1σ） | 等級 |
|---|---|---|---|---|
| `contact` 觸地時間 | `to_i − td_i`（v1 的偵測，不改） | 定義同 Hunter et al. 2004、Nagahara et al. 2014a；手機 240 fps 人工逐格的效度見 Balsalobre-Fernández et al. 2017（跑步機 2.8–5.6 m/s，不是短跑、也不是自動偵測） | 240 fps ±0.007 s；120 ±0.009；60 ±0.013；30 ±0.024（量化 ⊕ 形狀偏差 0.0064） | 量｜估｜均｜隱 |
| `flight` 騰空時間 | `td_{i+1} − to_i`；起跑前兩步可以是負的（兩腳同時在地上），照實顯示 | 同上 | 同 `contact` | 量｜估｜均｜隱 |
| `stepTime`、`freq` 步的時間、步頻 | `td_{i+1} − td_i`、其倒數；平均步頻＝`(n − 1) ÷ (td_n − td_1)` | Hunter et al. 2004 | 240 ±0.003 s；120 ±0.006；60 ±0.012（約 5 %）；30 ±0.024（約 10 %）。兩端是同一種事件，形狀偏差互相抵消 | 量｜量｜估｜均 |
| `duty` 支撐比例 | `(to_i − td_i) ÷ (td_{i+2} − td_i)`（同一隻腳兩次著地之間＝一個步幅） | 步態的標準描述量（Alexander 1989，**待核對**） | 240 約 ±7 %；120 約 ±9 % | 估｜估｜隱｜隱 |
| `fcRatio` 騰空÷觸地 | `(td_{i+1} − to_i) ÷ (to_i − td_i)`；騰空 < 0.02 s 不給 | 等速時垂直衝量守恆給出「觸地期平均垂直力 ≈ (1 + 比值) × 體重」（概念見 Weyand et al. 2000）。**我們不顯示力**，也不稱它 RSI（說明 C13；名稱出處 Flanagan & Comyns 2008，**待核對**） | 240 約 ±13 %；120 約 ±15 %（主要來自形狀偏差） | 估｜估｜隱｜隱 |
| `asym` 兩腳差（觸地、騰空、步的時間；另有步長） | 兩隻腳以「奇數步的腳／偶數步的腳」稱呼（使用者可選填第一步是左或右）。`ASI = (A − B) ÷ ((A + B)/2) × 100 %`，A、B 是兩隻腳各自的平均。速度還在變的 `pass`：先對步序做直線去趨勢再比。差異 ≤ 2 倍標準誤（兩腳各自的步間離散 ÷ √n ⊕ 量測誤差）→ 顯示「分不出差異」。步長的兩腳差不看幀率（需要比例尺），但兩隻腳離鏡頭的深度差約 0.2 m，`0.2 ÷ D`（約 2 %）列入誤差 | 指數的形式 Robinson et al. 1987；差異要超過同一隻腳的變異才有意義 Exell et al. 2012；菁英短跑的運動學不對稱和成績、受傷都沒有關聯 Haugen et al. 2018 | 每隻腳 3 次、240 fps：約 ±3–5 個百分點 | 估｜估｜隱｜隱（步長：估，任何幀率）；`start` 模式一律隱（步與步之間變化太快、步數太少） |
| `startClear` 等起跑事件 | v1 5.4 原樣；`start` 模式 | Bezodis et al. 2019 | 第一個動作 ±0.03 s（起點慢慢加速時偏晚 0.02–0.06 s，`TEST_REPORT` 第 6 節） | 估｜估｜隱｜隱 |

| `tdTime` 著地、離地的時刻 | `td_i`、`to_i`（影片裡的秒數） | — | `√(σ_td² + b_TD²)`：240 fps 約 ±0.014 s | 估（≥ 24；± ≤ 0.06 s）；離地另外要 `contact` 沒有隱藏 |

### 6.2 距離與速度類（需要比例尺）

| 代碼 | 定義與公式 | 依據 | 預期誤差 | 等級 |
|---|---|---|---|---|
| `length` 步長 | 相鄰兩次著地的腳尖沿線距離（v1） | Hunter et al. 2004 | 2 m 的步：±0.045 m（比例尺 2 % ⊕ 兩端各 0.015 m）；2 個標記的畫面邊緣 ±0.10 m；身高換算 ±0.16 m | 估（任何幀率） |
| `stepSpeed` 這一步的速度 | `length ÷ stepTime` | 同上 | 240 fps 約 ±2.6 %；60 fps 約 ±5.5 % | 估｜估｜估｜均 |
| `tdDist` 著地距離 | 著地瞬間 `(腳尖 − 質心) × 跑的方向`，腳在前為正。文獻有用腳尖、蹠趾關節或腳踝的，不同定義不能互比（介面寫明用腳尖） | Hunter et al. 2004、2005 | `√(σ_foot² + σ_com² + (d·σ_scale)² + (v·σ_td)²)`：9 m/s、240 fps 約 ±0.06 m；5 m/s、120 fps 約 ±0.05 m；9 m/s、120 fps 約 ±0.07 m | 估｜估｜隱｜隱（另受 5.2 的 0.08 m 上限） |
| `comSpeed` 質心水平速度曲線 | 質心（6.4）的 `toM` 對時間微分，Savitzky–Golay 二次、窗長＝步的時間中位數（限 0.18–0.30 s，去掉一步之內的快慢起伏）；另外疊上每一步的 `stepSpeed` 點 | de Leva 1996；Needham et al. 2021 | `√(σ_v0² + (v·σ_scale)²)`：9 m/s 約 ±0.3 m/s；起跑後 2 m/s 時約 ±13 % | 估｜估｜估｜隱（24–49 只有每步的點） |
| `splitSeg` 標記之間的時間 | 質心通過相鄰兩個標記的時間差（線性內插） | Haugen & Buchheit 2016 | ±0.01–0.02 s | 估（≥ 24） |
| `splitStart` 從第一個動作起算 | 質心通過標記的時刻 − `tFirstMove`；`start` 模式 | 起點判定方式造成的時間差可以比多年訓練的進步還大（Haugen & Buchheit 2016） | ±0.03–0.06 s，幾乎全部來自起點 | 估（≥ 50）；說明 C4 |
| `flyTime`、`flySpeed` | `t_2 − t_1`（質心通過兩個標記）、`區長 ÷ flyTime`。`σ_t² = (σ_x1² + σ_x2²)/v² + (σ_Δz·區長 ÷ (D·v))² + 2(0.3/fps)²`；速度再加區長的皮尺誤差 | Haugen & Buchheit 2016；手機高速錄影人工選格對光柵的分段時間估計標準誤 0.007–0.015 s（Romero-Franco et al. 2017） | 10 m、9 m/s、D = 12 m：時間 ±0.010 s、速度 ±1 %（≥ 120 fps）；30–60 fps 約 ±0.02 s | 估（≥ 24）；對光柵驗證通過後時間可升「量」 |

v1 的 `hip.v`、`splits`（以髖為準）欄位保留、逐位不變；v2 的介面改用質心的版本。**這是既有起跑模式裡唯一會讓畫面數字改變的地方**，原因：起跑時軀幹由前傾慢慢抬起，髖相對質心在一秒多內往前移約 0.15 m（由節段比例粗估），用髖算的速度在加速初期偏高（雷射測距在前 5 m 也有同類的偏差，Bezodis et al. 2012：1 m 處 +0.41 m/s）。

### 6.3 姿勢類（側面畫面上的 2D 角度；說明 C6 固定顯示）

三個時刻：著地 `td`、離地 `to`、觸地中點 `(td + to)/2`（**時間**的一半，不是「質心在腳正上方」；介面寫明）。

| 代碼 | 定義 | 依據 | 預期誤差 | 等級 |
|---|---|---|---|---|
| `angTrunk` 軀幹前傾 | 髖中點→肩中點偏離鉛直，往前為正 | von Lieres und Wilkau et al. 2020 | ±4° | 估｜估｜估（只給中點）｜隱 |
| `angShank` 小腿角（v1 已有）、`angThigh` 大腿角 | 踝→膝、髖→膝偏離鉛直，往跑的方向為正 | 同上；Bezodis et al. 2008（200 Hz 的 2D 高速攝影） | ±5–6° | 估｜估｜隱｜隱 |
| `angKnee`、`angHip` | 髖–膝–踝、肩–髖–膝的夾角 | 無標記 2D（OpenPose）對動作捕捉：慢跑 2.8–3.3 m/s、**對齊時間並扣掉偏移之後** RMSE 髖 5–6°、膝 7.5–8°、踝 5.7°，而且因人而異（Van Hooren et al. 2023）。短跑、手機、沒有扣偏移只會更差 | ±7–10° | 估｜估｜隱｜隱（多半會被 8° 上限擋掉，照實顯示「估不準」） |
| `angAnkle`、大腿角速度、剪刀角、前側比例 | — | — | > 10° 或是雜訊的微分 | 一律隱藏 |

每個角度的 `±² = (√2·σ_kp ÷ 節段像素長)² + (角速度 × σ_t)² + 透視項² + 下限²`。角速度取自同一條角度曲線；透視項＝`α − atan(tan α · cos θ_x)`，`θ_x` 是該格跑者相對畫面中心的視角（離中心越遠越大，θ = 25°、α = 45° 時約 3°）。

### 6.4 質心（`js/sports/sprint/com.js`）

- 2D 節段模型，12 節：頭（兩耳中點，沒有就鼻子）、軀幹（肩中點→髖中點）、上臂 ×2、前臂含手 ×2、大腿 ×2、小腿 ×2、腳（腳跟→腳尖）×2。質量比例與質心位置用 de Leva 1996 表 4（**工程師要對全文核對，不可以照抄 SprintLab 的數字**；規劃者記得的男性值：頭 6.94 %、軀幹 43.46 %、上臂 2.71 %、前臂＋手 2.23 %、大腿 14.16 %、小腿 4.33 %、腳 1.37 %——待核對）。
- **不問性別**：用男女兩組的平均；兩組算出的差列入 `σ_com`。
- 每個關節點先各自補洞（v1 的 `hampel`＋`fillGaps`），再算質心；**不做逐格的「看得到幾節就重新歸一」**（遠側手臂時有時無會讓質心跳動）。補洞超過 0.1 秒的節段 ≥ 3 節的影格標成「補的」；這種影格 > 30 % → 整支改用髖，`com.source = 'hip'`，介面寫「質心估不準，改用髖」，`tdDist` 不給。

---

## 7. 力—速度曲線（`js/sports/sprint/fv.js`）

**方法**（Samozino et al. 2016；單次衝刺對 50 m 測力板的重驗證 Morin et al. 2019）：

1. 速度模型 `v(t) = v_max·(1 − e^{−(t − d)/τ})`，位置 `x(t) = v_max·((t − d) + τ·e^{−(t − d)/τ} − τ)`。`d` 是時間位移（|d| ≤ 0.3 s；是否和文獻的做法一致**待核對**，在這裡當成我們自己的延伸）。用最小平方擬合位置—時間。
2. `a(t) = (v_max/τ)·e^{−(t − d)/τ}`；`F_h = m·a + k·v²`；`k = 0.5·ρ·A_f·C_d`，`ρ = 1.293·(氣壓 ÷ 760)·(273 ÷ (273 + 氣溫))`、`A_f = 0.2025·身高^0.725·體重^0.425 × 0.266`、`C_d = 0.9`（阻力模型 Arsac & Locatelli 2002；係數**待對 Samozino 2016 全文**）。預設 760 Torr、20 °C、無風。
3. `F_h` 對 `v` 做直線：`F0`（截距）、`V0 = −F0 ÷ 斜率`、`S_fv = −F0/V0`、`P_max = F0·V0/4`；另給 `RF = F_h ÷ √(F_h² + (m·g)²)`（只取 t > 0.3 s）的最大值 `RF_max` 與它對 `v` 的斜率 `D_RF`。全部除以體重顯示（N/kg、W/kg）。

**輸入**：體重（kg）、身高（m）必填；氣溫、氣壓選填；**計時怎麼開始**必選（第一輪審查第 8 項）：第一個動作（`d` 固定 0）、第一道光柵（填起跑位置到光柵的距離；光柵那一點也當成一個資料點，`d` 一起擬合）、鳴槍含反應時間（先扣掉填的反應時間）。把光柵起跑當成第一個動作起算，F0 會高估約 70 %、± 涵蓋不了。卡片在 C10 旁邊固定寫出：兩次相差不到約 15 % 分不出真假。

**兩個來源，兩種等級：**

| 代碼 | 輸入 | 等級 | 條件 |
|---|---|---|---|
| `fvSplits` 由使用者輸入的分段時間 | 光柵或其他計時得到的 ≥ 3 個分段（距離、時間、每個時間的不確定度，預設 0.01 s） | 估計 ± | 最後一個分段 ≥ 25 m（沒有 20 m 之後的計時點會高估 F0、低估 V0，而且信度變差：Haugen et al. 2020）。± 由分段時間的不確定度與起點不確定度（預設 0.02 s）傳遞。說明 C10 |
| `fvVideo` 由影片的質心位置曲線 | 第 6 節的質心 | **隱藏**（預設，而且 v2 不打算打開） | 見下 |

**由姿勢的速度曲線推力—速度，會錯多少（照實寫）：**

- 單一固定手機最多看到 8–12 m，只是加速段的前段；`v_max` 是外推的。規劃時用理想模型做的快速模擬（真值就是單一指數曲線；每種情況 300 次；影片的四列：比例尺 ±3 %、起點 +0.03 ± 0.02 s、質心偏差 5 cm、位置白雜訊 3 cm；分段的兩列：只有每點 ±0.01 s 與起點 ±0.01 s）。第一列是誤差的中位數與 5–95 百分位；其餘各列中位數接近 0，「±」是 5–95 百分位的半寬（不是 1 個標準差）：

| 情況 | F0 | V0 | P_max | S_fv |
|---|---|---|---|---|
| 影片 10 m、標記、不擬合 `d` | +9 %［−1, +24］ | −7 %［−15, +3］ | +2 %［−9, +14］ | +18 %［−1, +42］ |
| 影片 10 m、標記、擬合 `d` | ±9 % | ±8 % | ±10 % | ±15 % |
| 影片 10 m、身高換算（8 %）、擬合 `d` | ±17 % | ±15 % | ±28 % | ±14 % |
| 影片 30 m（單一手機做不到）、擬合 `d` | ±6 % | ±5 % | ±11 % | ±3 % |
| 分段 10／20／30 m、每點 ±0.01 s | ±4 % | ±2 % | ±3 % | ±6 % |
| 分段 2.5／5／7.5／10 m、每點 ±0.01 s | ±7 % | ±10 % | ±5 % | ±17 % |

- 這些數字**偏樂觀**：模擬假設真實的速度曲線剛好是單一指數；沒有包含姿勢模型在蹲低、前傾時的系統偏差——那正好是決定 F0 的前幾步；也沒有真實影片可以量這個偏差。
- 文獻上連效標級的設備都有問題：雷射在前 5 m 不建議使用（Bezodis et al. 2012）；五種場邊系統之間，早期加速相關變數的系統差 4.8–12.9 %（Fornasier-Santos et al. 2022）。
- 結論：`fvVideo` **隱藏**。程式與合成測試照寫（公式要被測試釘住）。打開條件：同一次衝刺同時有雷達、雷射或 ≥ 5 個光柵到 30 m 的資料 ≥ 10 次，F0、V0、P_max 的偏差 ≤ 10 % 而且一致性界限在 ±15 % 內；**而且**影片涵蓋 ≥ 25 m（需要另外設計多機位或多段拍攝，不在 v2）。
- 介面上 `fvSplits` 是一張「由分段時間計算」的卡，和影片分析的結果分開，不會被看成是從影片量到的。

---

## 8. 合理性檢查（`js/sports/sprint/sanity.js`）

目的只有一個：抓**設定或偵測的錯誤**（影片速度選錯、標記距離填錯、漏步、多步）。不是評價跑者。

| 檢查 | 範圍（暫定，故意比文獻報告的寬，涵蓋青少年到菁英） | 最可能的原因（顯示的文字） |
|---|---|---|
| 觸地時間 | 0.07–0.35 s | 影片速度選錯、兩步被併成一步 |
| 騰空時間 | −0.05–0.20 s（負值只容許在 `start` 的前兩步） | 漏掉一次著地 |
| 步頻 | 2.0–6.5 步／秒（和 v1 相同） | 影片速度選錯、漏步或多步 |
| 步長 | 0.4–2.9 m；有身高時 0.3–1.6 倍身高 | 標記距離或位置填錯、漏步 |
| 速度 | ≤ 12.5 m/s（高於已知的人類短跑峰值速度，數字**待核對**） | 比例尺或影片速度 |
| 相鄰兩步速度的變化 | ≤ 12 m/s² | 漏步、比例尺 |
| 著地距離 | −0.5–0.8 m | 左右腳對調、比例尺 |
| 內部一致：平均步長 × 平均步頻 對 同一段的平均質心速度 | 相差 ≤ 10 % | 漏步、質心估不準 |
| 內部一致（`flyzone`）：`∫v dt` 對 區長 | 相差 ≤ 5 % | 標記點錯、質心估不準 |

範圍的參考：Mero et al. 1992、Weyand et al. 2000、Nagahara et al. 2014a、2014b、Slawinski et al. 2017。這些文獻只用來確認「範圍沒有把正常的短跑擋掉」，範圍本身是我們訂的。

規則：

- 文字模板固定：「第 N 步的〈指標〉是〈值〉，超出一般短跑會出現的範圍。多半是〈原因〉，請檢查。」不出現 9.2 的評價字眼（e2e 檢查）。
- 被標出的數字照樣顯示，加上記號，該步的信心降為低；不自動剔除（使用者用手動修正處理）。
- 範圍不因模式、年齡、水準而異；介面不稱它為「常模」「標準」。

---

## 9. 呈現

### 9.1 結果頁（手機 400 px，由上到下）

**上線分級沒有任何一項打開時（目前）**：不畫一整頁的「—」。順序是標頭（不寫信心、不寫 C1）→ 一張說明卡（還不顯示任何數字、為什麼、現在能做什麼）→ 回放＋每次著地一個「第 n 次著地」跳轉鈕（不寫時刻）→ 3D 人形 → 合理性檢查（有標出才畫）→ 資料品質 → 手動修正 → 收合的「還不顯示的項目」（摘要磚、逐步表、分段）→ 按鈕（存檔、對照、總結卡、複製摘要停用並說明；CSV 只有設定、奇偶腳與備註）。圖表、兩腳差、力—速度卡、定格不畫。下面 13 項是有數字的時候（測試入口）。

1. **標頭**：模式、日期、三個徽章（有效幀率、比例尺來源與 ±、整體信心：時間／距離分開）。下面固定一行 C1。
2. **摘要磚**（2 × 2）：`start`＝起跑離地時間、平均步頻、最後一步的速度、到最後一個標記的時間；`flyzone`＝飛行區時間、平均速度、平均步頻、平均步長；`pass`＝畫面內平均速度、平均步頻、平均步長、平均觸地時間。每格用 `estEl`（「估計」標籤與 ±、點開看公式與輸入）。
3. **回放**（`createPosePlayer`）：骨架、地面線、著地刻度與步長（v1）；新增質心的點與軌跡、`flyzone` 的兩條標記線。時間軸的觸地區段（v1 規則：不給觸地時間時是等寬刻度）。
4. **自動定格**（`createFreeze`）：每一步的著地與離地各一個停格，預設開、可關。每個停格最多三個標註：軀幹角、小腿角（或大腿角）、著地距離；錨點在對應的關節。不給的項目不標；估不準的標「估不準」不標數字。
5. **速度曲線**（`lineChart`）：橫軸距離（沒有比例尺時不畫）；質心速度線＋半透明的 ± 帶＋每一步的 `stepSpeed` 點（帶誤差棒）＋標記位置的直線。標題含比例尺來源；身高換算時標題加「（身高換算）」。
6. **逐步表**：手機上一步一張卡（步序、奇／偶腳、著地時刻、觸地、騰空、步頻、步長、速度、著地距離、支撐比例、騰空÷觸地、三個時刻的角度）；1280 px 以上是表格，容器自己橫向捲動。每格是 `數值 ± 誤差`；不給的是「—」，點了說明原因（v1 的做法）。
7. **分段／飛行區卡**：`start` 兩欄（從第一個動作起算、標記之間）；`flyzone` 顯示區長、時間、速度、區頭與區尾的速度。
8. **兩腳差卡**：每個指標一列「奇數步的腳比偶數步的腳多 X ± Y %」或「分不出差異」或「資料不足（每隻腳至少 3 次著地）」；固定顯示 C8。
9. **3D 人形**（`createFigureViewer`，`hasWorld` 才有）：跟著回放的格數；可以選一個停格固定。固定顯示 C7。不由它算任何數字。
10. **由分段時間計算力—速度**（收合；`fvSplits`）。
11. **合理性檢查與資料品質**：第 8 節的結果、v1 的資料品質卡、比例尺各項誤差的分解（標記、平面、透視、身高）。
12. **按鈕**：存到紀錄、和另一次對照、總結卡、下載 CSV、複製摘要。
13. v1 的手動修正卡原樣保留；改過之後所有 v2 的數字與 ± 重算。

### 9.2 固定的說明文字（逐字；e2e 檢查存在）

| 代號 | 位置 | 文字 |
|---|---|---|
| C1 | 結果頁標頭、總結卡頁尾、CSV 開頭 | 這些數字是用單一手機鏡頭的姿勢估計算出來的，不是電子計時、測力板或動作捕捉的量測。 |
| C2 | 每一個估計值 | 「估計」標籤與「± 誤差」（`estEl`） |
| C3 | 身高換算時，摘要磚下方與每張距離圖表 | 比例尺是用身高換算的（沒有地面標記），距離和速度的誤差約 ±{N} %。 |
| C4 | `start` 的分段 | 起點是影片裡第一個看得到的動作，不是鳴槍；這個時間不能和電子計時的成績直接比較。 |
| C5 | `flyzone` | 飛行區時間是估計的身體質心通過兩個標記的時間差。光柵量的是胸或髖遮斷光束的時刻，兩者可能差 0.01–0.02 秒。 |
| C6 | 角度（表、定格） | 這是側面畫面上的 2D 角度。跑者離畫面中央越遠、或沒有沿著畫面平面跑，誤差越大；它不是真實的 3D 關節角。 |
| C7 | 3D 人形 | 深度是模型推估的：用來看形狀，不適合量角度。 |
| C8 | 兩腳差 | 這只是這支影片裡量到的兩腳差異。遠離鏡頭的那隻腳常被擋住，差異可能來自鏡頭而不是跑者；它不代表受傷風險，也不是要你改變跑法的依據。 |
| C9 | 合理性檢查 | 這些檢查只用來找出設定或偵測的錯誤（影片速度、標記距離、漏步），不是對跑者的評價。 |
| C10 | 力—速度卡 | 力—速度曲線是用模型由分段時間反推的估計值，不是量到的力；它由你輸入的分段時間算出，不是從影片量的。 |
| C11 | 示範 | 模擬資料 |
| C12 | 還沒有真實驗證的項目（測試入口） | 只用合成資料驗證過 |
| C13 | 騰空÷觸地 | 有人把這個比值稱為短跑的 RSI；它不是落下跳的反應肌力指數（跳躍高度 ÷ 觸地時間）。 |
| C14 | 質心（速度圖、著地距離） | 質心是用人體節段比例由關節點估計的。 |

用語規則：**和指標有關的文字**（摘要磚、逐步表、兩腳差、合理性檢查、對照的結論、總結卡、複製的摘要）不出現對跑者的評價字眼——「太慢」「太快」「太長」「太短」「偏高」「偏低」「不夠」「應該」「矯正」「理想」「最佳」「進步」「退步」「常模」「標準值」。e2e 在這些區塊的容器上做字串檢查；拍攝與設定的提示（「標記太近」「資料不足」「建議放 3 個標記」）不在此限。

### 9.3 兩支影片對照（`compare.js`＋`compare-view.js`）

- 只能比同一種模式。錨點：第 k 步的著地、第 k 步的離地；`start` 另有第一個動作、前腳離地。
- 數字表每列用 `verdict` 的**中性模式**（數字變大／變小／差不多／無法判定）。`valsA`、`valsB` 是逐步的值；`noiseFloor = √(±A² + ±B²)`（該指標在兩支影片各自的 ± 的中位數）。
- 一律「無法判定」的情況：長度與速度類而兩支的比例尺來源不同；時間類而兩支的幀率分級不同；兩支的姿勢來源不同；任何一邊是隱藏或估不準。兩支都是身高換算時可以比，`noiseFloor` 用完整的 ±（偏保守）。
- 動作片段用 `makeClip` 存（只存關節點，不存影片）。

### 9.4 成長歷史與總結卡

- 紀錄（`motionlab.sprint.history`，`createStore`，加遷移 v1 → v2）：`v: 2`、模式、日期、姿勢來源、比例尺來源與 `σ_scale`、有效幀率、每個摘要指標的 `{ value, err, level }`、設定。只存數字。
- 歷史頁：依模式分頁；每個指標一條時間線，點帶誤差棒；篩選比例尺來源（預設不把「標記」和「身高換算」的長度、速度畫在同一條線上）。不畫趨勢線、不寫進步或退步。
- 總結卡（`renderCard`）：小標＝模式與日期；最多 4 格＝摘要磚（含 ±）；一張逐步表（最多 6 步：步頻、步長、速度）；頁尾＝C1、比例尺來源、（測試入口）C12。沒有任何可顯示的數字時按鈕停用並說明。

### 9.5 CSV

v1 的欄位與順序不變，往後加：每個數值一個 `_誤差` 欄、`等級`、奇／偶腳、著地距離、支撐比例、騰空÷觸地、三個時刻的各角度、合理性記號。檔頭註解列：C1、模式、有效幀率、姿勢來源、比例尺來源與各項誤差、算法版本 `sprint-2`。隱藏或估不準的格子是空的（不是 0）。

---

## 10. 資料契約（P0 定死；之後要改先改這一節）

```js
// js/sports/sprint/session-v2.js（P0 寫好骨架並接好所有模組；P1–P3 各自把自己的樁檔換成真的）
analyzeSprintV2(frames, opts) → {
  v: 2, ok, refused, mode,                 // 'start' | 'flyzone' | 'pass'
  base,                                    // v1 analyzeSprint 的結果（拿掉 det 等內部資料之後）
  pose:  { source, model, hasFeet, hasWorld, sigmaKpPx },
  calib: { kind, ok, toM(x, y), toMeters(x), groundY(x), span, scaleRel(x), parts: { marker, plane, persp, height },
           yawDeg, bodyYaw: { deg, sd } | null, D: { value, sd, source: 'user' | 'lines' | 'fov' } | null, warnings: [], noLength: null | { id, text },
           marks（點選的標記）, width },   // 用不到的函式與 span 是 null
  steps: [{ index, contactIndex, foot: 'A' | 'B', added, tTouch（只給回放跳轉）, tOff, td, to（著地、離地時刻的 est；介面與 CSV 用這兩個）,   // 每次觸地一項（比 v1 的 steps 多最後一次觸地）；contactIndex 給手動修正用；不給觸地時間時 tOff 是 null
            m: { contact, flight, stepTime, freq, length, stepSpeed, tdDist, duty, fcRatio },   // 每個都是 est() 的結果
            angles: { td: { trunk, thigh, shank, knee, hip }, mid: {…}, to: {…} }, flags: [] }],
  asym:  { contact, flight, stepTime, length } | null,   // 每項 { est, verdict: 'A' | 'B' | 'none' | 'few' }
  com:   { t, x, y, xM, v, vErr, source: 'com' | 'hip', filledPct, level, reason },   // comSpeed 隱藏時 xM、v、vErr 是 null
  splits: [{ m, fromStart, segment }],     // est
  fly:   null | { lengthM, time, speed, vEntry, vExit, accelerating },
  start: null | { tFirstMove, tRearOff, tFrontOff, clearanceSec, vAtClear, trunkAtClear, firstStepM, lineToFirstM },   // est
  sanity: [{ id, metric, step, text }],
  summary: { nContacts, nSteps, contact, flight, stepTime, freq, length, stepSpeed,   // 平均，est
             meanSpeed（畫面內平均速度）, lastSpeed（最後一步的速度）, lastSplit: splits 的一項 | null },
  quality: { algo: 'sprint-2', …v1 的 quality, fpsEff, fpsBand: 0–3, scaleRel, lengthOk },
}
```

- 拒絕時（`ok: false`）鍵都一樣：`steps`、`splits`、`sanity` 是空陣列，`asym`、`com`、`fly`、`start`、`summary` 是 `null`；`refused: { id, text, suggest? }`。
- 模組回傳**還沒遮蔽**的 `est`；`session-v2.js` 是唯一遮蔽的地方（`gates.js` 的 `gateEst`）。`show` 是 `false` 的 `est` 沒有 `value`、`err`、`rel`、`inputs`，只有 `level` 與 `reason`。
- `opts`：v1 的選項（`tier`、`edits`、`cam`…），加上 `pose: { source, model }`、`preset`、`D: { value, sd }`、`wide`；`edits.add` 的每一項可以有 `offSet: true`（使用者標過離地；沒有就不給觸地、騰空、支撐比例、騰空÷觸地）。
- 標記：`{ x, y, m, place: 'a'（預設）| 'b' | 'c' }`；(b) 另有遠端 `xFar, yFar` 與 `laneWidthM`；(c) 另有 `side: 'near' | 'far'` 與 `offsetM`。

各模組的介面（檔名即歸屬，12 節；參數與回傳值的細節寫在每個檔案開頭）：

| 檔案 | 主要匯出 |
|---|---|
| `uncert.js`（P1） | `UNCERT_DEFAULTS`、`eventInputs(contacts, fps)`、`footSigma(contact, det)`（像素）、`keypointSigma(contacts, det)`（像素，`σ_kp`） |
| `stride.js`（P1） | `strideMetrics(contacts, { fps, calib, bodyX(t), bodySd, dirSign, levelFor }) → steps[].m`、`strideSummary(contacts, 同上) → summary 的八個 est`、`startMetrics(start, { fps, calib, bodyV(t) }) → start` |
| `angles.js`（P1） | `anglesAt(frames, tracks, t, { calib, sigmaKpPx, width, track, dirSign, fps, point }) → { trunk, thigh, shank, knee, hip }` |
| `asym.js`（P1） | `asymmetry(steps, { mode, minPerFoot, D }) → asym` |
| `sanity.js`（P1） | `SANITY_RANGES`、`sanityCheck(result) → sanity[]` |
| `pose-source.js`（P2） | `normalizePose(frames, meta)` |
| `calib.js`、`presets.js`（P2） | `buildCalib({ markers, preset, heightM, frames, det, width, D, wide }) → calib`、`TRACK_PRESETS`、`fitGroundLine(points)` |
| `modes.js`（P2） | `MODES`、`modeRefusal(mode, calib, frames)` |
| `com.js`（P3） | `SEGMENTS`、`comSeries(frames, { fps }) → com`（像素）、`comSpeed(com, calib, { stepSec, fps, dirSign }) → { xM, v, vErr, sdM }` |
| `zones.js`（P3） | `crossings(com, calib, markers) → [{ m, t, sdX, v }]`、`splits(cross, { tStart, fps, calib })`、`flyZone(cross, com, { fps, calib })` |
| `fv.js`（P3） | `fitMonoExp(ts, xs, { delay })`、`fvProfile(fit, { massKg, heightM, tempC, pressTorr })`、`fvFromSplits(splits, anthro)` |
| `gates.js`（P0 建、之後只有整合者改） | `GATES`、`GATES_VALIDATED`、`levelFor(key, ctx)`、`gateInfo(key, ctx)`、`gateEst(key, ctx, est)`、`hiddenEst(reason)` |

v1 的 `session.js` 只由 P0 加兩個**新增的**選項：`opts.ground`（給了就不呼叫 `buildGround`）、`opts.keepDet`（回傳偵測細節給 v2 入口用；v2 入口回傳前要拿掉）。不給這兩個選項時輸出逐位不變。

---

## 11. 驗證計畫與上線門檻

### 11.1 合成生成器（擴充 `js/sports/sprint/synth.js`，P1 擁有）

- **新參數的預設值必須讓既有輸出逐位不變**（P0 的黃金快照：`demoSprint` 與種子 3、4、5、9、12、13、14、21 × 240／120／60／30 fps 的影格雜湊與 `analyzeSprint` 結果）。
- P0 先加一個只有新增的回傳值 `project(X, Y, Z)`（針孔投影函式），讓 P2、P3 可以在自己的包裝檔（`synth-calib.js`、`synth-run.js`）裡投影標記與算真值，不必改 `synth.js`。
- P1 要加的**非理想形狀**（每一個都是獨立的參數）：

| 參數 | 內容 |
|---|---|
| `landingCurv`、`accelRamp`、`swingScale` | 已有：著地前減速、加速度慢慢增加、擺動腳很低 |
| `heelRise` | 觸地後半腳跟抬起、只有前腳掌著地（腳跟從不觸地） |
| `footSlip` | 觸地期間腳尖滑動 ±1 cm |
| `kpCorr` | 關節點雜訊改成有時間相關的（一階自迴歸，時間常數 0.05 s） |
| `occlude` | 兩腿交叉時遠側腿的可見度下降、雜訊 ×3、短暫左右對調 |
| `blurLag` | 快速移動的腳點落後 `k × 腳速 × 快門時間` |
| `jitterT` | 時間戳抖動與掉格（可變幀率） |
| `strideOsc` | 一步之內質心速度的起伏（±0.2–0.4 m/s）與上下起伏 |
| `zDrift` | 跑者斜著跑（每公尺側向偏多少） |
| `flyDecel` | `pass`／`flyzone` 的速度在畫面內變化（±2 %） |

- P2 的包裝（`synth-calib.js`）：鏡頭傾斜（投影後繞畫面中心旋轉 0–3°）、偏轉（已有 `yawDeg`）、跑者偏離標記線（已有 `runnerZ`）、橫線標記的兩端、分道線上的標記、身體比例和 `K` 不一致（±5 %）、遠距離機位。
- P3 的包裝（`synth-run.js`）：30 m 的加速（遠機位）、`flyzone` 的標記、質心真值。**質心真值要用和估計方法不同的節段參數算**（例如另一個性別的表、各比例再擾動 ±10 %），避免 v1 第一輪審查指出的循環驗證。
- 所有新的準確度測試都要同時報「理想形狀」與「非理想形狀」兩組數字；估計方法不得為了生成器的形狀調參（調了要在報告裡寫明用哪一組資料調、用哪一組測）。

### 11.2 合成資料的數字門檻（**永不放寬**；做不到就把該項留在隱藏並在 `TEST_REPORT` 記成沒達到）

| 編號 | 項目 | 門檻 |
|---|---|---|
| T-V1 | v1 的全部既有測試與黃金快照 | 逐位相同（只有 4.6 的沒有標記路徑例外，而且只在走 v2 入口時） |
| T-CNT | 觸地次數（8 種子 × 4 種幀率 × 3 種模式，理想形狀） | 全對 |
| T-EVT | 著地、離地時刻（理想形狀） | v1 的門檻：240 fps ≤ 0.006 s、120 fps ≤ 0.012 s |
| T-LEN | 步長（跑者在線上，任何幀率） | ≤ 0.03 m（v1） |
| T-CAL1 | 放法 (b)：跑者偏離道中央 ±0.3 m、鏡頭 8 m | 步長誤差 ≤ 1.5 % |
| T-CAL2 | 放法 (c)：標記在分道線、偏 0.61 m、`D` 給定 | 修正後 ≤ 1.5 %；不修正時 ≥ 6 %（證明修正有作用、方向沒有反） |
| T-CAL3 | 鏡頭傾斜 3° | `toM(x, y)` 的髖位置誤差 ≤ 0.02 m |
| T-CAL4 | 身高換算，身體比例和 `K` 一致 | 比例尺誤差 ≤ 3 %；鏡頭偏轉 10° 時 ≤ 5 % |
| T-CAL5 | 每一條 4.7 的拒絕規則 | 各有一個觸發與一個不觸發的案例 |
| T-COM | 質心水平位置 | 同一組參數 ≤ 0.02 m；真值用不同參數時 ≤ 0.04 m |
| T-SPD | 質心速度（120 fps、雜訊 0.004 H、有 `strideOsc`）對步平均真值 | 均方根 ≤ 0.15 m/s |
| T-SPL | 標記之間的時間（120 fps） | ≤ 0.010 s |
| T-FLY | 飛行區時間（10 m、9 m/s） | ≥ 120 fps ≤ 0.010 s；30／60 fps ≤ 0.020 s；速度 ≤ 1.5 % |
| T-ANG | 三個時刻的節段角（畫面中央） | ≤ 3°（v1 的著地角門檻）；關節角 ≤ 5° |
| T-TDD | 著地距離（240 fps） | ≤ 0.04 m |
| T-ASY | 兩腳差：真值 8 % 的觸地時間差、每隻腳 4 次、240 fps | 方向全對、± 涵蓋真值；真值 0 % 時 ≥ 90 % 的種子回報「分不出差異」 |
| T-FV1 | 力—速度：無雜訊的單一指數曲線、30 m | F0、V0、P_max ≤ 2 %；另有一組可手算的例子（`v_max` 9.5、`τ` 1.3、75 kg、不含空氣阻力：F0 = 548 N、P_max = 1302 W）≤ 1 % |
| T-FV2 | `fvSplits`：分段 10／20／30 m、每點 ±0.01 s，1000 次 | ± 的 2σ 涵蓋真值 ≥ 90 % |
| T-FV3 | 第 7 節的模擬表 | 在報告裡重做並列出（不是門檻；數字和規劃時差很多要說明） |
| **T-COV** | **± 的涵蓋率**：每一個「估」的指標，在 11.1 的非理想形狀網格上（每個參數開與關） | 真值落在 ±2σ 內的比例 ≥ 90 %。達不到 → 該指標的誤差模型不夠，留在隱藏。± 比實際均方根誤差大 3 倍以上的在報告標「偏保守」（不算失敗） |
| T-GATE | 每一個幀率邊界、樣本數邊界、比例尺 10 % 邊界 | 邊界兩側各一個案例；隱藏的數字不在結果物件與 CSV 裡 |
| T-SAN | 第 8 節每一條 | 各有觸發與不觸發；文字不含禁用字 |

### 11.3 「故意改壞」測試（`tests/unit/sprint-mutation.test.mjs`，比照 `shared-mutation.test.mjs`）

- 每一個 `gates.js` 的鍵至少一處改壞；合計 ≥ 45 處，每一處都要讓至少一項檢查失敗；改壞的字串在原檔找不到時測試失敗。
- 必須包含：平方和改成相加；觸地時間的誤差改用「觸地、騰空當獨立輸入」；少了 `L × σ_scale`；`b_TD` 在步的時間裡沒有抵消；`duty` 的分母用步的時間；`fcRatio` 分子分母對調；平面修正的正負號（靠鏡頭／遠離鏡頭）；`(D − Δz)/D` 寫成 `D/(D − Δz)`；橫線取端點而不是交點；`K` 換成 0.491；偏轉項的 `tan` 換成 `sin`；質心少一節或左右只算一側；速度用髖；通過時刻不內插；`P_max = F0·V0/2`；`A_f` 的指數對調；`ρ` 少了氣溫項；兩腳差沒有去趨勢；`start` 模式照樣給兩腳差；幀率門檻的 `≥` 改 `>`；119.88 不算 120；`levelFor` 取最寬鬆；隱藏項目留在結果物件；合理性範圍的單位（秒／毫秒）。
- 兩輪審查的審查者各自另外手動改 10 處，回報存活的；存活的要補測試。

### 11.4 真實影片（上線的唯一依據）

政策照 `docs/PLATFORM.md` 第 11 節（影片與衍生檔不進版本庫，報告只寫數字）。v1 `SPEC.md` 9.3 的門檻**原樣有效**；下面是 v2 新增的項目。每一項獨立決定自己的閘門，而且**每一個姿勢來源各做一次**。

| 項 | 打開什麼 | 需要的影片與真值 | 門檻 |
|---|---|---|---|
| A | 整個運動（步數、著地時刻、步頻） | v1 9.3：固定側面的合用影片 ≥ 5 支、≥ 25 次觸地。v2 另加：≥ 2 位跑者；三種模式各 ≥ 1 支才打開該模式。真值：兩個人各自逐格標著地與離地，報兩人之間的差 | v1 9.3（次數完全相同的影片 ≥ 80 %、著地時刻差 ≤ 2 格的 ≥ 85 %） |
| B | `contact`、`flight`、`duty`、`fcRatio`、`asymTime` | 有效幀率 ≥ 100 的影片 ≥ 3 支、≥ 12 次觸地（v1）。最好有獨立的效標（光學測量條、測力板、接觸墊）；沒有時用 240 fps 人工逐格，並在報告寫明「真值和程式用的是同一支影片」 | v1：平均絕對誤差 ≤ 0.012 s、系統偏差 ≤ 0.008 s。量到的偏差寫回 `b_TD`、`b_TO` |
| C | `length`、`stepSpeed`、`splitSeg` | ≥ 3 支有 ≥ 3 個皮尺量過的標記；著地位置的真值＝人工點腳尖，另外至少 1 支在地上量實際腳印間距 | v1：著地位置差 ≤ 0.04 m、已知距離代回 ≤ 3 % |
| H | `calib.kind = 'height'` | C 項的影片，把標記拿掉只用身高重算；≥ 3 位不同身高的跑者 | 身高換算對標記的比例尺：差的中位數 ≤ 5 %、全部 ≤ 10 %；宣稱的 ± 在 2σ 涵蓋 ≥ 90 %。量到的 `K` 與離散寫回預設值。沒過 → 身高換算不出現在選單 |
| F | `flyTime`、`flySpeed` | ≥ 10 次通過，同時有雙光束光柵（或兩台獨立的高速攝影機各拍一個標記） | 10 m 區：平均絕對差 ≤ 0.02 s、偏差 ≤ 0.01 s |
| S | `splitStart`、起跑卡 | v1：有起跑的影片 ≥ 3 支，事件差 ≤ 3 格的 ≥ 80 % | v1 |
| G | 各角度 | 人工在 ≥ 20 個著地格、≥ 20 個離地格上點關節，兩人各點一次 | 節段角差的中位數 ≤ 5°、關節角 ≤ 8°，而且不大於兩位標註者之間的差的 2 倍 |
| M | `comSpeed`、`tdDist` | F 或 C 的影片；速度對光柵區間平均、或對雷達／雷射 | 區間平均速度差 ≤ 3 %；沒有瞬時速度的效標時曲線標 C12 |
| V | `fvVideo` | 第 7 節 | 第 7 節；v2 不預期達成 |

- **SprintLab 的範例影片**（`frontend/public/sampleVideo.mp4`，1274×304、30 fps、2.35 秒）：只能在本機當「跑得動」的冒煙測試（不當機；30 fps 所以沒有單步觸地時間；沒有標記所以只有時間類或身高換算）。**不可以放進版本庫或測試資料，不可以當成任何準確度的證據**（它沒有真值）；報告只記「有沒有跑完、走到哪一條降級」。
- 給使用者的拍攝清單由 P4 更新 `docs/sprint/PHONE_TEST.md`（三種模式、三種標記放法、要同時拍的效標）。

### 11.5 上線規則

1. **manifest 維持 `planned`**，直到 A 項通過。這一輪不論程式完成度如何，都不改 `status`；e2e 照 v1 的做法用 `page.route` 暫時切成 `beta`。
2. A 項通過後，其餘各項各自決定；沒過的項目是 `hidden`，不是「低信心」。
3. 合成資料與 `hidden` 的關係照 5.3 的規則，這裡不重寫。
4. 任何門檻都不能因為「差一點」而放寬；要改門檻是另一次有理由的規格修訂，不能和實作同一個提交。

---

## 12. 工作分包

P0 先做（約半天），P1–P4 之後平行；每個檔案只屬於一個包。所有包共同的規則：不改別的運動、`js/core/`、`js/sports/shared/`、`js/app/shared/`、`css/app.css`；其他運動的既有測試與 e2e 逐位不變；`npm test`、`node tools/check_sport_css.mjs`、`node tools/e2e_platform.cjs` 通過；`git diff --stat` 只有自己名下的檔案。

### P0 整合者：契約、樁檔、黃金快照

- **檔案**：`js/sports/sprint/session.js`（只加 `opts.ground`、`opts.keepDet`）、`synth.js`（只加回傳 `project`）、新增 `session-v2.js`、`gates.js`、第 10 節表裡每個檔案的樁（匯出同名函式，回傳 `hidden` 的 `est` 或 `null`）、`tests/unit/sprint-golden.test.mjs`＋`tests/fixtures/sprint/golden.json`（合成資料的雜湊與數字）、`tests/unit/sprint-v2-contract.test.mjs`、`tests/unit/sprint-mutation.test.mjs`（收 `sprint-mutation-p1／p2／p3.mjs` 三個清單檔，P0 先放空清單）、`docs/THIRD_PARTY.md`（第 13 節）。
- **驗收**：v1 三個測試檔與 `e2e_sprint`（47 項）不變；黃金快照涵蓋 11.1 第一點；樁檔狀態下 `analyzeSprintV2` 回傳符合第 10 節形狀的物件，所有新指標都是 `hidden`；`keepDet` 的內部資料不會出現在 v2 的回傳值（測試）。
- **審查者要查**：`session.js` 的差異是不是只有那兩個選項；黃金快照是不是在改動**之前**的提交上產生的。

### P1 步態的時間與姿勢指標

- **檔案**：`uncert.js`、`stride.js`、`angles.js`、`asym.js`、`sanity.js`、`synth.js`（11.1 的非理想形狀）、`tests/unit/sprint-stride.test.mjs`、`sprint-angles.test.mjs`、`sprint-asym.test.mjs`、`sprint-sanity.test.mjs`、`sprint-synth.test.mjs`、`sprint-mutation-p1.mjs`（自己模組的改壞清單；P0 的 `sprint-mutation.test.mjs` 會收三個包的清單檔）。
- **內容**：5.1–5.2、6.1、6.2 的 `length`／`stepSpeed`／`tdDist`（質心由參數傳入，測試時用合成真值）、6.3、第 8 節。
- **驗收**：T-CNT、T-EVT、T-LEN、T-ANG、T-TDD、T-ASY、T-SAN、T-GATE（自己的鍵）、T-COV（自己的指標）；新生成器參數全關時黃金快照不變。
- **審查者要查**：每個 ± 是不是 `propagate` 算的、輸入是不是事件時刻；`b_TD`／`b_TO` 是不是全片共用；有沒有為了通過 T-COV 把 ± 放大到沒有意義（對照「偏保守」清單）；合理性檢查的文字；兩腳差在 `start` 模式是不是真的不給。

### P2 校正、模式、姿勢來源

- **檔案**：`calib.js`、`presets.js`、`modes.js`、`pose-source.js`、`synth-calib.js`、`tests/unit/sprint-calib.test.mjs`、`sprint-modes.test.mjs`、`sprint-pose-source.test.mjs`、`sprint-mutation-p2.mjs`。**不改 `ground.js`**（包住它）。
- **內容**：第 2 節的模式需求與拒絕、第 3 節的轉接、第 4 節全部。
- **驗收**：T-CAL1–5、T-GATE（比例尺 10 % 邊界）、T-COV（步長在各種標記放法、傾斜、偏轉、偏離下的 ±）；`markers` 且放法 (a)、鏡頭沒有傾斜時，`calib.toMeters` 和 v1 的 `ground.toMeters` 逐位相同（測試）；三種轉接各有一個來回測試，`coco17` 會得到 `hasFeet = false`。
- **審查者要查**：`σ_scale` 的四項是不是都進了平方和、有沒有哪一項在某個放法下被默默設成 0；體型梯度有沒有被拿去修正數字；身高換算的 ± 有沒有低於 7 %；`K` 與預設距離有沒有標「待核對」的來源註解；手算核對一個平面修正的例子。

### P3 質心、速度曲線、分段、飛行區、力—速度

- **檔案**：`com.js`、`zones.js`、`fv.js`、`synth-run.js`、`tests/unit/sprint-com.test.mjs`、`sprint-zones.test.mjs`、`sprint-fv.test.mjs`、`sprint-mutation-p3.mjs`。
- **內容**：6.2 的 `comSpeed`／`splitSeg`／`splitStart`／`flyTime`／`flySpeed`、6.4、第 7 節。校正由參數傳入（測試時用合成的已知比例尺，不等 P2）。
- **驗收**：T-COM、T-SPD、T-SPL、T-FLY、T-FV1–3、T-COV（自己的指標）；質心真值用不同參數（11.1）；de Leva 的數值附上對全文核對的紀錄（頁碼與表號）；`fvVideo` 在任何輸入下等級都是 `hidden`（測試）；沒填體重或身高時顯示「填體重、身高後顯示」而不是 0 或 NaN。
- **審查者要查**：力—速度的三個常數與單位；`fvSplits` 最後分段 < 25 m 時是不是拒絕；有沒有任何路徑把 `fvVideo` 的數字帶到摘要、CSV、紀錄或總結卡；飛行區的 `σ_t` 有沒有平面項；手算核對 T-FV1 的例子。

### P4 介面與整合

- **檔案**：`js/app/sprint-main.js`（拆出）、新增 `sprint-pose.js`、`sprint-calib-ui.js`、`sprint-result.js`、`sprint-freeze.js`、`sprint-compare.js`、`sprint-history.js`、`sprint-card.js`、`sprint-fv-ui.js`；`css/sprint.css`；`js/sports/sprint/manifest.js`（名稱、首頁文字、`uses`；**`status` 不動**）；`js/sports/sprint/export.js`（v2 的 CSV、摘要文字、紀錄；包住 v1 的 `sprintCsv`）；`tools/e2e_sprint.cjs`、`tools/e2e_sprint_v2.cjs`；`docs/sprint/PHONE_TEST.md`、`TEST_REPORT.md` 新增 v2 一節、`SPEC.md` 開頭加一行指向本文件。
- **內容**：第 2 節的首頁與流程（模式選單、標記放法、預設、身高與體重欄位、超廣角勾選）、第 9 節全部。可以先對著 P0 的樁檔與示範資料開工，P1–P3 合併後接上真的數字。
- **驗收**：
  1. `e2e_sprint.cjs` 既有 47 項仍通過（v1 的 `mode` 值不變；只有畫面上模式名稱的字串可以改，改了哪幾項列在報告）。
  2. `e2e_sprint_v2.cjs`：三種模式的示範各走到結果頁；9.1 的 13 個區塊在測試入口都存在；C1–C14 逐字存在於該出現的位置；禁用字串檢查；身高換算流程出現 C3 與 ±；`flyzone` 少一個標記會被拒絕並建議 `pass`；放法 (b) 點兩端；預設帶出正確的距離；對照（同模式可比、不同模式不可選、比例尺來源不同時長度類是「無法判定」）；歷史存取與重新整理；總結卡產生與「沒有數字時停用」；CSV 的欄位與空格；沒有 3D 時（`hasWorld = false`）不顯示人形；400×860 與 1280×900 不橫向溢出、沒有 console 錯誤、沒有對外請求。
  3. 上線分級（不是測試入口）下，結果頁與 CSV 沒有任何 `hidden` 的數字；`planned` 時選單沒有短跑、不載入它的檔案。
- **審查者要查**：有沒有任何數字沒經過 `estEl` 就畫出來；定格與 3D 有沒有帶出隱藏或估不準的數字；總結卡與複製摘要有沒有漏掉 C1；對照的結論是不是只有四種中性用語；體重、身高是不是只存在裝置上；身高換算和標記的結果在歷史裡有沒有被畫在同一條線上。

### 合併與審查

順序：P0 → P1、P2、P3、P4 各自的分支 → 整合者依 P1、P2、P3、P4 的順序合併、P4 接線 → 第一輪審查（逐條對照本文件；抽 5 個「估」的數字手算 ±）→ 修正 → 第二輪審查（重跑全部測試、手動改壞 10 處、400 px 版面、用語）→ `docs/SPORTS_STATUS.md` 維持「隱藏」並更新原因。

---

## 13. 第三方與授權

- **預設一行都不移植。** 第 4–8 節的數學都是簡單的幾何、最小平方與節段加權，照本文件重新推導、自己寫。
- 唯一預先同意可以移植的是 SprintLab `sprintMath.ts` 的 `fitSlopedGroundLine`（4.6 的穩健地面線），前提是 P2 判斷重寫比較費工；移植時連同它的測試案例一起搬。其他函式（`computeSegmentalCoM`、`computeForceVelocityProfile`、`findSubframeCrossing`、`analyzePoseBodyScale`、`smoothingSpline1D`、`METRIC_NORMS` 等）**不移植**：質心的係數要自己對原始文獻；它的力—速度是逐步迴歸，不是 Samozino 的指數擬合；它的範圍值沒有出處。
- 真的移植了任何一段：該檔案開頭放 MIT 授權全文與 `Copyright (c) 2025 Hadid`、註明來源檔與上游提交、列出移植了哪些函式與改了什麼；`docs/THIRD_PARTY.md` 加一列。
- 不論有沒有移植，P0 都在 `docs/THIRD_PARTY.md` 加一段「參考的開源專案（沒有隨網站發布它的程式碼）」：SprintLab，MIT，© 2025 Hadid，https://github.com/mvch1ne/sprintlab ，參考了功能範圍與數個做法（橫線與腳的路徑取交點、體型梯度、位移積分的一致性檢查）。
- 不加任何第三方元件或模型。

---

## 14. 要請使用者決定的事（括號內是這份規格採用的預設）

1. **體重與身高欄位**要不要加？（加；選填；只存在裝置上。身高給比例尺檢查與身高換算，體重只給力—速度。）
2. **由影片推力—速度**要不要顯示？（不顯示；只提供「由你輸入的分段時間計算」。）這個計算卡本身要不要？（要，等級是估計 ±。）
3. **身高換算（不放標記）**要不要提供？（做好，但要等 11.4 的 H 項通過才出現在選單；出現後每個距離與速度都帶約 ±8 %。）
4. **兩腳的稱呼**：姿勢模型在側面常把左右對調。（稱「奇數步的腳／偶數步的腳」，使用者可以選填第一步是左或右。）
5. **分段與速度以質心還是髖為準？**（質心，並加說明 C5、C14；v1 以髖為準的欄位保留在資料裡。）
6. **飛行區的預設長度**（10 m；可選 5 m、20 m，20 m 要 4K 原檔）。
7. **模式與指標的中文名稱**：「起跑與加速／飛行區計時／途中跑」「觸地時間／騰空時間／著地距離／支撐比例／騰空÷觸地／兩腳差」。（如上；有慣用說法請指定。）
8. **跑道預設**的清單（4.4 的五項；分道寬不用）。
9. **合理性檢查的範圍**要不要依年齡或水準分組？（不分，一組寬的範圍。）
10. **驗證影片**：誰拍、什麼時候拍？需要的是 11.4 的清單（固定側面、240 fps、皮尺量過的標記、≥ 2 位跑者、三種模式；最好同時有光柵）。（沒有影片之前整個運動維持隱藏。）
11. 要不要允許把**合成資料**以外的衍生數字放進 `tests/fixtures/`？（不允許。）
12. 性別要不要當成質心模型的輸入？（不要；用兩組係數的平均並把差異列入誤差。）
13. RTMPose 的可行性研究有結果之後，要不要另開規格把它加成第二個姿勢來源？（要另開；它需要自己的 11.4。）

---

## 15. 文獻

### 15.1 規劃者已在 PubMed 逐篇查到（題名、期刊、卷頁相符；摘要內容和本文件的用法相符）

| 引用 | 文章 | DOI |
|---|---|---|
| Samozino et al. 2016 | A simple method for measuring power, force, velocity properties, and mechanical effectiveness in sprint running. Scand J Med Sci Sports 26(6):648–658 | [10.1111/sms.12490](https://doi.org/10.1111/sms.12490) |
| Morin et al. 2019 | A simple method for computing sprint acceleration kinetics from running velocity data: Replication study with improved design. J Biomech 94:82–87 | [10.1016/j.jbiomech.2019.07.020](https://doi.org/10.1016/j.jbiomech.2019.07.020) |
| Arsac & Locatelli 2002 | Modeling the energetics of 100-m running by using speed curves of world champions. J Appl Physiol 92(5):1781–1788 | [10.1152/japplphysiol.00754.2001](https://doi.org/10.1152/japplphysiol.00754.2001) |
| Haugen et al. 2020 | Power-Force-Velocity Profiling of Sprinting Athletes: Methodological and Practical Considerations When Using Timing Gates. J Strength Cond Res 34(6):1769–1773 | [10.1519/JSC.0000000000002890](https://doi.org/10.1519/JSC.0000000000002890) |
| Fornasier-Santos et al. 2022 | Sprint Acceleration Mechanical Outputs Derived from Position- or Velocity-Time Data: A Multi-System Comparison Study. Sensors 22(22):8610 | [10.3390/s22228610](https://doi.org/10.3390/s22228610) |
| Romero-Franco et al. 2017 | Sprint performance and mechanical outputs computed with an iPhone app: Comparison with existing reference methods. Eur J Sport Sci 17(4):386–392 | [10.1080/17461391.2016.1249031](https://doi.org/10.1080/17461391.2016.1249031) |
| Bezodis et al. 2012 | Measurement error in estimates of sprint velocity from a laser displacement measurement device. Int J Sports Med 33(6):439–444 | [10.1055/s-0031-1301313](https://doi.org/10.1055/s-0031-1301313) |
| Slawinski et al. 2017 | How 100-m event analyses improve our understanding of world-class men's and women's sprint performance. Scand J Med Sci Sports 27(1):45–54 | [10.1111/sms.12627](https://doi.org/10.1111/sms.12627) |
| de Leva 1996 | Adjustments to Zatsiorsky-Seluyanov's segment inertia parameters. J Biomech 29(9):1223–1230 | [10.1016/0021-9290(95)00178-6](https://doi.org/10.1016/0021-9290(95)00178-6) |
| Needham et al. 2021 | Can Markerless Pose Estimation Algorithms Estimate 3D Mass Centre Positions and Velocities during Linear Sprinting Activities? Sensors 21(8):2889 | [10.3390/s21082889](https://doi.org/10.3390/s21082889) |
| Van Hooren et al. 2023 | The accuracy of markerless motion capture combined with computer vision techniques for measuring running kinematics. Scand J Med Sci Sports 33(6):966–978 | [10.1111/sms.14319](https://doi.org/10.1111/sms.14319) |
| Sih et al. 2001 | Correcting out-of-plane errors in two-dimensional imaging using nonimage-related information. J Biomech 34(2):257–260 | [10.1016/s0021-9290(00)00185-8](https://doi.org/10.1016/s0021-9290(00)00185-8) |
| Weyand et al. 2000 | Faster top running speeds are achieved with greater ground forces not more rapid leg movements. J Appl Physiol 89(5):1991–1999 | [10.1152/jappl.2000.89.5.1991](https://doi.org/10.1152/jappl.2000.89.5.1991) |
| Hunter et al. 2004 | Interaction of step length and step rate during sprint running. Med Sci Sports Exerc 36(2):261–271 | [10.1249/01.MSS.0000113664.15777.53](https://doi.org/10.1249/01.MSS.0000113664.15777.53) |
| Hunter et al. 2005 | Relationships between ground reaction force impulse and kinematics of sprint-running acceleration. J Appl Biomech 21(1):31–43 | [10.1123/jab.21.1.31](https://doi.org/10.1123/jab.21.1.31) |
| Nagahara et al. 2014a | Kinematics of transition during human accelerated sprinting. Biol Open 3(8):689–699 | [10.1242/bio.20148284](https://doi.org/10.1242/bio.20148284) |
| Nagahara et al. 2014b | Association of acceleration with spatiotemporal variables in maximal sprinting. Int J Sports Med 35(9):755–761 | [10.1055/s-0033-1363252](https://doi.org/10.1055/s-0033-1363252) |
| von Lieres und Wilkau et al. 2020 | Phase analysis in maximal sprinting: an investigation of step-to-step technical changes between the initial acceleration, transition and maximal velocity phases. Sports Biomech 19(2):141–156 | [10.1080/14763141.2018.1473479](https://doi.org/10.1080/14763141.2018.1473479) |
| Bezodis et al. 2008 | Lower-limb mechanics during the support phase of maximum-velocity sprint running. Med Sci Sports Exerc 40(4):707–715 | [10.1249/MSS.0b013e318162d162](https://doi.org/10.1249/MSS.0b013e318162d162) |
| Bezodis et al. 2019 | The Biomechanics of the Track and Field Sprint Start: A Narrative Review. Sports Med 49(9):1345–1364 | [10.1007/s40279-019-01138-1](https://doi.org/10.1007/s40279-019-01138-1) |
| Mero et al. 1992 | Biomechanics of sprint running. A review. Sports Med 13(6):376–392 | [10.2165/00007256-199213060-00002](https://doi.org/10.2165/00007256-199213060-00002) |
| Haugen & Buchheit 2016 | Sprint Running Performance Monitoring: Methodological and Practical Considerations. Sports Med 46(5):641–656 | [10.1007/s40279-015-0446-0](https://doi.org/10.1007/s40279-015-0446-0) |
| Balsalobre-Fernández et al. 2017 | The Validity and Reliability of an iPhone App for Measuring Running Mechanics. J Appl Biomech 33(3):222–226 | [10.1123/jab.2016-0104](https://doi.org/10.1123/jab.2016-0104) |
| Exell et al. 2012 | Implications of intra-limb variability on asymmetry analyses. J Sports Sci 30(4):403–409 | [10.1080/02640414.2011.647047](https://doi.org/10.1080/02640414.2011.647047) |
| Haugen et al. 2018 | Kinematic stride cycle asymmetry is not associated with sprint performance and injury prevalence in athletic sprinters. Scand J Med Sci Sports 28(3):1001–1008 | [10.1111/sms.12953](https://doi.org/10.1111/sms.12953) |
| Robinson et al. 1987 | Use of force platform variables to quantify the effects of chiropractic manipulation on gait symmetry. J Manipulative Physiol Ther 10(4):172–176 | PubMed 上沒有 DOI（PMID 2958572） |

查到但只當背景、沒有在正文引用：Haugen et al. 2019（Sprint running: from fundamental mechanics to practice—a review. Eur J Appl Physiol 119:1273–1287，[10.1007/s00421-019-04139-0](https://doi.org/10.1007/s00421-019-04139-0)）；Cross et al. 2017（Methods of Power-Force-Velocity Profiling During Sprint Running: A Narrative Review. Sports Med 47(7):1255–1269，[10.1007/s40279-016-0653-3](https://doi.org/10.1007/s40279-016-0653-3)）。

注意：上表是「文章存在、摘要和用法相符」。**凡是本文件引用的具體數字**（例如 Needham 的 ±0.26 m/s、Bezodis 2012 的 +0.41 m/s、Romero-Franco 的 0.007–0.015 s、Van Hooren 的 RMSE、Haugen 2020 的 20 m 結論、Fornasier-Santos 的 4.8–12.9 %）都出自摘要，可以直接核對；出自全文的（力—速度的常數、de Leva 的表）另列在下面。

### 15.2 待核對（規劃者沒有查到原文或沒把握；整合者核對後才可以寫進介面或程式註解）

| 項目 | 本文件怎麼用 | 要核對什麼 |
|---|---|---|
| de Leva 1996 表 4 的數值 | 6.4 的質量比例與質心位置；4.5 的 `K` 範圍 0.75–0.79 | 全文的表；男女兩組；節段端點的定義和 MediaPipe 關節點的對應 |
| Samozino et al. 2016 的常數 | 第 7 節的 `ρ`、`A_f`、`C_d = 0.9` | 全文的式子與係數（摘要裡沒有） |
| Morin et al. 2019 有沒有用時間位移參數 | 第 7 節的 `d` | 全文；沒有的話在程式註解寫「我們自己的延伸」 |
| Drillis & Contini 1966（常由 Winter《Biomechanics and Motor Control of Human Movement》轉引） | 4.5 的 `K = 0.77` | 節段長度對身高的比例；原始報告不在 PubMed |
| Alexander 1989（Physiol Rev，題名卷頁不確定） | 6.1 `duty` 的出處 | 是否為合適的出處；查不到就只寫「步態的標準描述量」 |
| Flanagan & Comyns 2008（Strength Cond J） | 6.1 `fcRatio`、C13 的名稱出處 | 期刊不在 PubMed；題名、卷頁 |
| 世界田徑規則裡欄架間距與接力區的條號 | 4.4 的預設距離（13.00／8.50、13.72／9.14、30 m、10 m）；只在測試入口 | 現行規則的條號與數值。2026-12-29 讀到第三方網站轉載的規則文字（atletiekregels.nl，沒有標版本），欄架與 30 m 接力區的數值相同；**官方現行版沒有讀到**，10 m（110 m 欄與 100 m 起跑線）規則裡沒有直接寫，所以仍是待核對 |
| 人類短跑的峰值速度（約 12.3–12.4 m/s） | 第 8 節速度上限 12.5 m/s 的理由 | 出處與數字 |
| Robinson et al. 1987 的對稱指數式子；Hunter et al. 2004 的著地距離用的是腳尖 | 6.1 `asym`、6.2 `tdDist` | 兩者摘要裡都沒有寫，要對全文 |
| BlazePose（Bazarevsky et al. 2020，arXiv）、RTMPose（Jiang et al. 2023，arXiv） | 第 1、3 節的模型名稱 | arXiv 編號與題名（不在 PubMed） |

---

## English summary

**Scope.** v2 adds `flyzone` and `pass` modes, a calibration layer (three marker placements, track presets, athlete-height scale, out-of-plane and yaw terms), a segmental CoM speed curve, stride metrics, 2D angles, asymmetry, plausibility flags and a force–velocity calculator. Every number carries a propagated ±; gates depend on frame rate, scale quality (no lengths above 10 % scale error), sample size and pose source. Nothing is ported from SprintLab by default.

**Packages.** P0 integrator (contract, stubs, golden snapshot of v1) → P1 temporal/stride/angles/asymmetry/sanity + synth shapes; P2 calibration, modes, pose-source adapters; P3 CoM, splits, fly zone, F–V; P4 UI, comparison, history, card, CSV, e2e. One file, one owner.

**Headline gates (after real-footage validation; the manifest stays `planned`, so nothing is shown today).** Contact/flight: measure ≥ 200 fps, estimate 100–199, clip mean only 50–99, hidden below. Step time/frequency: measure ≥ 100, estimate 50–99, mean only below. Step length: estimate at any fps (± ≈ 2 % with markers, ≈ 8 % with height scale). Touchdown distance, duty factor, flight/contact ratio, asymmetry, TD/TO angles: estimate ≥ 100 fps, with absolute ± caps. CoM speed curve: estimate ≥ 50 fps. Fly time/speed: estimate ≥ 24 fps. F–V from video: hidden (a fixed phone cannot see ≥ 25 m); F–V from user-entered splits: estimate.

**To verify.** de Leva table values; Samozino aerodynamic constants; Morin 2019 time shift; Drillis & Contini ratio (K = 0.77); Alexander 1989; Flanagan & Comyns 2008; World Athletics hurdle/relay distances; peak human sprint speed; BlazePose/RTMPose arXiv ids; Robinson 1987 formula and Hunter 2004 toe-based touchdown distance. Twenty-eight citations were confirmed in PubMed.

**Open-question defaults.** Optional mass/height (device only); no video F–V; height calibration unlisted until validated; feet named odd/even; CoM for speed and splits; 10 m fly zone; one wide plausibility range; no sex input.

---

## 實作紀錄

### P0（契約、樁檔、黃金快照）

- **黃金快照**：在改 `session.js`、`synth.js` 之前，從 `git archive d477b75` 解開的資料夾產生。`sprint-golden.test.mjs` 的寫入模式會把來源的六個 v1 檔和 `d477b75` 的 git blob 比對，不同就拒絕寫入；`golden.json` 記著這六個 blob。內容是 8 個種子 × 4 種幀率 × `start`／`fly`，加上 `demoSprint` 的 4 種幀率與 14 個其他分支（偏轉、對調、漏步、手動修正…），每一組存影格、真值、4 種分析（含 CSV、摘要文字、紀錄）的雜湊與幾個看得懂的數字。
- **第 10 節補了原本沒寫的部分**：`keypointSigma`、`strideSummary`、`startMetrics` 三個函式（`σ_kp`、摘要、起跑欄位原本沒有歸屬，都給 P1）；`anglesAt` 要知道是哪一隻腳與跑的方向；`summary`、`quality`、`com.level` 的欄位；標記的放法欄位；拒絕時的形狀。`steps` 是每次觸地一項，最後一項沒有騰空、步的時間、步長。
- **`calib.v1Ground`**：`buildCalib` 要餵給 v1 的地面（`opts.ground`），`session-v2.js` 用完就拿掉。放法 (a) 給 `null` 時 v1 自己算，逐位相同。`opts.ground` 是 `ok: false` 但有 `groundY` 時，v1 只拿它找觸地、不給長度（4.6 的 `none` 要用）。
- **5.2 第 4 條的「`maxRel` 設成無限大」做不到**：共用的 `est` 不接受 `Infinity`（會退回 30 %），值剛好是 0 時相對誤差也是無限大。`gateEst` 自己用絕對上限決定 `show`；各包不要自己設 `maxRel`。
- **身高換算另有一個閘門鍵 `heightScale`**（11.4 的 H 項）：上線分級是 `hidden`，這時連 `base`（v1 的結果）也不給長度。
- **幀率**：閘門容許 0.5 fps，所以 23.976 算 24；但 v1 的 `analyzeSprint` 是 < 24 就拒絕，而且先跑，所以 23.976 fps 目前仍然被拒絕。照「v1 不改」保留，要不要放寬由整合者決定。
- **沒有腳點的姿勢來源**：`base` 是 `null`、沒有步，只算質心；軀幹角目前掛在每一步上，所以也沒有。
- **樁檔**：檔頭有【樁檔】記號的檔案，契約測試會檢查它的指標全部是 `hidden`；換成真的時把那個記號拿掉。樁檔的 `scaleRel` 是 `NaN`，閘門因此擋下 v2 的所有長度。
- **改壞清單**：P0 自己的清單是 `sprint-mutation-p0.mjs`（`gates.js` 的每一個鍵、`session-v2.js` 的遮蔽、`session.js` 的兩個選項）；遮蔽用假的模組檢查，不受 P1–P3 進度影響。P1–P3 的清單還是空的時候，合計數量的測試標成 `todo`。

### P1（時間與步態、角度、兩腳差、合理性、非理想形狀）

合成資料的數字：開發時看的是種子 101–140、1001–1040；模型定案後用沒看過的種子 5001–5040 重跑，下面的數字都是這一組（之後只改了比例尺誤差的抽籤方式與測試本身，沒有改模型）。`GAP_RANGE`、`QUICK_SEC`、`STILL` 三個界線是看著第一組種子訂的。

**和規格不同的地方（與理由）**

- **5.1 的 `b_TD`、`b_TO`**：固定的 5、4 毫秒太小。v1 用高於門檻的影格直線外推，腳在門檻以下怎麼走看不出來；著地前減速差 −20 毫秒、離地前先抬腳尖差 −23 毫秒（真實影片的離地平均早 25 毫秒）。改成 `√(固定值² ＋ τ²)`，`τ`＝門檻高度 ÷ 這支影片腳通過門檻的垂直速度（各次觸地的中位數，上限 0.03 秒），約 11–12 毫秒。所以觸地、騰空的 ± 約 0.022 秒，不是 6.1 預期的 0.007–0.009；`duty` 約 ±17 %、`fcRatio` 約 ±30 %，**`fcRatio` 幾乎都被 30 % 上限擋下（網格裡只顯示 1 %）**。
- **每個事件各自的誤差**除了 `0.5 ÷ fps`，再加外推直線的標準誤、地面線 2 像素換成的時間、比中位數多出來的 `τ`。步的時間 240 fps 約 ±0.010 秒（6.1 預期 ±0.003）。
- **可疑的步不給數字**（漏一次著地、左右對調、一次觸地被遮擋拆成兩段、看不到腳從空中下來）：這種錯不是高斯誤差，± 涵蓋不了。平均只用其餘的步並寫在 `note`；可用的不到 3 步就不給。平均步頻因此是「可用的步的平均」，沒有可疑的步時和規格的式子相同。
- **`σ_foot` 的下限 0.01 → 0.02 公尺**：真實影片的腳尖關節點誤差約 2.4 % 身高（`POSE_FEASIBILITY.md` P5），取一半。合成的 `kpBias` 也取同樣大小，所以這一項的涵蓋率是循環的，要靠 11.4 的 C 項。
- **角度的時刻**：著地、離地用在該時刻轉折的兩段直線，觸地中點用二次曲線（一條直線在角速度突然改變時會偏 2–3°）；± 另外加各影格的殘差；支撐腳的腳尖跳開的影格不用。
- **兩腳差**：趨勢和兩腳差用最小平方一起解，兩種模式都做（先去趨勢再平均，會把交替序列的一部分真差異去掉）。量測誤差只算每步各自獨立的部分；歪掉的地面線由趨勢吸收。
- `start.trunkAtClear` 改成偏離鉛直的角度（和 6.3 相同）；v1 的同名欄位是離水平的仰角。
- 新增的 `UNCERT_DEFAULTS`：`edgeSec`、`edgeMaxSec`、`onsetSec`、`feetDepthM`。`strideMetrics` 的觸地多吃一個選填的 `edge`，`anglesAt` 多一個選填的 `sigmaT`，`sanityCheck` 多一個選填的 `{ heightM }`；要整合者改 `session-v2.js`（見 `PLATFORM_REQUESTS.md`）。
- 合理性檢查：每一種「只給平均」的幀率另外檢查平均值（`step: null`）。騰空的下限在起跑前兩步是 −0.05，其餘是 0。
- 生成器在 11.1 之外多了 `toePeel`、`kpBias`、`rollDeg`、`contactAsym`。`toePeel` 0.04 重現離地早 21–24 毫秒；`real`（全部一起開）是最接近真實影片的一組。

**門檻**

| 編號 | 結果 |
|---|---|
| T-CNT | 達到（8 種子 × 4 幀率 × 起跑／途中；`flyzone` 與 `pass` 是同一組影格） |
| T-EVT | 起跑 240 fps 0.0058、120 fps 0.0103 秒，達到；途中 120 fps 0.0087 達到、**240 fps 0.0070 沒達到**（v1 的偵測，不改） |
| T-LEN | **沒達到**：≥ 120 fps 最大 0.034 公尺（v1 已知的一個種子），途中 60、30 fps 0.034、0.044 |
| T-ANG | 時刻已知時達到（節段 ≤ 2.7°、關節 ≤ 4.8°）；**在程式找到的時刻沒達到**：著地大腿 3.6°／5.6°（240／120 fps）、小腿 3.0°（剛好超過）／3.7°、髖 5.5°／6.3°；觸地中點大腿 6.3°、膝 8.8°（起跑 120） |
| T-TDD | 起跑 0.034 公尺達到；**途中 0.048 沒達到**（著地時刻差 7 毫秒 × 8.5 m/s） |
| T-ASY | 規定的 8 個種子達到；60 個種子時方向 56/57、涵蓋 55/57，結論沒有說反過；真值 0 % 時 54/56 回報分不出 |
| T-SAN、T-GATE | 達到 |
| T-COV | 網格合計與每一種幀率全部 ≥ 90 %（最低 95 %）。**單獨看時沒達到**：`landingCurv` 1 的觸地 76、騰空 71、支撐比例 55 %；全部形狀一起開的步長 88、平均步長 88、每步速度的平均 87、平均速度 86、觸地中點膝角 57、髖角 82 %；平均步頻在界線上（89.7–92 %） |

偏保守（± 超過均方根誤差 3 倍）：軀幹三個時刻、觸地中點大腿、離地膝角——模型下限 3°、5° 是給真實影片的，合成資料沒有這種偏差。

**真實影片（三支本機影片、已經算好的 MediaPipe 關節點、凍結的標註；模型定案後才跑，跑完另外印一次細節找原因，沒有調整）**：對得到標註的事件，時刻誤差在 2σ 內：240 fps 義肢影片 19/20、固定側面 30 fps 15/15、斜角 30 fps 10/10。但是可疑的步的規則把幾乎所有的步都擋掉：程式找到的 26 次觸地裡只顯示 1 個步的時間（差 0.038 ± 0.015 秒，不在 2σ 內）和 4 個觸地時間（3 個在 2σ 內）。固定側面那支 8 步全部不給，主要原因是 30 fps 時看不出腳有沒有從空中下來（外推只有 2 格）。**安全但幾乎沒有用**；`eventSeen` 在 < 75 fps 可能應該不判斷，但那是看到這三支影片之後的想法，沒有改，要用新的影片決定。

### P2（校正、模式、姿勢來源）

**照規格做、另外要知道的**

- `calib.toMeters` 在放法 (a) 直接就是 v1 的 `toMeters`（逐位相同）；`toM(x, y)` 是把點垂直投影到地面線、取垂足的 x 再換算。
- `D` 的定義：全部標記都是同一側的 (c) 時，是鏡頭到**標記那條分道線**的垂直距離；其他情況是到跑者跑的那條線。介面（P4）要照這個說明。沒填時 (c) 用視角假設（±20 %），所以「沒有 `D` 可用」只剩算不出數字的情況。
- 平面修正是逐個標記做（把標記在自己平面上的位置換到跑者的平面），長度就是乘 `(D − Δz) ÷ D`，而且有偏轉、放法混用時也成立。
- 身高換算的公尺數沿跑的方向遞增；有標記時照標記填的距離。
- 比例尺 10 % 的檢查要知道著地位置，所以找到觸地之後才做。
- 跑道預設拆成 6 筆（欄架的「起跑線→第一欄」「欄間」各一筆）；距離、分道寬、`K` 的「待核對」註解都在程式裡。

**和規格不同的地方**

1. **體型梯度（4.2）**：「像素長度 ∝ 1/深度」只對直立的節段成立；沿跑道方向的分量是 1/深度²。照原式，合成資料上 5° 的偏轉會估成 7.8°。改成先把水平分量補回來再算，反覆到不變（5° → 5.2°、8° → 8.3°）。
2. **身高換算（4.5）**：`公尺每像素 = K × 身高 ÷ S_fit(x)` 是身體的放大率；鏡頭偏轉時，沿地面的比例尺是 `K × 身高 × S(cx) ÷ (S(x)² × cos ψ)`。偏轉 0 時兩式相同；偏轉 10° 時原式在畫面邊緣差約 10 %，過不了 T-CAL4。`S_fit` 的斜率誤差因此以兩倍計入 ±。
3. **標記項（5.1）**：2 個標記時就是規格的式子；3 個以上時投影變換的端點與外插處不準得多（正對、等距三點時約 `√(6u² + 0.5)` 倍），所以改用 `propagate` 對每個標記的位置與距離傳遞。T-COV 的格子裡 3 個標記平均約 ±3–4 %，不是規格預期的 2 %。
4. **偏轉項（4.2）**：取 `|tan θ|` 和「離標記中點多遠」兩者大的；標記不在畫面中央時，只看離中央多遠會低估。
5. **放法 (b) 的平面項**：交點靠腳尖點在畫面上的高低決定。腳尖點比真正貼地處高 2 cm，在 D = 8 m、鏡頭高 1 m 時等於側向差 0.16 m；照原本的 0.10 m，2 個標記的 ±2σ 涵蓋率掉到 88 %（高 3 cm 時 64 %）。加了一項 `toeSdM = 0.02 m`（**暫定，沒有真實資料**，11.4 的 C 項要量）。
6. **多一條拒絕**：(b) 的交點落在橫線很外面（線長的 1.5 倍以上）時不給長度（`cross_miss`），不退回中點；中點在那種情況會差 10 % 以上。踩在兩端之外一點時照算、給警告。
7. **T-CAL1、T-CAL2、T-CAL4、T-COV 測的是校正本身**：用真的著地點換算步長。v1 找到的著地點自己有最多約 0.05 m 的誤差（T-LEN 屬於 P1），單步另外可以差到 2–3 %。

**合成資料**：`synth.js` 的腿在擺動與推蹬末期會拉長到 1.8 m，身高換算與體型梯度沒有辦法用；`synth-calib.js` 把腿縮回真正的長度（只動膝與踝，不動腳）。這表示這兩項**只在節段長度固定的假人上測過**。

**門檻（合成資料）**

| 編號 | 結果 |
|---|---|
| T-CAL1 | 達到：偏 ±0.3 m，每一步 ≤ 1.5 %（不修正 > 3 %） |
| T-CAL2 | 達到：修正後 ≤ 1.5 %；不修正 ≥ 6 %，兩側方向相反 |
| T-CAL3 | 達到：傾斜 ±3°，`toM` 的髖 ≤ 0.02 m |
| T-CAL4 | 達到：≤ 3 %；偏轉 ±10° ≤ 5 %（跑者在畫面中間 80 % 時；跑滿整個畫面會先碰到「兩端相差 > 20 %」的拒絕） |
| T-CAL5 | 達到：每條都有觸發與不觸發 |
| T-GATE（10 %） | 達到：只有平面項、D = 1.505／1.495 m 兩側 |
| T-COV（步長的比例尺部分） | 達到：每一組 94.7–100 %；± 是均方根誤差的 1.1–1.7 倍。比例尺 > 10 % 而被拒絕的影片不算在內。P1 新的非理想形狀還沒有合併，這裡用的是 `landingCurv`、`swingScale` 與腳尖點高 2 cm |

**沒有解決的**：23.976 fps（見 `PLATFORM_REQUESTS.md`；放寬之後 0.12 秒的觸地會漏掉，建議先不要放寬）；由右往左跑時 v1 的速度是負的（同上）。

### P3（質心、速度曲線、分段、飛行區、力—速度）

- **對全文核對的數值**（15.2 前三項；整合者可以照這裡複查）：
  - **de Leva 1996 表 4**（第 1228 頁）：讀了全文的掃描頁，男女兩組的質量與質心位置逐格核對。6.4 裡規劃者記得的男性質量全部正確（前臂＋手 2.23 ＝ 1.62 ＋ 0.61）。`com.js` 的軀幹用表第二部分的「兩肩中點 → 兩髖中點」（質心 37.82／43.10 %），小腿用「膝 → 踝關節中心」（43.52／43.95 %），因為這兩組端點才對應姿勢模型的點。頭用兩耳中點代替質心是我們自己的近似；真正的關節點和關節中心差多少沒有資料。
  - **Samozino 2016 的常數**：讀了 HAL 的公開全文（hal-01389134）。`k = 0.5·ρ·A_f·C_d`（式 8）、`ρ`（式 9，1.293 kg/m³、760 Torr、273 ÷ (273 + T)）、`A_f`（式 10）、`C_d = 0.9`（正文，引自 van Ingen Schenau et al. 1991）、RF（式 12）、t > 0.3 s、760 Torr 與 20 °C 都和第 7 節相同。
  - **時間位移 `d`：仍然「待核對」**。Morin 2019 的全文沒有讀到。間接證據：Fornasier-Santos et al. 2022（公開全文，2.3 節）寫的 `v(t) = v_max·(1 − e^{−(t − d)/τ})` 註明出自 Morin 2019。Samozino 2016 的式子沒有 `d`。|d| ≤ 0.3 s 與「t < d 時位置是 0」是我們自己的延伸。
- **第一個動作的 σ 用 0.043 秒**，不是 6.1 表裡的 0.03：`TEST_REPORT` 第 6 節的偏差是單邊的 0.02–0.06 秒（均方根 0.042），再合併 0.01。用 0.03 時整體涵蓋率也過（99 %），但「所有非理想形狀同時打開」那一格只有 89.6 %。`splitStart` 的 ± 因此約 0.047 秒，在 6.2 預期的 0.03–0.06 內。P1 的 `startMetrics` 若用別的值，兩邊要由整合者統一。
- **飛行區的 ±**：6.2 寫的「±0.010 秒、±1 %」只在放法 (b)（`σ_Δz` = 0.10 m）成立；放法 (a)（0.15 m）、D = 12 m 是約 ±0.016 秒、±1.4 %，主要是平面項。`σ_x` ＝ 點選 2 像素 ⊕ `σ_com`。
- **校正要給 `parts.plane`**：沒有給時分段與飛行區的 ± 算不出來，數字不顯示（不當成 0）。`splitStart` 的平面項用「標記離標記範圍中點的距離」代替離鏡頭正對處的距離。
- **補洞**補的是「相對髖的位置」：直接補畫面位置時，影片開頭看不到的手臂會停在原地，質心偏好幾公分。可見度 < 0.5 當成看不到（和 4.5 相同，暫定）。真實側面影片裡遠側手腳若長時間低於 0.5，會有不少影片改用髖、因此沒有 `tdDist`；門檻要用真實影片定。改用髖時 `σ_com` 與速度的 ± 各加 0.15（6.2 的粗估）。兩耳看不到時整支改用鼻子，不逐格換。沒有腳點的姿勢來源把腳的質量放在腳踝。
- **`fvSplits` 的 ± 另外加了模型誤差**（整合者決定；第 7 節原本只傳遞分段時間與起點）。真實的加速不是單一指數時，10／20／30 m 分段的 F0、P_max 中位數偏低約 7 %，傳遞出來的 ± 只有約 3.5 %、2.2 %。現在的 ± ＝ 傳遞的 ± ＋ 模型誤差，**直接相加**，不會隨分段數變小：F0 11 %、V0 5 %、P_max 9 %、S_fv 13 %、RF_max 10 %、D_RF 11 %（`FV_MODEL_REL`，暫定）。
  - 大小的來源：T-FV3「不是單一指數」的跑者，在五種分段、`v_max` 8–10、`τ` 1–1.5 之下最大的偏差，往上取到 1 %。起動慢和兩個時間常數對 V0、D_RF 的偏差方向相反，所以兩個成分也各自單獨算，三者取最大。**第一版只看合起來的形狀（V0 2 %、D_RF 7 %），沒用過的形狀裡 V0 的涵蓋率只有約 90 %（換種子時 89–93 %），所以改成這樣**；也就是說這個取法是看過那一組結果之後才定的。
  - T-FV2 改成單一指數、定大小用的形狀、四種沒用過的形狀各跑兩種分段：六項 × 12 種情況的涵蓋率都 ≥ 99.7 %。
  - 結果的 ±（10／20／30 m；`v_max` 9.5、`τ` 1.3）：F0 14.5 %、V0 6.7 %、P_max 11.2 %、S_fv 18.1 %、RF_max 11.8 %、D_RF 15.6 %，都在 30 % 上限內，所以會顯示。真值剛好是單一指數時，± 是實際均方根誤差的 3.0–6.9 倍，屬於「偏保守」。
  - 這一項只有模擬的依據；真的大小要用測力板或雷達的資料才知道。每一項的 `note` 都寫明。
- **體重 20–250 kg、身高 1–2.5 m 以外當成沒填**（例如身高填公分）。力對速度的直線取到 98 % `v_max`（約 5 秒），和輸入涵蓋多長無關。
- **`fvVideo`**：`fvFromVideo()` 不論輸入是什麼都只回傳 `hidden`、沒有數字；影片分析的模組都不 import `fv.js`（測試）。
- **合成資料**：`synth-run.js` 把 `synth.js` 的關節點反投影回世界座標再改，所以沒有動 P1 的檔。質心真值的節段表另外打一份、小腿用不同的端點、每節的質量與質心位置再擾動 ±10 %。非理想形狀在這裡另有一份（`osc`、`kpCorr`、`occlude`、`jitterT`、`dropT`、`blurLag`、`zDrift`、`armGone`），和 P1 之後加的參數互不相干。沒有拿任何一組資料調估計方法；第一個動作的 σ 見上。
- **數字**（全部合成資料；「非理想」＝所有形狀同時打開）：

| 項目 | 門檻 | 理想 | 非理想 |
|---|---|---|---|
| T-COM 同一組參數／不同參數（均方根最大） | 0.02／0.04 m | 0.003／0.013 m | 0.008／0.013 m（不含時間戳抖動：那是時間標錯，放在下面幾項） |
| T-SPD（120 fps） | 0.15 m/s | 0.090 | 0.101 |
| T-SPL（120 fps） | 0.010 s | 0.0056 | 0.0051 |
| T-FLY 時間，≥ 120／60／30 fps | 0.010／0.020／0.020 s | ≤ 0.001 | 0.0024／0.0048／0.0123 |
| T-FLY 速度 | 1.5 % | ≤ 0.1 % | 1.1 % |
| T-FV2 涵蓋率（六項最低；理想＝單一指數，非理想＝不是單一指數） | 90 % | 100 % | 99.7 % |

  T-COV（2σ 涵蓋率；標記點歪 2 像素、跑者偏離標記線 σ = 0.15 m）：`comSpeed` 99.8 %、`splitSeg` 98.7 %、`splitStart` 99.9 %、`flyTime` 100 %、`flySpeed` 100 %；平均的 ± 是實際均方根誤差的 1.1–2.2 倍，沒有「偏保守」（3 倍以上）的項目。
- **T-FV3**（`node tests/unit/sprint-fv-mc.mjs`，每列 300 次；中位數［5, 95 百分位］）。單一指數的六列和規劃時的表一致（差 1–4 個百分點，亂數不同）；另加「不是單一指數」（兩個時間常數、起動 0.1 秒內加速度才升到最大）：連擬合 `d` 之後都有系統偏差，所以規劃時的數字確實偏樂觀，`fvVideo` 隱藏的結論不變。

| 真值 | 情況 | F0 | V0 | P_max | S_fv |
|---|---|---|---|---|---|
| 單一指數 | 影片 10 m、標記、不擬合 d | +10 %［−3, +23］ | −7 %［−15, +3］ | +3 %［−8, +13］ | +17 %［−3, +43］ |
| 單一指數 | 影片 10 m、標記、擬合 d | +0 %［−9, +10］ | +0 %［−8, +10］ | +1 %［−10, +12］ | −0 %［−15, +15］ |
| 單一指數 | 影片 10 m、身高換算（8 %）、擬合 d | −0 %［−14, +16］ | +1 %［−16, +17］ | +3 %［−24, +32］ | −0 %［−15, +15］ |
| 單一指數 | 影片 30 m（單一手機做不到）、擬合 d | +0 %［−5, +6］ | −0 %［−5, +6］ | −0 %［−10, +12］ | −0 %［−3, +3］ |
| 單一指數 | 分段 10／20／30 m、每點 ±0.01 s | −0 %［−4, +5］ | +0 %［−2, +2］ | −0 %［−2, +2］ | −1 %［−6, +7］ |
| 單一指數 | 分段 2.5／5／7.5／10 m、每點 ±0.01 s | −0 %［−7, +7］ | +1 %［−8, +12］ | +0 %［−4, +6］ | −1 %［−16, +17］ |
| 不是單一指數 | 影片 10 m、標記、不擬合 d | +0 %［−12, +14］ | −4 %［−13, +8］ | −3 %［−14, +8］ | +5 %［−18, +28］ |
| 不是單一指數 | 影片 10 m、標記、擬合 d | +3 %［−6, +13］ | −5 %［−12, +2］ | −2 %［−13, +8］ | +9 %［−5, +23］ |
| 不是單一指數 | 影片 10 m、身高換算（8 %）、擬合 d | +4 %［−12, +20］ | −5 %［−19, +8］ | −3 %［−28, +27］ | +9 %［−5, +23］ |
| 不是單一指數 | 影片 30 m（單一手機做不到）、擬合 d | −5 %［−11, +0］ | +0 %［−5, +5］ | −5 %［−15, +5］ | −5 %［−9, −1］ |
| 不是單一指數 | 分段 10／20／30 m、每點 ±0.01 s | −7 %［−12, −3］ | +1 %［−2, +3］ | −7 %［−10, −5］ | −8 %［−14, −2］ |
| 不是單一指數 | 分段 2.5／5／7.5／10 m、每點 ±0.01 s | −8 %［−14, −1］ | +3 %［−6, +13］ | −6 %［−9, −1］ | −11 %［−24, +4］ |

### P4（介面與整合）

- **一個結果頁**：v1 的結果頁換成 9.1 的 13 個區塊，三種模式與兩種分級共用。`window.__motionlab.state.sprint.res` 仍然是 v1 的結果（`base`），v2 的結果在 `.v2`。測試入口：`setTier('full')`（首頁打開三種模式與身高換算）、`loadFrames(影格, { tier, mode, scale: 'height', … })`。
- **P4 驗收第 1 項和 9.1、9.5 衝突，改了 `e2e_sprint.cjs` 的讀法**：規格要求既有 47 項只能改模式名稱，但 9.5 要 CSV 有檔頭註解列（原測試要第一行就是欄位、總行數固定），9.1 要每格是「數值 ± 誤差」（原測試要整格文字剛好是 `0.123`）。所以另外改了兩處**讀法**：CSV 先去掉 `#` 開頭的列；表格的數字讀 `.est-v`。判斷式在 P4 沒有改（**整合時另外改了三項**上線分級的檢查，改成照閘門表；見檔頭）。名稱改了一項（首頁那一項的「短跑起跑」→「短跑」、「途中的幾步」→「途中跑」）。
- **P1–P3 的替身**：`tools/e2e_sprint_v2_data.mjs` 照第 10 節的介面提供合理的合成數字。兩支 e2e 用 `page.route` 只替換檔頭還有【樁檔】的模組，`analyzeSprintV2`、閘門、手動修正都是真的；模組換成真的之後自動不替換。這個檔不隨網站發布，也不能當準確度的證據。
- **放法 (b) 分兩輪點**：一條分道線的近端與遠端在 400 px 的手機畫面上通常只差幾個像素，共用的 `pickPoints` 會把第二下當成拖曳第一個點。所以第一輪點所有近端（與其他放法的標記），第二輪點遠端，近端用黃色十字畫在畫面上。
- **逐步表**：一份 `<table>`，< 1280 px 用樣式排成每一步一張卡。`tbody` 是「步」，最後一次著地放在 `tfoot`。三個時刻的五個角度收在各自的展開列，另有「展開全部角度」（全部攤開時每列高約 160 px，寬螢幕上看起來像空白的表格）。
- **速度圖與時間線自己畫**（`errChart`）：共用的 `lineChart` 沒有 ± 帶、誤差棒與直線。另外多了逐步的步長、步頻、觸地時間三張帶誤差棒的圖（v1 本來就有逐步的圖）。
- **「公式」裡的輸入**：計算模組給的名稱有些是程式變數（`td`、`x1`、`bTD`），共用的 `estEl` 預設只給 1 位小數（± 0.002 會變成 0.0）。`export.js` 的 `readableInputs` 換成中文名稱與足夠的位數；同一種輸入超過兩個時寫成一句。模組自己有給 `label`、`digits` 的照用。
- **C12** 每個區塊寫一次，從每個 `est` 的說明裡拿掉，避免同一列重複。兩種分級都顯示。
- **3D 人形**：MediaPipe 的 `world` 要同時反轉 y 與 z 才不會左右相反；視角改成「側面（鏡頭）、正面、後方、上方」。
- **隱藏的質心不畫**：`com.level` 是 `hidden` 時，回放不畫質心的點與軌跡（結果物件裡仍有像素座標）。
- **對照**：`verdict` 的說明文字是球類用語（「每拍」），而且次數少時會加「可能」；這裡只用它的結論代碼（`fewN: 1`），說明自己寫，結論固定只有四種。`preset` 和 `markers` 視為不同的比例尺來源（照 9.3 的字面），歷史的時間線則把兩者合成「標記」。
- **紀錄**：片段存 IndexedDB `motionlab-sprint`（只留最近 20 筆），數字存 localStorage。v1 → v2 的遷移不帶數字（v1 沒有 ±），原值留在 `old`。體重、身高不進紀錄與 CSV。
- **總結卡**的磚放不下「0.126 ±0.007」，三位小數的秒改寫成毫秒。
- **沒有標記的飛行區**：在標記畫面就說「沒有標記，改用途中跑」，不等整支影片分析完才拒絕。
- **`fvSplits` 在上線分級是 `hidden`**，所以上線分級的力—速度卡只有 C10 與原因，沒有輸入欄。

### 整合

- **合併**：`SPEC_V2.md` 與 `PLATFORM_REQUESTS.md` 依 P0–P4 的順序保留每一包的文字；程式檔沒有衝突。各請求的處理見 `PLATFORM_REQUESTS.md` 開頭的表。
- **第一個動作的 σ**：起跑事件（P1）與從第一個動作起算的分段（P3）共用 `UNCERT_DEFAULTS.onsetSec` ＝ 0.043 秒（6.1 的 0.03 作廢，理由見 P3）。
- **同名的合成參數**：P1 在 `synth.js` 加的 `rollDeg`、`kpCorr`、`occlude`、`jitterT`、`blurLag`、`zDrift` 和 P2、P3 包裝檔自己的參數同名（單位或意思不同），合併後形狀被做了兩次。兩個包裝檔改成呼叫 `synth.js` 時把這些關掉；P3 說的「互不相干」不成立。
- **影片速度差 4 倍**：P1 的可疑步規則會把每一步都擋掉，合理性檢查就抓不到這個最常見的設定錯誤。改成沒有任何步頻數字時看著地時刻的間隔；文字裡不寫數字。上線分級隱藏步頻之後也靠它。
- **方向**：P1 的著地距離、P3 的質心速度都用 `dirSign × sign(toMeters(x + 1) − toMeters(x))`；角度與著地順序看的是畫面，用 `dirSign`。由右往左、標記遞增或遞減都有測試。
- **`calib.parts.plane`**：沒有被拒絕的標記校正（放法 a／b／c、混用、2 或 3 個、有沒有 `D`）都有數字（測試）。身高換算是 `null`：沒有標記平面，也不給分段與飛行區。
- **力—速度的單位**：`RFmax`、`DRF` 是 %、%·s/m；介面原本照小數寫成沒有單位、s/m，差 100 倍，已改。
- **`base` 裡仍有 v1 的步長、步頻、速度**：`base` 要和 v1 逐位相同（契約），所以上線分級隱藏的這幾項在 `base` 裡還在；介面、CSV、紀錄都不讀（測試）。（這裡原本寫「著地時刻照樣顯示」，第一輪審查第 2 項之後上線分級不再顯示。）

### 第一輪審查的修正（2026-12-29）

審查：1 項擋下、13 項應修、10 項小事。編號照審查報告。數字見 `TEST_REPORT.md` 10.6。

- **1（擋下）**：v1 在說明文字裡寫了自己算的步頻。新增 `texts.js`；`session-v2.js` 把 `quality.problems`、`calib.warnings`、`calib.noLength` 與 `base` 裡步頻那一則都換掉。和 v1 的 `base` 唯一的差別就是那一則文字。同一件事由合理性檢查說一次。單元測試走訪結果的每一段文字，e2e 掃整頁的文字與屬性。
- **2**：著地、離地時刻是新的閘門鍵 `tdTime`，± ＝ √(σ_td² ＋ b_TD²)。上線分級的跳轉鈕只寫「第 n 次著地」。**回放元件自己的播放時間仍然看得到**：那是影片播到哪裡，不是量測。
- **3**：首頁標題、跳過鈕、六個限制、拍攝指引、紀錄卡、v1 的說明，都照這個分級給不給數字換文字。體重欄位在力—速度沒開放時不出現。
- **4 起跑**：離開起跑架的 ± 從這支影片的外推量（`startEdges`：τ ＝ 平均位移 ÷ 速度，加外推的標準誤）；軀幹角的 ± 用 `anglesAt` 的四項；第一次著地不是後腳就不給第一步步長與起跑線到第一次著地。
- **5 平均步的時間與步頻**：每個事件再加 0.7 × b_TD（`meanShape`，暫定：看合成資料的開發種子訂的，形狀偏差約一半共用、一半各自獨立），而且不小於步與步之間看得到的離散（去趨勢後的殘差 ÷ √2）。`meanSpeed` 用同樣的兩端誤差。
- **6**：`start` 模式只要有一步被拿掉，就不給任何平均；頭或尾的著地不能用時也不給畫面內平均速度。
- **7**：`footMinM` 0.02 → 0.03 公尺。
- **8 力—速度**：見第 7 節。光柵距離的誤差取 0.05 公尺（暫定）。
- **9 手動的著地**：沒標離地就沒有觸地、騰空、支撐比例、騰空÷觸地，也沒有觸地中點與離地的角度；手動修正卡多了「離地＝目前這一格」，新增的著地也可以前後挪。使用者定的時刻（新增或挪過）σ ≥ 1 格 ⊕ b_TD，而且算成各自獨立：程式的偏差和人定的不會抵消。
- **10**：存活的突變各有測試（#7、#12、#28、#71、#74、#86 單元測試；#91 由 e2e 逐區塊檢查 C12）。
- **11**：跑道畫線只在測試入口；重複的句子刪掉，e2e 也抓同一段文字裡的重複。
- **12**：規則寫在 5.3；`splitSeg` 改回 `hidden`；`CANDIDATES`。
- **14**：σ_ψ 不小於 3°。
- **小事 15–23**：第三方清單、Robinson 1987 的待核對註記、備註不洩漏隱藏的數字（CSV 的備註也改成文字）、總結卡標題寫「估計值 ± 誤差」、質心改用髖時分段的標題、e2e 的 `on['length']`、2 個標記不再寫「3–5 %」、定格分成估不準／看不清楚／量不到。
- **21（只記錄）**：`comSpeed` 的 ± 實際上是固定的 0.25 m/s ⊕ v·σ_scale，不會隨這支影片的關節點雜訊變化；涵蓋率夠，但不是「從這支影片算出來的」。M 項驗證時要處理。
- **24（只記錄）**：飛行區的平面項假設跑者的側向偏移固定。在 10 公尺裡每公尺偏 3 公分的跑者不在這個模型裡；涵蓋率 93 % 左右，是候選裡最低的一群。F 項的影片要包含斜著跑的。
