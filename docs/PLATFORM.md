# 動析 Motion Lab — 運動模組平台規格

狀態：規劃完成，待實作（分支 `feature/sports-platform`）。這份文件是「把四個寫死的運動改成可以平行加到約 15 個運動」的依據。
實作時發現規格有錯或做不到，**改這份文件並寫明原因**，不要默默偏離。

讀者：第一位工程師（做第 8 節的重構，以下稱「平台工程師」）與之後每一位加運動的工程師（「運動工程師」）。

---

## 1. 目標與原則

1. **加一個運動不必改共用檔案。** 運動工程師只動自己名下的檔案（第 4 節）。共用檔案（`index.html`、`js/app/main.js`、`css/app.css`、`package.json`、`README.md`、`docs/ROADMAP.md`、`docs/TEST_REPORT.md`、`docs/THIRD_PARTY.md`、`tools/build_dist.sh`）在平台重構完成後凍結，只有平台工程師與最後的整合者能改。
2. **既有四個運動的行為、網址、存檔完全不變。** 既有的單元測試與 e2e 腳本就是驗收（第 9 節）。
3. **沿用現有約定**：ES modules、不建置；介面與文件用繁體中文（台灣用語）；DOM 一律用 `h()`，不用 `innerHTML`；影片只在裝置上運算、不上傳；不在執行時連到外部；純計算放 `js/sports/<id>/`（Node 可測、不碰 DOM），介面放 `js/app/<id>-*.js`。
4. **誠實**：每個運動的每個數字都要有信心規則與拒絕條件；門檻標示「暫定」；沒驗證過的不下結論（見各運動規格的「上線分級」）。

不做：建置工具、框架、路由函式庫、雲端、帳號、把既有三個球類模組的畫面搬出 `index.html`（只加界線註解，不搬）。

---

## 2. 運動登記表

### 2.1 一個運動一個 manifest

每個運動一個檔案 `js/sports/<id>/manifest.js`，**只有資料**，不 import 任何會碰 DOM 的模組（Node 單元測試要能直接讀）。

```js
// js/sports/rowing/manifest.js
export default {
  id: 'rowing',                 // 小寫英數與連字號；也是網址 ?sport= 的值、檔名前綴、CSS 前綴
  name: '划船機',               // 首頁按鈕上的字，最多 5 個中文字
  group: 'track',               // 'strength' | 'racket' | 'team' | 'track' | 'other'（2.3）
  order: 20,                    // 群組內排序，小的在前
  status: 'planned',            // 'planned'（不顯示）| 'beta'（顯示，名稱旁有「測試中」）| 'ready'
  home: {
    title: ['用手機從側面拍一段划船機，看', { em: '槳頻' }, '和', { em: '動作順序' }],   // 字串與 { em } 交錯
    lead: null,                 // null＝用共用的那句「不需要感測器…不會上傳。」；字串＝接在共用那句後面
    file: { label: '選擇或拍攝影片' },   // null＝不用共用的選檔按鈕（像羽球，自己畫按鈕）
    demo: true,                 // 要不要共用的「先看示範（模擬資料）」
    backLabel: '分析另一支影片', // 右上角回首頁按鈕的字
  },
  uses: { pose: true, personDetector: false, points: false, audio: false, viewer3d: false, camera: false, history: false, share: false },
  css: 'css/rowing.css',        // 第一次切到這個運動時才載入；沒有就 null
  load: () => import('../../app/rowing-main.js'),   // 第一次用到才載入；模組要 export createSport(ctx)
};
```

`uses` 的用途：平台據此決定要不要顯示「姿勢模型」卡片（`pose: true` 且沒有內建模型時）、要不要在首頁說明用到相機；也是審查時核對「這個運動動用了哪些共用能力」的清單。它不負責載入，載入由運動自己 import（第 5 節）。

### 2.2 登記表本身

`js/app/platform/registry.js`：靜態 import 所有 manifest，匯出

```js
export const SPORTS;                       // 依 group、order 排好的 manifest 陣列（含 planned）
export const GROUPS;                       // [{ id, name }]，順序即顯示順序
export function getSport(id);              // 找不到回 null
export function visibleSports();           // status !== 'planned'
export function resolveSportId(raw);       // 舊值與別名 → 現行 id；不認得回 null（第 7 節）
export function validateManifest(m);       // 回傳錯誤字串陣列；單元測試對每個 manifest 跑一次
```

**為了讓平行分支零衝突**：平台工程師在重構時就把**所有規劃中的運動**都登記好（`status: 'planned'`）並建立樁檔（第 8 節步驟 R4）。之後運動工程師只改自己的 manifest（把 `status` 改成 `beta`）與自己的檔案，**不碰 `registry.js`**。規劃中的運動清單＝所有 `docs/<資料夾>/SPEC.md` 開頭的「平台登記」表（格式見 10.1）；本規格同批的有 `fitness`、`rowing`、`sprint`，另外幾位規劃者的規格以同樣格式登記。

### 2.3 群組

| group | 顯示名稱 | 目前與本批的運動 |
|---|---|---|
| `strength` | 重量訓練與體能 | `lift` 重量訓練（深蹲、臥推、硬舉、抓舉、挺舉、垂直跳）、`fitness` 體能檢測 |
| `racket` | 球拍運動 | `tennis` 網球、`badminton` 羽球 |
| `team` | 球隊運動 | `volleyball` 排球 |
| `track` | 田徑與耐力 | `sprint` 短跑起跑、`rowing` 划船機 |
| `other` | 其他 | 放不進上面的 |

沒有可見運動的群組不顯示。垂直跳留在 `lift` 裡（是「動作」選單的一項），不另立運動。

---

## 3. 首頁的運動選擇器

### 3.1 版面（以 400 px 寬的手機為準）

取代現在那一排四顆按鈕（`index.html` 的 `.sport-switch`）。容器 `<div id="sport-picker" class="sport-picker">` 寫在 `index.html`，內容由 `js/app/platform/picker.js` 用 `h()` 依登記表產生。

- **收合狀態**（已經選過運動時的預設）：一列。左邊「目前：〈運動名〉」，右邊按鈕 `#sport-picker-toggle`「更換運動」（`aria-expanded`）。高度 ≤ 52 px，不把首頁主文往下推。
- **展開狀態**（第一次來、或按了「更換運動」）：每個群組一個小標題（12–13 px、次要色）＋一個按鈕格。400 px 寬時每列 3 顆（`grid-template-columns: repeat(3, 1fr)`，間距 8 px），每顆最小高度 44 px，字不換行、不截斷（所以名稱限 5 個中文字）；≥ 720 px 時每列 5–6 顆。15 個運動、5 個群組在 400 px 上約 5 列按鈕＋5 個標題 ≈ 380 px，不需要橫向捲動。
- 每顆按鈕維持 `data-sport-btn="<id>"` 與 `aria-pressed`（既有測試與樣式都用這兩個屬性）。`beta` 的按鈕右上角有小標籤「測試中」。
- 選了運動：立即套用、寫入 `localStorage`、收合、把焦點移到主標題。
- 桌機（≥ 900 px）一律展開，不顯示「更換運動」。
- 鍵盤：按鈕依 DOM 順序 Tab；展開的面板是 `role="group"`、`aria-label="選擇運動"`。`prefers-reduced-motion` 時不做展開動畫。

### 3.2 選擇器不做的事

不做搜尋、不做最近使用、不做收藏（15 個以內不需要）。超過 20 個再議。

### 3.3 對既有 e2e 的影響

收合時按鈕不可見，Playwright 的 `page.click('[data-sport-btn="…"]')` 會失敗。平台工程師要一併修改這三處（改成先 `?sport=<id>` 進站，或先點 `#sport-picker-toggle`）：`tools/e2e_tennis.cjs`（約第 12 行）、`tools/e2e_tennis_compare_real.cjs`（約第 47 行）、`tools/e2e_badminton.cjs`（約第 497、501 行）。另外提供 `window.__motionlab.setSport(id)` 給測試用。

---

## 4. 檔案歸屬與隔離

### 4.1 每個運動自己的檔案（只有該運動的工程師能改）

| 類別 | 位置 | 規則 |
|---|---|---|
| 登記 | `js/sports/<id>/manifest.js` | 樁檔由平台工程師建立，之後歸運動工程師 |
| 純計算 | `js/sports/<id>/*.js` | 不碰 DOM、不 import `js/app/`；Node 可直接測。只能 import `js/core/`、`js/sports/shared/` 與自己資料夾 |
| 介面 | `js/app/<id>-*.js`，入口 `js/app/<id>-main.js` | 可以 import 第 5 節列的共用模組；**不可** import 別的運動的檔案（要用就請平台工程師搬到 shared） |
| 樣式 | `css/<id>.css` | 見 4.3 |
| 單元測試 | `tests/unit/<id>*.test.mjs` | `npm test` 用萬用字元收，不必改 `package.json`（R1） |
| e2e | `tools/e2e_<id>*.cjs` | 用 `?sport=<id>` 進站 |
| 文件 | `docs/<id>/SPEC.md`、`docs/<id>/TEST_REPORT.md`、需要時 `docs/<id>/NOTES.md` | **不改**共用的 `docs/TEST_REPORT.md`、`README.md`、`ROADMAP.md`；整合者最後在共用文件加一行連結 |
| 測試資料 | `tests/fixtures/<id>/` | 只能放合成資料或自己產生的衍生數字；公開影片的任何衍生物都不能放（第 11 節） |

例外：`lift` 的檔案沿用現有位置（`js/core/*`、`js/app/lift-*.js`，見 `docs/lifts/SPEC.md`）。文件資料夾名稱與運動 id 不同時（`docs/lifts/` 對 `lift`），以規格開頭的「平台登記」為準。

### 4.2 畫面

- **新運動的畫面不寫在 `index.html`。** `createSport(ctx)` 被呼叫時，用 `h()` 建好自己的 `<section class="view" hidden>`，交給 `ctx.registerView(name, el)`（平台把它掛到 `<main>`）。畫面名稱一律 `<id>-<名稱>`（例如 `rowing-result`），元素 id 一律 `view-<id>-<名稱>`，其他元素 id 一律以 `<id>-` 開頭。
- 首頁上屬於這個運動的區塊（設定表單、拍攝指引、歷史卡片）：畫在平台給的 `host`（`renderHome(host)`，host 是 `#sport-home`，切換運動時平台會清空再呼叫）。
- 需要「準備中／進度條」畫面時，用共用的 `work` 畫面（`ctx.show('work')`、`ctx.setStatus()`、`ctx.setProgress()`、`ctx.workCanvas`），不要自己再做一個。
- 既有四個運動寫在 `index.html` 的畫面**留在原地**，只加界線註解 `<!-- sport:<id>:begin -->`／`<!-- sport:<id>:end -->`（`lift` 的幾個畫面也是）。界線內只有該運動的工程師能改。首頁上既有的 `data-sport="…"`／`data-sport-hide="…"` 元素照舊由平台切換顯示。

### 4.3 樣式

- `css/app.css` 是共用的：設計變數（`--cyan`、`--coral`、`--good`、`--warn`、`--bad`、`--muted` …）、`.btn`、`.card`、`.fields`、`.field`、`.notice`、`.fine`、`.err`、`.view`、`.transport`、`.visually-hidden` 等。運動工程師**只用不改**。
- `css/<id>.css` 的每一條規則都要以 `[id^="view-<id>-"]`、`#sport-home[data-sport="<id>"]` 或 `.<id>-` 開頭的類別當範圍，不可以寫裸的元素選擇器或覆寫共用類別的全域樣式。顏色只用設計變數。
- 平台在第一次切到該運動時插入 `<link rel="stylesheet" data-sport-css="<id>">`，載入完成才呼叫 `renderHome`（避免閃一下沒樣式的內容）；載入失敗照樣繼續（只是比較醜）並在 console 記一筆。
- 觸控目標 ≥ 44 px；400 px 寬不得橫向溢出（e2e 要檢查 `document.documentElement.scrollWidth <= innerWidth`）。

---

## 5. 模組介面與共用能力

### 5.1 運動模組的介面

```js
// js/app/<id>-main.js
export function createSport(ctx) → {
  state,                          // 掛到 window.__motionlab.state.<id>，給 e2e 讀
  renderHome(host),               // 切到這個運動、或回首頁時呼叫；可重複呼叫
  startFromFile(file),            // 共用選檔按鈕選了影片（manifest.home.file 不是 null 才會被呼叫）
  startDemo(),                    // 共用示範按鈕（manifest.home.demo 為 true 才會被呼叫）
  onLeave(),                      // 切到別的運動或回首頁：停相機、停播放、釋放影片網址與 3D
  resetEngine?(),                 // 使用者換了／移除了姿勢模型
}
```

`ctx`（平台提供，運動模組不可自己去抓 `main.js` 的東西）：

| 成員 | 說明 |
|---|---|
| `show(name)` | 切畫面。`'home'`、`'work'` 或自己登記的 `<id>-…`。離開畫面時平台會發 `motionlab:view` 事件（既有行為） |
| `registerView(name, el)` | 登記並掛上自己的畫面 |
| `homeError(msg)` | 首頁的錯誤訊息（空字串＝清掉） |
| `setStatus(text)`、`setProgress(p\|null)`、`workCanvas`、`fmtEta(sec)` | 共用的「準備中」畫面 |
| `getDownloads()` | 平台的下載介面（可能是 null；存檔一律經過 `saveBlob`／`saveFile`，見 5.2） |
| `poseModel()` | 目前「姿勢模型」的狀態 `{ ready, builtin }`；`ready` 為 false 時要用白話告訴使用者，不可以默默失敗 |
| `storageKey(suffix)` | 回傳 `motionlab.<id>.<suffix>`，避免打錯前綴 |

載入失敗（動態 import 丟錯）時，平台統一顯示「〈運動名〉模組載入失敗，請重新整理頁面再試一次。」並回首頁。

### 5.2 共用能力一覽

共用模組**只用不改**。需要改動時：先在自己的檔案裡包一層；真的要動到共用檔，寫在 `docs/<id>/NOTES.md` 的「對平台的請求」，由平台工程師處理。
標「新」的由平台工程師在重構時建立（多數只是把名字帶運動前綴的既有檔案重新匯出，**原檔不搬、不改名**，避免動到既有 import）。

| 能力 | import 路徑 | 內容 | 來源 |
|---|---|---|---|
| DOM 小工具 | `js/app/shared/dom.js`（新） | `$`、`$$`、`h`、`svg`、`fx`、`fmtTime`、`downloadText`、`scrollCues` | 重新匯出 `volleyball-dom.js` |
| 讀影片、取格 | `js/app/frames.js` | `loadVideo`、`seekFrame`、`estimateFps`、`forEachFrame` | 既有 |
| 檔案類型與錯誤訊息 | `js/core/filetype.js` | `sniffContainer`、`loadFailureMessage` | 既有 |
| 姿勢引擎 | `js/app/pose-engine.js` | `createPoseEngine({ model, delegate, onStatus, mode })`、`MODELS` | 既有 |
| **整支影片跑姿勢**（新） | `js/app/shared/pose-pass.js` | 見 5.3 | 新寫，照 `analyze.js` 的 `prepare`／`run` 去掉槓片 |
| **影片＋骨架回放**（新） | `js/app/shared/pose-player.js` | 見 5.3 | 新寫，參考 `player.js` |
| **在畫面上點標記**（新） | `js/app/shared/point-picker.js`、`js/sports/shared/scale.js` | 見 5.3 | 新寫，放大鏡手感參考 `volleyball-calib-ui.js` |
| **相機迴圈**（新） | `js/app/shared/camera-loop.js` | 見 5.3 | 從 `live.js` 抽出，`live.js` 改用它 |
| 人物偵測 | `js/app/shared/person-detect.js`（新） | `createPersonDetector`、`softwareGL` | 重新匯出 `volleyball-detect.js` |
| 球場校正（單應性、相機求解） | `js/sports/volleyball/calib.js`、`linalg.js`；UI：`volleyball-calib-ui.js`、`badminton-auto-calib.js` | 場地專用；新的場地型運動照羽球的做法另寫標記點表 | 既有 |
| 聲音起音點 | `js/sports/shared/onsets.js`（新）；解碼：`js/app/shared/audio-decode.js`（新） | `audioOnsets(samples, rate, opts)`、`AUDIO_DEFAULTS`；`decodeSegmentAudio(file, t0, t1, opts)`、`monoSlice`、`hasSignal` | 重新匯出 `badminton/auto/audio.js`、`badminton-auto-observe.js` |
| 3D 骨架檢視 | `js/app/viewer3d.js` | `createViewer3D(host, { raw, res })`（吃有 `world` 的影格） | 既有 |
| 圖表 | `js/app/charts.js` | `lineChart`、`barChart`、`pathChart`、`scatterFit` | 既有 |
| 訊號處理 | `js/core/signal.js` | `savgol`、`sgWindowFor`、`hampel`、`fillGaps`、`resampleUniform`、`median`、`linearFit` … | 既有 |
| 姿勢幾何 | `js/core/pose-metrics.js` | `LM`、`SIDE_INDEX`、`angleAt`、`analyzeView`、`bodyHeightPx`、`mPerPxFromHeight`、`poseSeries` | 既有 |
| 離地／觸地 | `js/core/jump.js` | `footLowY`、`analyzeJumps`、`JUMP_DEFAULTS`（門檻的訂法可參考） | 既有 |
| 鏡頭有沒有動 | `js/core/camera.js` | `createCameraMonitor`、`summarizeCamera` | 既有 |
| 裝置上的紀錄（歷史、進度） | `js/app/shared/progress-store.js`（新） | `createStore({ prefix, storage, now, migrations })`：索引＋每筆一鍵、有上限、存不了會回報原因 | 把 `tennis-storage.js` 的 `createProgressStore` 一般化（鍵的前綴改成參數）；網球改成傳自己的前綴，鍵名不變 |
| 前後對照 | `js/sports/tennis/compare.js`、`js/app/tennis-compare.js` | 網球專用；其他運動 v1 不做對照，只做歷史列表 | 既有 |
| 存檔與分享 | `js/app/shared/share.js`（新） | `saveBlob`、`cardBlob`、`canShareFile`、`shareFile`、`saveFile`、`exportSupport`、`recordRange` | 重新匯出 `badminton-share-card.js`、`badminton-dom.js`、`badminton-share-export.js` |
| 總結卡的畫法 | `js/app/badminton-share-card.js` | 羽球專用；其他運動自己畫 1080×1350 的卡，字型用 `badminton-share.js` 的 `FONT_BODY`、`FONT_NUM` | 既有 |

運動規格裡寫到的共用函式都以這張表為準；表裡沒有的就是該運動自己寫。

### 5.3 四個新的共用模組（平台工程師寫，介面在這裡定死）

**pose-pass**（所有「一個人、整支影片」的運動都用）

```js
runPosePass(file, { model = 'full', slow = 1, maxSide = 720, start = 0, end = null, signal, onStatus, onProgress, pick = null })
  → { url, width, height, fps, fpsMeasured, slow, duration,
      frames: [{ t, lm: [[x_px, y_px, z, vis] × 33] | null, world: [[x, y, z] × 33] | null }],
      cam,          // createCameraMonitor 的輸出，給 summarizeCamera
      frameStats,   // forEachFrame 的統計（dropped、truncated …）
      timing, poseUnavailable: null | 'missing' | 'failed', firstFrame: HTMLCanvasElement }
```

- `t` 是真實秒數（已除以 `slow`）。影格格式與 `js/core/session.js` 的 `raw.frames` 完全相同，所以 `js/core/*` 的函式可以直接吃。
- `pick`：`{ x, y }`（分析解析度座標），畫面裡不只一個人時指定要分析的人；做法照 `tennis-analyze.js` 的 `detectAround`（裁切後再偵測）。沒給就用模型自己挑的人。
- 讀不到影片、不是影片、檔案損壞：丟出帶白話訊息的 `Error`（沿用 `analyze.js` 的訊息）。沒有姿勢模型：`poseUnavailable = 'missing'`、`frames[].lm` 全是 null，由運動決定怎麼說。
- 引擎在模組內快取；`resetPoseEngine()` 供換模型時呼叫。

**pose-player**

```js
createPosePlayer(host, { videoUrl, width, height, frames, slow, draw })   // draw(g, frameIndex, t, scale)：運動自己疊圖
  → { seek(t), play(), pause(), setRate(r), onTime(fn), destroy() }
```

影片、覆蓋的 canvas、時間軸、播放／暫停、逐格鈕（±1 格）、速度（0.25／0.5／1）。預設畫骨架；`draw` 可以再疊自己的線與標籤。沒有影片（示範資料）時畫空白舞台。

**point-picker ＋ scale**

```js
pickPoints(host, canvasFrame, { labels: ['起點', '終點'], min: 2, max: 2, hint })
  → Promise<[{ x, y }]>            // 分析解析度座標；使用者取消時 reject(AbortError)
scaleFromTwoPoints(p1, p2, meters) → { mPerPx, angleDeg }   // angleDeg：兩點連線相對水平的角度
```

點選時有放大鏡、可拖曳微調、可重點；每個點有編號與標籤；400 px 寬可用。

**camera-loop**

```js
createCameraLoop({ video, model = 'lite', onFrame, onError, facing = 'environment' })   // onFrame({ t, lm, world, width, height })
  → { start(), stop(), flip(), running, fps(), beep(freq, ms), say(text) }
```

包含 `getUserMedia`、`requestVideoFrameCallback` 迴圈、螢幕恆亮、離開畫面自動關相機、`cameraErrorMessage`、提示音與語音（`zh-TW`）。`live.js` 改用它，行為不變（`tools/e2e_live.cjs` 是驗收）。

---

## 6. 網址

- `?sport=<id>`：進站時直接切到該運動（優先於 `localStorage`）。不認得的值、或 `status: 'planned'` 的 id：忽略，照 `localStorage`，再不行就 `lift`。
- 既有的其他查詢參數（例如 `?frames=play`）照舊，平台不解析。
- 切換運動時用 `history.replaceState` 把網址的 `sport` 換成目前的 id（方便分享連結與重新整理），不新增瀏覽紀錄。
- 不做 hash 路由，不做畫面層級的深連結。

---

## 7. 向後相容

| 項目 | 規則 |
|---|---|
| 運動 id | `lift`、`tennis`、`volleyball`、`badminton` 不改名。`resolveSportId` 另收別名：`squat`、`weights`、`lifts` → `lift` |
| 上次選的運動 | `localStorage['motionlab.sport']`，鍵與值都不變 |
| 重量訓練的設定與紀錄 | `motionlab.settings.v1`、`motionlab.history.v1` 不變；`exercise` 的既有值（`squat`、`bench`、`deadlift`、`other`、`cmj`）不改名 |
| 網球 | `motionlab.tennis.settings`、`motionlab.tennis.progress.*`、IndexedDB `motionlab-tennis` 不變 |
| 排球 | `motionlab.volleyball.settings`、`motionlab.vb.calib.*` 不變；匯出的分析檔（JSON）照樣能載入 |
| 羽球 | `motionlab.badminton.*` 不變；匯出的紀錄檔（JSON）照樣能載入 |
| 使用者自己載入的姿勢模型 | `model-store.js` 的儲存位置不變 |
| 新運動的鍵 | 一律 `motionlab.<id>.…`；IndexedDB 一律 `motionlab-<id>`。每種紀錄帶 `v`（版本），讀到比自己新的版本時唯讀並說明 |
| 測試入口 | `window.__motionlab` 保留：`state`（含 `state.sport`、`state.prep`、`state.circle`、`state.raw`、`state.res`、`state.tennis` …，既有 e2e 會讀）、`live`、`jumpRec`、`loadTennis`、`loadTennisProgress`；新增 `setSport(id)`、`loadSport(id)` |
| 既有的 DOM id | `#file-input`、`#btn-demo`、`#btn-home`、`#home-error`、`#settings`、`#tennis-settings`、`#vb-settings`、`#model-box`、所有 `#view-…` 都保留 |

重構前後，用同一台機器、同一支影片跑 `tools/e2e.cjs`，結果頁的數字要逐位相同（重構不改演算法）。

---

## 8. 重構步驟（平台工程師，依序；每一步都要 `npm test` 全過）

R0–R4 完成並合併後，其他工程師才開分支。R5–R8 可以在其他人開工後繼續做，各自擋住的對象寫在後面。運動工程師的第一個里程碑一律是「純計算＋單元測試」，不需要 R5–R8。

| 步驟 | 內容 | 擋住誰 |
|---|---|---|
| **R0 基準** | 跑 `npm test` 與手邊跑得動的 e2e（`e2e.cjs` 用 `tests/make_video.mjs` 的合成影片、`e2e_nomodel`、`e2e_jump`、`e2e_live`、`e2e_tennis`、`e2e_tennis_progress`、`e2e_volleyball`、`e2e_badminton*`），把通過數記在合併說明裡當基準 | — |
| **R1 測試收集** | `package.json` 的 `test` 改成 `node --test "tests/unit/**/*.test.mjs"`（引號必要，讓 Node 自己展開）。確認測試總數與 R0 相同。之後加測試檔不必再改 `package.json` | 全部 |
| **R2 共用模組** | 建 `js/app/shared/`（`dom.js`、`person-detect.js`、`audio-decode.js`、`share.js`、`progress-store.js`、`pose-pass.js`）與 `js/sports/shared/`（`onsets.js`、`scale.js`）。重新匯出的只寫 `export … from`；`progress-store.js` 的一般化要讓 `tests/unit/tennis-history.test.mjs` 原封不動通過；`pose-pass.js` 用合成影片 e2e 驗一次（`tools/e2e_posepass.cjs`：影格數、時間遞增、慢動作換算） | 全部 |
| **R3 登記表與外殼** | `js/app/platform/registry.js`、`picker.js`、`shell.js`（`show`、`registerView`、`ctx` 的組裝、動態載入、CSS 載入、`?sport=`）。四個既有運動各寫一個 manifest；球類三個的 `load` 包一層轉接（把 `createTennis`／`createVolleyball`／`createBadminton` 的回傳值接成 5.1 的介面，原模組不改）。`main.js` 裡的 `SPORTS` 陣列、`applySport`、三個 `load*()`、選檔與示範的 `if (state.sport === …)` 分支全部換成查登記表。`index.html`：`.sport-switch` 換成 `#sport-picker`；加 `#sport-home`；主標題改由 manifest 產生（既有四個運動的字照抄，保留 `data-sport` 屬性）；加界線註解。`<title>` 與 `<meta name="description">` 改成不列舉運動的寫法。修 3.3 的三支 e2e | 全部 |
| **R4 樁檔** | 掃所有 `docs/*/SPEC.md` 的「平台登記」表，為每個新 id 建 `js/sports/<id>/manifest.js`（`status: 'planned'`）、`js/app/<id>-main.js`（`createSport` 回傳的每個函式都只 `homeError('〈運動名〉還在開發中。')`）、空的 `css/<id>.css`、`tests/unit/<id>.test.mjs`（一個測試：manifest 通過 `validateManifest`）。全部登記進 `registry.js`。**這一步合併後，其他工程師開工** | 全部 |
| **R5 點選標記** | `point-picker.js`（`scaleFromTwoPoints` 已在 R2 的 `scale.js`） | `sprint` 的 M2、`fitness` 的起身行走 |
| **R6 回放元件** | `pose-player.js` | `fitness`、`rowing`、`sprint` 的結果頁（M2 之後） |
| **R7 重量訓練抽出** | 把 `main.js` 裡重量訓練與垂直跳的程式（設定、對位、分析、結果、負荷速度、即時、錄影）原封不動搬到 `js/app/lift-main.js`，匯出 `createSport(ctx)`；`main.js` 只剩外殼（目標 ≤ 200 行）。`window.__motionlab.state` 的欄位位置不變（`state.prep`、`state.circle` … 仍在最上層，用 getter 轉接）。**只搬不改**，演算法與字串都不動 | `lift` 的新動作（`docs/lifts/SPEC.md` 的 L0） |
| **R8 相機迴圈** | 從 `live.js` 抽出 `camera-loop.js` | `fitness` 的即時計次 |

`tools/build_dist.sh` 已經整個複製 `css/*.css`、`js/app`、`js/core`、`js/sports`，新增的資料夾會自動帶上；R3 之後跑一次 `sh tools/build_dist.sh <暫存資料夾>` 確認 `js/app/platform/`、`js/app/shared/`、`js/sports/shared/` 都在。

---

## 9. 驗收清單（平台重構）

- [ ] `npm test`：測試數 ≥ R0，全部通過；每個 manifest 通過 `validateManifest`（id 唯一、格式正確、群組存在、名稱 ≤ 5 個中文字、`load` 是函式、`status` 合法）。
- [ ] R0 列的每一支 e2e，重構後通過數與 R0 相同；合成影片的深蹲結果頁數字與 R0 逐位相同。
- [ ] `?sport=tennis`／`volleyball`／`badminton`／`lift` 都直接進到對的運動；`?sport=不存在`、`?sport=<planned 的 id>` 退回上次的運動且沒有錯誤。
- [ ] 在重構前的版本存好：一筆重量訓練紀錄、一筆網球進度、一場羽球紀錄、排球的球場校正。換成重構後的版本，四者都還在、都打得開。
- [ ] 選擇器：400×860 收合高度 ≤ 52 px；展開後 15 個運動（用測試用的假 manifest 補滿）不橫向溢出、每顆 ≥ 44 px 高、字沒被截斷；1280×900 一律展開；鍵盤可操作；`aria-pressed`／`aria-expanded` 正確。
- [ ] 切換運動：前一個運動的相機、播放、3D 視窗確實釋放（`onLeave` 有被呼叫；`e2e_live` 的「相機已關」檢查通過）。
- [ ] `planned` 的運動不出現在選擇器，也不會被載入（Network 沒有它的檔案）。
- [ ] 新運動的 CSS 只在第一次切過去時載入；切走後它的規則不影響其他運動（抽查：在樁運動的 CSS 加 `.btn { color: red }` 會被審查擋下——規則是 4.3，靠審查與一支簡單的檢查腳本 `tools/check_sport_css.mjs`：每條選擇器都要以允許的前綴開頭）。
- [ ] 沒有內建姿勢模型時（`tools/e2e_nomodel.cjs`）：`uses.pose` 的運動看得到「姿勢模型」卡片，其餘看不到。
- [ ] 頁面沒有對外請求（字型以外；沿用 `e2e_tennis_progress.cjs` 的檢查方式）。
- [ ] `sh tools/build_dist.sh` 的輸出能開、能切運動。

---

## 10. 怎麼加一個運動（運動工程師的步驟）

### 10.1 規格開頭的「平台登記」（規劃者寫，平台工程師照著建樁檔）

每份 `docs/<資料夾>/SPEC.md` 開頭都有這張表：

```
| 平台登記 | |
|---|---|
| id | rowing |
| 名稱 | 划船機 |
| 群組 | track |
| 排序 | 20 |
| 用到的共用能力 | pose、points |
| 程式前綴 | js/sports/rowing/、js/app/rowing-*.js、css/rowing.css |
```

沿用既有運動、不新增 id 的規格（例如 `docs/lifts/SPEC.md` 之於 `lift`）在 id 欄寫「沿用 `lift`」。

### 10.2 步驟

1. 從含有 R4 的主線開分支 `feature/<id>`。確認樁檔都在。
2. **先寫純計算與單元測試**（`js/sports/<id>/`、`tests/unit/<id>*.test.mjs`）：合成資料的產生器也放在 `js/sports/<id>/`（示範資料會用到）。每個指標都要有「已知答案的合成輸入 → 誤差在規格寫的範圍內」的測試，以及每條拒絕規則的測試。
3. 寫 `js/app/<id>-main.js`：`createSport(ctx)`、`renderHome`（設定表單、拍攝指引、歷史）、`startFromFile`（`runPosePass` → 純計算 → 結果頁）、`startDemo`（合成資料，畫面上標明「模擬資料」）。
4. 寫 `css/<id>.css`（遵守 4.3）。
5. 把 manifest 的 `status` 改成 `beta`，補上 `home` 的文字。
6. 寫 `tools/e2e_<id>.cjs`：示範流程、合成影片流程（能做的話）、400×860 與 1280×900 不溢出、沒有 console 錯誤、切到別的運動再切回來正常、沒有姿勢模型時的訊息。
7. 公開影片驗證（第 11 節），結果寫進 `docs/<id>/TEST_REPORT.md`，依規格的「上線分級」決定哪些數字與結論可以顯示。
8. 兩輪審查與修正（各運動規格的最後一個里程碑）。每一輪：另一位工程師（或審查代理）對照規格逐條檢查，問題列在 `docs/<id>/NOTES.md`，修完在同一份文件標記。
9. 合併前自我檢查：`git diff --stat 主線...` 只出現自己名下的檔案；`npm test` 全過；`node tools/check_sport_css.mjs` 通過。

### 10.3 絕對不要做的事

- 改共用檔案（第 1 節列的那些）、改別的運動的檔案、改 `registry.js`。
- 加第三方元件或模型。真的需要：寫在 `docs/<id>/NOTES.md`，由整合者評估授權（只收 Apache-2.0、MIT、BSD 類）後統一加進 `vendor/` 與 `docs/THIRD_PARTY.md`。
- 把公開影片的任何東西放進版本庫（第 11 節）。
- 給臨床、醫療或選材上的結論。只給量到的數字、量的方法與限制。

---

## 11. 公開影片驗證政策（所有運動適用）

**目的**：每個運動上線前，都要在不是自己拍的真實影片上跑過，並把「跑了幾支、對了多少、哪裡不行」寫成數字。公開影片大多沒有真值，所以真值由工程師逐格標註（事件發生在第幾格、次數、哪一格是最低點），在報告裡寫明「真值是人工逐格標的，標的人是誰（哪一輪）、標了幾支」。

### 11.1 可以用的來源

- Wikimedia Commons（優先；授權標示清楚，檔案可直接下載）。
- Internet Archive（確認該項目的授權或公眾領域聲明）。
- Hugging Face 上的資料集（讀資料卡的授權；研究用途限定的也可以在本機測，但報告要註明）。
- 其他**明確標示開放授權或公眾領域**、而且頁面本身提供檔案下載的來源（例如政府機關、大學的公開教材頁）。

### 11.2 不可以做的事

- 不繞過登入、付費牆、機器人驗證、地區限制；需要帳號才能下載的來源直接跳過。
- 不用第三方下載工具去抓平台沒有提供下載的串流影片（影音平台、社群網站）。
- 不把片段、影格、截圖、關節點、偵測結果、標註檔放進版本庫、文件、測試資料或發布的網站。**沒有例外**——既有排球測試資料的做法（CC BY 的衍生數字）是先例而不是通例，新運動要比照辦理必須先問使用者。
- 不在報告裡放可辨識個人的描述（姓名、臉部特徵）；用「影片 A、B、C」稱呼。

### 11.3 怎麼保存與記錄

- 影片與所有衍生檔只放在**這次工作階段的暫存資料夾**（scratchpad）底下，例如 `<scratchpad>/validation/<id>/`，工作結束即丟。標註檔也放那裡。
- `docs/<id>/TEST_REPORT.md` 只寫：來源網址、標題、作者、授權、取用日期、用了哪幾秒、拍攝條件（角度、幀率、解析度、鏡頭有沒有動）、**數字結果**。授權不明的寫「授權不明，只在本機測試」。
- 每個運動的報告都要有一張「找了什麼、能用幾支、不能用的原因」的表。找不到合用的影片是合法的結果：照規格的上線分級降級，不要用不合條件的影片硬湊。

### 11.4 上線分級（各運動規格會給具體數字）

| 分級 | 意思 | 介面 |
|---|---|---|
| **完整上線** | 數字與判讀都通過該運動規格的門檻 | 數字＋診斷／判讀卡片；manifest `status: 'beta'`（實機與效標驗證前不升 `ready`） |
| **只給數字** | 偵測與計數可靠，但判讀門檻沒有足夠證據 | 只顯示量到的數字與曲線，標「參考值」；不顯示好壞判讀 |
| **不上線** | 連計數或事件偵測都不可靠 | 該測驗／動作不出現在選單；`docs/<id>/TEST_REPORT.md` 寫明原因 |

分級以「測驗／動作」為單位（例如體能檢測的五個測驗各自分級），不是整個運動一起。

---

## 12. 還需要使用者決定的事

1. 選擇器的群組名稱與每個運動的歸類（2.3 是規劃者的提案）。
2. 是否允許比照排球，把**明確開放授權**（CC BY／CC0）影片的衍生數字放進 `tests/fixtures/` 當回歸測試。預設不允許。
3. 「動析 Motion Lab」的首頁標語在運動變多之後要不要換成不分運動的一句話（目前每個運動各一句）。

---

## 13. 實作紀錄（平台重構 R0–R8）與規格不同的地方

這一節是平台工程師做完重構後寫的。和前面各節衝突時以這一節為準（前面是規劃，這裡是實際的程式）。

### 13.1 實際的檔案

| 類別 | 檔案 |
|---|---|
| 外殼（平台） | `js/app/main.js`（進入點，約 20 行）、`js/app/platform/shell.js`（畫面、選擇器、共用按鈕、載入、`?sport=`、姿勢模型卡片）、`js/app/platform/picker.js`、`js/app/platform/registry.js` |
| 既有運動的入口 | `js/app/lift-main.js`（R7：原 main.js 的重量訓練程式）、`js/app/tennis-sport.js`、`js/app/volleyball-sport.js`、`js/app/badminton-sport.js`（把 `createTennis`／`createVolleyball`／`createBadminton` 接成 5.1 的介面，原模組不改） |
| manifest | `js/sports/<id>/manifest.js`：既有 4 個（`ready`）＋規劃中 15 個（`planned`） |
| 共用（介面） | `js/app/shared/`：`dom.js`、`person-detect.js`、`audio-decode.js`、`share.js`、`progress-store.js`、`pose-pass.js`、`point-picker.js`、`pose-player.js`、`camera-loop.js` |
| 共用（純計算） | `js/sports/shared/`：`scale.js`、`onsets.js`、`ncc.js`、`frame-diff.js`，以及各規劃者請求的 `tagging-zones.js`、`csv.js`、`rng.js`、`ratio.js`、`history.js`（都是 `export … from`） |
| 檢查與測試 | `tools/check_sport_css.mjs`、`tools/e2e_platform.cjs`、`tools/e2e_posepass.cjs`、`tests/unit/platform-registry.test.mjs`、`tests/unit/platform-store.test.mjs`、每個樁運動一個 `tests/unit/<id>.test.mjs` |

### 13.2 與規格的差異（含原因）

1. **R3 與 R7 一起做。** 外殼一開始就要一個重量訓練的入口；先在 main.js 裡寫一份、R7 再搬一次是同樣的程式寫兩遍。`lift-main.js` 的內容是原 main.js 的程式原封不動包進 `createSport(ctx)`，只把平台的東西改從 `ctx` 拿。
2. **重量訓練在啟動時就建立**（manifest 的 `preload: true`；`main.js` 靜態 import `lift-main.js`）。原因：它的設定表單是「姿勢模型」卡片讀模型選項的地方，而且既有 e2e 一進站就操作 `#settings`；動態載入會讓表單還原的時機變晚。其他運動一律在第一次切過去時才載入。
3. **既有三個球類的轉接檔叫 `js/app/<id>-sport.js`**，不是 `<id>-main.js`：`tennis-main.js` 等已經存在，規格要求原模組不改。轉接檔照重構前的時機載入真正的模組（網球首頁只載入 `tennis-history.js`；排球到選影片／示範／載入分析檔才載入；羽球切過去就載入）。轉接檔歸該運動的工程師。
4. **manifest 多三樣**：`preload`（只有 `lift` 用）、`home.modelBox`（`false`＝不顯示姿勢模型卡片；只有羽球用，維持「羽球首頁沒有模型卡片」的既有行為，雖然自動分析用到姿勢）、標題部件 `{ wbr: true }`（既有標題裡有 `<wbr>`）。`validateManifest` 檢查這三樣。
5. **ctx 多四個成員**：`currentSport()`、`resetAll()`（清掉所有已載入運動的狀態＝重構前 main.js 的 `cleanup()`，平台會呼叫每個運動的 `onLeave()`）、`expose(name, getter)`（把額外的狀態掛到 `window.__motionlab.state`，例如 `state.tennisProgress`）、`id`／`manifest`。`poseModel()` 回傳 `{ ready, builtin, known }`（`known` 為 false 表示還在檢查）。
6. **`renderHome(host, reason)`**：`reason` 是 `'switch'`（切到這個運動）或 `'home'`（回首頁）。既有運動只在 `'switch'` 重畫（和重構前相同）；新運動兩種都要能處理。切換運動時平台先清空 `#sport-home` 再呼叫。
7. **事件**：切換運動時發 `motionlab:sport`（`detail` 是 id）；切畫面照舊發 `motionlab:view`。重量訓練靠這兩個事件關相機、收錄影按鈕（重構前寫死在 main.js 的 `show()` 與 `applySport()` 裡）。
8. **共用「準備中」畫面的「取消」（`#btn-cancel`）由外殼處理**：`resetAll()`＋回首頁。中止正在跑的分析是各運動 `onLeave()` 的事（重量訓練的 `onLeave` 會 `abort`）。
9. **`window.__motionlab.state`** 是一個轉接物件：外殼自己的欄位（`sport`、`poseReady`）→ `state.<運動 id>`（該運動模組的 `state`）→ `ctx.expose` 的欄位 → 其餘轉給重量訓練（`state.prep`、`state.circle`、`state.raw`、`state.res` …，讀寫都可以）。
10. **runPosePass**（5.3）多了：`fpsCap`（每「真實秒」最多幾格，慢動作已換算；不給＝影片的每一格都用，**不會降到 30**）、`maxSide` 預設 720、上限 1920；回傳多 `fpsNative`（影片檔本身的幀率，量不到時是 30 且 `fpsMeasured=false`）、`step`（每幾格取一格）、`picked`（有給 `pick` 時是否在那裡找到人）；`fps` 是分析的取樣率（每真實秒幾格）。影格多一個 `tv`（影片時間）。`url` 由呼叫端 `URL.revokeObjectURL`。用到它的運動在 `resetEngine()` 裡呼叫 `resetPoseEngine()`。
11. **createPosePlayer** 多了：`skeleton: false`（不畫骨架，只放影片＋自己的 `draw`，可當比賽影片播放器）、`rates`、`rate`、`label`；回傳多 `step(±n)`、`redraw()`、`time`、`frameIndex`、`playing`、`rate`、`el`。`onTime(fn)` 回傳取消函式，`fn(t, frameIndex)`。
12. **pickPoints** 多了 `initial`（預先放好的點）、`signal`（中止＝`AbortError`）、`doneLabel`；鍵盤方向鍵微調目前的點（Shift 一次 10 像素）。
13. **createCameraLoop** 多了 `onCamera(info)`（相機畫面接上時，含換鏡頭）、`onStart`、`onStop`、`onStats`（每秒一次）、`stopOnView`（給畫面名稱，平台切到別的畫面就自動關相機）、`constraints`；回傳多 `hush()`、`resetEngine()`、`stats()`、`engineInfo()`、`starting`、`facing`、`hasStream`。`cameraErrorMessage` 也從這裡匯出（`live.js` 照舊匯出同名函式）。`start()` 失敗時丟出錯誤並呼叫 `onError(e, 白話說明)`。
14. **progress-store**：網球的 `createProgressStore` 沒有改寫到共用版上——它的球員、練習重點、對照組是網球專用的結構，改寫只會增加風險；兩者共用 `isQuota`、`memoryStorage`（`tennis-storage.js` 改成從 shared 匯入再照舊匯出），網球的鍵名不變。新運動用共用的 `createStore`（介面寫在檔案開頭：`save`、`get`、`list`、`remove`、`removeAll`、`exportJSON`、`importJSON`、`status`、`onChange`；前綴一律 `motionlab.<id>.<名稱>.`）。
15. **選擇器的高度**：規格估 15 個運動在 400 px 約 380 px。實際每列 3 顆、每顆 44 px，依登記表的分布（2／5／6／3／4）全部可見時約 8 列按鈕，展開約 600 px；收合列 ≤ 52 px 照規格。720 px 以上群組並排、每個群組最多 6 顆一列；900 px 以上一律展開。第一次來（沒有存過運動、網址也沒有 `?sport=`）時展開。
16. **共用元件的樣式**在 `css/app.css`（`.sport-picker`、`.ppick-`、`.pplayer-`）。
17. **平台登記**：`taekwondo` 與 `golf` 都是 `other`／10，同排序時依 id 排。可行性研究的四類只登記成隱藏的樁：`archery`（射箭射擊，other／30）、`soccer`（足球，team／50）、`swimming`（游泳，track／30）、`aerial`（騰空動作，other／40）。重量訓練的新動作（臥推、硬舉、抓舉、挺舉）是 `lift` 裡的動作，不另立運動。
18. `<title>` 改成「動析 Motion Lab｜手機拍攝的運動動作分析」，`description` 不列舉運動。

### 13.3 怎麼加一個運動（照實作的檢查表）

1. 從含有樁檔的主線開 `feature/<id>`。確認 `js/sports/<id>/manifest.js`、`js/app/<id>-main.js`、`css/<id>.css`、`tests/unit/<id>.test.mjs` 都在（`npm test` 的「樁檔」測試會檢查）。
2. 純計算放 `js/sports/<id>/`，只 import `js/core/`、`js/sports/shared/`、自己的資料夾；單元測試 `tests/unit/<id>*.test.mjs`（萬用字元收，不改 `package.json`）。
3. `js/app/<id>-main.js` 匯出 `createSport(ctx)`，回傳 `{ state, renderHome(host, reason), startFromFile(file), startDemo(), onLeave(), resetEngine?() }`。畫面用 `h()` 建好 `<section>`，`ctx.registerView('<id>-<名稱>', el)`（id 會是 `view-<id>-<名稱>`），切畫面用 `ctx.show('<id>-<名稱>')`；準備中畫面用 `ctx.show('work')`、`ctx.setStatus`、`ctx.setProgress`、`ctx.workCanvas`。存在裝置上的鍵用 `ctx.storageKey('…')` 或 `createStore({ prefix: 'motionlab.<id>.<名稱>.' })`。
4. 只 import 5.2 與 13.1 列的共用模組；需要別的運動的東西時寫進 `docs/<id>/NOTES.md` 的「對平台的請求」。
5. 樣式只寫 `css/<id>.css`，每條規則以 `[id^="view-<id>-"]`、`#view-<id>-…`、`#sport-home[data-sport="<id>"]`、`#<id>-…` 或 `.<id>-…` 開頭；跑 `node tools/check_sport_css.mjs`。
6. 上線前把 manifest 的 `status` 改成 `'beta'`、補上 `home`（`title`、`lead`、`file`、`demo`、`backLabel`）與 `uses`。
7. e2e：`tools/e2e_<id>*.cjs` 用 `?sport=<id>` 進站（選擇器收合時按鈕看不到；要點按鈕先按 `#sport-picker-toggle`，或用 `window.__motionlab.setSport('<id>')`）。
8. 合併前：`git diff --stat 主線...` 只有自己名下的檔案；`npm test` 全過；`node tools/check_sport_css.mjs` 通過；`node tools/e2e_platform.cjs` 通過。
9. 不要改：`index.html`、`css/app.css`、`js/app/main.js`、`js/app/platform/*`、`js/app/shared/*`、`js/sports/shared/*`、`package.json`、共用文件，以及別的運動的檔案（含 `<id>-sport.js` 轉接檔）。

---

## 14. D.0 實作紀錄（docs/SPORTS_SCIENCE_SPEC.md 的共用模組）

這一節是平台工程師做完 SPORTS_SCIENCE_SPEC.md D.0 之後寫的。D.0 表裡的介面照原樣實作；下面記錄每個模組是「重新匯出」「複製並參數化」還是「新寫」，以及和規格的差異。
**既有運動的檔案一個都沒有改**（`git diff --stat` 只有 `css/app.css` 新增四組樣式）；既有單元測試與 e2e 全過（見 14.4）。

### 14.1 模組一覽

| 模組 | 方式 | 說明 |
|---|---|---|
| `js/sports/shared/estimate.js` | 新寫 | `est`、`propagate`（中央差分、一階、輸入獨立；第三個參數 `{ extra }` 用平方和合併公式本身的估計標準誤）、`fmtEst`、`gateOf`；另有 `gated`（等級取比較嚴格的）、`fmtNum`、`LEVELS`、`MAX_REL`。閘門表沒有或不認得的鍵一律 `'hidden'` |
| `js/sports/shared/external-load.js` | 新寫 | `externalLoad`、`temporalLoad`、`pairSpacing`，另有 `coverArea`（B.5）、`countBouts`、`splitRuns`、`smoothRun`。`badminton/stats.js` 的 `movementStats` 不改 |
| `js/sports/shared/kinseq.js` | 新寫 | `kinematicSequence`；另有 `segmentDefs`、`SEG_NAME`、`KINSEQ_DEFAULTS`、`SMOOTH_SEC` |
| `js/sports/shared/compare.js` | 重新匯出＋參數化的複本＋新寫 | 重新匯出網球的 `syncRange`、`fitWeak`、`project`、`VERDICT_NAME`、`verdictLabel`、`VERDICT_NOTE`；`verdict`、`metricChanged`、`camDiff` 是參數化的複本（雜訊底限、目標差距、門檻由呼叫端給）；新寫中性模式（`NEUTRAL_NAME`：數字變大／變小／差不多／無法判定）與通用的動作片段 `makeClip`／`validateClip`／`motionFromClip` |
| `js/sports/shared/overlay-state.js` | 新寫（D.0 表外） | `match-overlay` 的「某一刻要顯示什麼」：`overlayState`、`tally`、`rallySpan`。拆成純計算檔才能在 Node 測 |
| `js/sports/shared/court-auto.js`＋`court-auto/{court,track,hits,rally}.js` | **複製並參數化** | 見 14.2 |
| `js/app/shared/court-observe.js` | **複製並參數化** | 見 14.2 |
| `js/app/shared/court-viewer3d.js` | **複製並參數化** | `badminton-viewer3d.js` 的複本：`createCourtViewer`／`createCourt2d`。球場（`opts.court`：尺寸、線、額外著色區）、重播的取樣（`opts.sample`、`opts.ballOn`）、顏色與名稱改成參數 |
| `js/app/shared/figure3d.js` | 新寫（參考網球） | `createFigureViewer(host, { frames, ref, props, views })`；另有 `viewButtons`、`VIEWS`、`poseOf`、`groundLine`。網球維持用 `tennis-viewer3d.js` |
| `js/app/shared/freeze.js` | 新寫（參考網球） | `createFreeze({ player, stops, holdSec })`（另收 `host`、`width`、`height`、`enabled`）；排版是純函式 `layoutCallouts`。網球維持原狀 |
| `js/app/shared/compare-view.js` | 新寫（參考網球） | `createCompareView(host, { panes, anchors, rows })`；同步用 compare.js 的 `syncRange`；純函式 `framesAt` |
| `js/app/shared/match-overlay.js` | 新寫（參考羽球） | `createPlaybackOverlay`、`createLivePanel`、`drawHeader`、`drawBanner`，另有 `drawLabel`、`drawMarkers`、`drawNotice`（常駐的「自動結果為估計」）、`drawOverlay`、`drawPanel`、`drawMixBars`。吃通用資料 `{ teams, players, rallies, shots, groups, score(t), pos?, inView?, edgeOf?, notice?, panelColumns? }`。羽球維持用 `badminton-share.js` |
| `js/app/shared/summary-card.js` | 新寫（參考羽球） | `renderCard(spec)`：1080×1350 的外框、標題列、數字格、表格、對比長條、頁尾；`cardLayout`（純函式）、`wrapText`；`cardBlob` 從 `share.js` 重新匯出 |
| `js/app/shared/ring.js` | 新寫 | `createRing(host, { target })` → `{ set(count, { label, points, tone, sub }), setTarget, state, el, destroy }`；`ringFraction` |
| `js/app/shared/estimate-view.js` | 新寫（D.0 表外） | `estEl(e, { unit, digits })`：「估計」標籤、±、可展開的公式／輸入／依據。各運動用同一種樣子顯示估計值 |
| `js/app/shared/kinseq-bar.js` | 新寫（D.0 表外） | `kinseqBar(result)`：A.2 的動力鏈時間條（網球、高爾夫共用）；幀率不足時整條顯示原因 |
| `css/app.css` | 新增 | `.est-`、`.ring-`、`.kinseq-`、`.matchov-`（只用設計變數） |

### 14.2 場地型自動分析：複製，不抽出（羽球這一輪繼續用自己的檔案）

羽球自動分析是已驗證的行為，把它改成吃參數有動到行為的風險，所以這一輪照 D.0 的備案「複製到 shared 的新檔、原檔不動」：

- `court-auto/track.js`：`badminton/auto/track.js` 的複本；`HALF_W`／`HALF_LEN` 改成 `opts.court = { halfW, halfLen }`（必要，沒給就丟錯，不會默默用羽球的），`nearTeamAt` 從 `badminton/rules.js` 搬進來。
- `court-auto/hits.js`：逐字複製（只有檔頭不同；和球場無關）。
- `court-auto/rally.js`：複本；發球判斷裡的 `HALF_W` 改成 `opts.court.halfW`。發球站位的距離（`serveDepth` 等）預設仍是羽球的，其他運動用 `params.rally` 調。
- `court-auto/court.js`：`badminton/auto/court.js` 的校正部分改寫成吃球場規格 `spec = { halfW, halfLen, netHeight, landmarks, lines, mistakeHint, … }`：`calibrateCourt`、`assessCalibration`、`projectCourtLines`、`detectionRoi`、`relabelPoints`（預設的換標沿用羽球的 N／F、＋／− 命名慣例）、座標換算。
- `court-auto.js`：`analyzeCourt`（追蹤＋聲音時間差＋回合切分＋主機位時段，不建羽球的比賽紀錄）、`createCourtAuto(spec)`（把所有函式綁好一個球場）、`mainViewSegments`、`onsetsOf`。
- 沒有複製（羽球專用）：`shots.js`（球種建議、比賽紀錄、身分接回）、`sides.js`（換邊偵測用了羽球的局數規則；`analyzeCourt` 只用 `meta.sideChanges`）、排球場判斷、`mergeAutoIntoMatch`。
- `js/app/shared/court-observe.js`：`badminton-auto-observe.js` 的複本，`observeBadminton` 改名 `observeCourt`，球場改成 `opts.court = { halfW, halfLen, groundLines }`；聲音解碼改成重新匯出 `audio-decode.js`（同一份實作）。

**等價證明**（`tests/unit/shared-court-auto.test.mjs`）：用羽球的模擬器 `badminton/auto/sim.js` 跑 12 組設定（四種機位、單打與雙打、近端兩種、有沒有聲音、轉播晚切回主機位）＋有換邊的一組，共用版本以羽球的球場參數呼叫時，相機、軌跡、回合、主機位時段、聲音時間差和羽球的 `analyzeObservations` 逐項 `deepStrictEqual`；校正、校正判定（含換標、點太少、點錯）、場線投影、偵測範圍逐項相同；觀測層的純函式（偵測範圍、view 遮罩、挑候選…）逐項相同，和球場無關的函式原始碼逐字相同。另有匹克球場地標的校正測試。

注意：之後改羽球的自動分析**不會**自動改到共用的複本（反之亦然）。要讓兩者重新合一，是之後一個獨立的工作（把羽球改成用共用版，跑 `tools/e2e_badminton_auto.cjs` 與模擬評估）。

### 14.3 和規格不同、或規格沒寫清楚的地方

1. **動力鏈的平滑與峰值**：B.3 只寫「峰值時刻 ±1 格」。實作的平滑依段而不同（轉動 0.04 秒、上臂 0.03 秒、手 0.015 秒；手平滑多了會把峰值壓低超過 10 %），峰值時刻用峰頂一段（≥ 峰值的 90 %、左右最多 0.03 秒）的最小平方拋物線。合成測試：120 fps 每格 2 mm 雜訊、240 fps 每格 1 mm 雜訊時峰值與間隔都在 1 格內；240 fps、2 mm 時順序全對，但骨盆（峰最寬、訊號最小）的時刻可能差到約 1.6 格（7 毫秒）——每格雜訊相同時，幀率加倍會讓微分的雜訊加倍。
2. **外部負荷的雜訊**：照 B.4 的做法（0.4 秒低通、0.3 m/s 不計），σ = 0.05 m 時靜止 60 秒累計 < 3 m；但 σ ≥ 0.15 m 時靜止的人會累積距離（約 15 m／分鐘）。所以輸出有 `noise`（位置雜訊的估計值）與 `flags`（`'noisy'`：> 0.15 m），**各運動要依它把遠端球員的距離降成信心低**（B.4 已規定不列入全隊加總）。0.4 秒低通也會讓很快的折返少算幾個百分點（合成軌跡 0.1–0.4 Hz 時 −3～−5 %）。
3. **高速與加減速的計數**多了 `bridgeSec`（0.15 秒）：中間短暫掉到門檻下不切斷，否則雜訊會把一次動作切成兩段太短的而漏算。
4. **figure3d、freeze、compare-view、court-viewer3d 用行內樣式**（顏色用設計變數），沒有另外加 CSS 命名空間；D.0 只列了 `.est-`、`.ring-`、`.kinseq-`、`.matchov-`。
5. `est` 多了 `missing`、`maxRel`、`formula`、`refs`；`propagate` 多了第三個參數；`createFreeze` 多了 `host`、`width`、`height`；這些都是加的，D.0 的參數照原樣。
6. 規格的開放問題這一輪的預設：體重是裝置上的選填欄位；高爾夫參考骨架維持隱藏；排球 0–3 分照草案；速度區間與門檻照草案（暫定）；匹克球維持 `planned`。

### 14.4 測試

- 單元測試：`shared-estimate`（8）、`shared-external-load`（12）、`shared-kinseq`（7）、`shared-compare`（4，含和網球逐項相同）、`shared-mutation`（4 個模組共 43 處「改壞一行」，每一處都有檢查會失敗）、`shared-court-auto`（6）、`shared-ui`（6）。檢查寫在 `tests/unit/shared-checks.mjs`，合成資料在 `shared-synth.mjs`（都不是 `*.test.mjs`）。`npm test` 合計 1035 項（1009 通過、26 todo，0 失敗）。
- 介面：`tests/pages/shared-ui.html`＋`tools/e2e_shared_ui.cjs`：每個介面模組用示範資料掛起來，400×860 與 1280×900 沒有主控台錯誤、沒有水平捲動、互動正常（40 項）。
- 既有 e2e 照跑、全過：`e2e_tennis.cjs demo`、`e2e_tennis_progress.cjs`（99）、`e2e_badminton.cjs`（223）、`e2e_badminton_auto.cjs`（172）、`e2e_badminton_share.cjs`（144）、`e2e_platform.cjs`（126）；`check_sport_css.mjs` 通過。

### 14.5 給四個運動工程師

- 純計算 import：`js/sports/shared/{estimate,external-load,kinseq,compare,overlay-state,court-auto}.js`；介面：`js/app/shared/{figure3d,freeze,compare-view,match-overlay,summary-card,ring,estimate-view,kinseq-bar,court-observe,court-viewer3d}.js`。
- 外部負荷的樣本座標是公尺；羽球的 `match.track.players[code]` 是 `[t, x, y]` 陣列，要先轉成 `{ t, x, y }`。
- kinseq 的影格要有 `world`（33 點，公尺）；網球的 `res.S.world` 是 y 朝上、MediaPipe 原始的是 y 朝下，兩種都可以（只看水平面）。手速要乘身高比例尺（`scale`）。時間窗（`window`）一定要給「下桿／前揮開始 → 擊球」，否則收拍的動作也會被算進去。
- compare 的 `verdict` 吃的是「已經挑好可以比的數值陣列」，挑選（拍型、partial、信心）是各運動的事；高爾夫用 neutral 模式（不給 `gap`）。
- match-overlay 的資料不認識任何運動的結構：每個運動自己寫一個轉接（例如排球的事件 → `shots`），沒經過人工確認的設 `suggested: true`。
- 匹克球：`createCourtAuto(PICKLEBALL_SPEC)`，觀測用 `observeCourt(video, { court })`。測試可以直接 import `badminton/auto/sim.js`（測試檔不受「不 import 別的運動」的限制，`js/sports/pickleball/` 裡的程式碼不行）。
