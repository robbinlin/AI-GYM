# 軟式網球與匹克球：比賽標記與揮拍分析 — 規格書 v1

> 這份文件是實作的依據，只寫規格，不含程式。介面、文件、註解一律用繁體中文（台灣用語）。
> 兩個運動代號：`soft-tennis`（軟式網球）、`pickleball`（匹克球）。平台的檔案配置、註冊方式、共用能力以 `docs/PLATFORM.md` 為準。
> 兩個運動各有自己的資料夾、測試與測試報告（`docs/soft-tennis/TEST_REPORT.md`、`docs/pickleball/TEST_REPORT.md`）；規格合寫在這一份，因為架構相同。
> 規則條文是依規劃者的理解寫的，各協會與各賽事的版本不完全相同。**所有規則都做成參數與預設組合，不在介面或文件裡斷言哪一種是現行正式規則**；預設值在實作前由使用者確認（第 12 節）。

| 平台登記（軟式網球） | |
|---|---|
| id | soft-tennis |
| 名稱 | 軟式網球 |
| 群組 | racket |
| 排序 | 40 |
| 用到的共用能力 | pose、history |
| 程式前綴 | js/sports/soft-tennis/、js/app/soft-tennis-*.js、css/soft-tennis.css |
| 文件 | 規格在 `docs/racket-variants/SPEC.md`（本檔）；測試報告與備註在 `docs/soft-tennis/` |

| 平台登記（匹克球） | |
|---|---|
| id | pickleball |
| 名稱 | 匹克球 |
| 群組 | racket |
| 排序 | 50 |
| 用到的共用能力 | pose、history |
| 程式前綴 | js/sports/pickleball/、js/app/pickleball-*.js、css/pickleball.css |
| 文件 | 規格在 `docs/racket-variants/SPEC.md`（本檔）；測試報告與備註在 `docs/pickleball/` |

## 0. 和平台文件的對齊（優先於後面各節）

`docs/PLATFORM.md` 與本文件不一致時照平台文件。後面各節提到的做法，一律依下列規則解讀：

- **入口與畫面**：`js/app/<id>-main.js` 匯出 `createSport(ctx)`；畫面用 `h()` 建立後交給 `ctx.registerView`，首頁區塊畫在 `renderHome(host)`；**不改 `index.html`、`css/app.css`、`js/app/main.js`、`registry.js`、`package.json`**。樣式只寫在 `css/<id>.css` 並遵守平台 4.3 的範圍規則。
- **不能直接 import 別的運動的檔案**。後文凡是寫「直接 import／重用某運動的某檔某函式」，意思是「經由平台在 `js/sports/shared/` 或 `js/app/shared/` 重新匯出後再 import」；平台還沒提供的，寫進 `docs/<id>/NOTES.md` 的「對平台的請求」（清單見下表）。在平台處理之前，只能以該檔為**範本**在自己的資料夾新寫，不能複製貼上後各自分岔超過一個里程碑。
- **已有的共用能力直接用**：`js/app/shared/dom.js`（`h` 等）、`js/sports/shared/onsets.js`（`audioOnsets`）、`js/app/shared/audio-decode.js`（`decodeSegmentAudio`）、`js/app/shared/pose-pass.js`（`runPosePass`，取代後文寫的 `tennis-analyze.js`）、`js/app/shared/pose-player.js`、`js/app/shared/person-detect.js`、`js/app/shared/progress-store.js`（`createStore({ prefix })`，取代後文寫的各運動 `-storage.js` 範本）、`js/app/shared/share.js`、`js/app/charts.js`、`js/core/signal.js`、`js/core/pose-metrics.js`、`js/core/camera.js`。
- **測試檔名**：單元測試 `tests/unit/<id>*.test.mjs`（`npm test` 用萬用字元收，不必登記）；端對端 `tools/e2e_<id>*.cjs`，用 `?sport=<id>` 進站。後文的檔名與此不同時以這裡為準。
- **公開影片驗證**照平台第 11 節：影片與**所有衍生檔（含自己標的答案檔）**只放在工作階段的暫存資料夾，工作結束即丟；進版本庫的只有 `docs/<id>/TEST_REPORT.md` 裡的來源、授權、拍攝條件與數字，以及「找了什麼、能用幾支、不能用的原因」的表。後文若寫「答案可以進版本庫」，以這一條為準（不可以）。
- **上線分級的對應**：後文的「上線」＝平台的「完整上線」（manifest `status: 'beta'`）；「只上線標記／只給數值／降級」＝該功能以「只給數字」或不出現在選單處理，其餘功能照常；「不上線」＝該功能不出現在選單並在測試報告寫明原因。分級以功能為單位。

| 對平台的請求（軟式網球、匹克球） | 用途 |
|---|---|
| 把羽球的區域函式、CSV 函式、`rng`、`ratio` 重新匯出到 `js/sports/shared/`（和桌球規格的請求相同） | 標記核心 |
| 網球的分析核心接受可選的 `profile`（第 5.1 節）：`analyzeTennis(raw, { profile })`、`findStrokes` 以秒為單位的參數、指標表可覆寫、問題卡與矯正版可關閉；不傳時輸出逐位元相同。並把這組函式從 `js/sports/shared/` 匯出 | 揮拍分析。平台不處理時，兩個運動的揮拍分析延後（只上線標記），**不各自複製網球核心** |
| 揮拍結果頁的共用元件（清單、速度曲線、移除／補拍／改拍型） | 平台的 `pose-player.js` 加自己的清單即可時不需要 |

單元測試檔名改為 `tests/unit/soft-tennis*.test.mjs`、`tests/unit/pickleball*.test.mjs`（第 6.3 節的揮拍設定檔測試拆成 `soft-tennis-stroke.test.mjs`、`pickleball-stroke.test.mjs`；網球回歸那一項屬於平台的請求，放在平台的測試裡）；端對端 `tools/e2e_soft-tennis.cjs`、`tools/e2e_pickleball.cjs`。

## 1. 要做什麼

| 功能 | 軟式網球 | 匹克球 |
|---|---|---|
| A 比賽標記（回合總表、逐拍明細表、規則自動推導、統計、匯出） | ✔ | ✔ |
| C 單人揮拍分析（沿用網球流程） | ✔（正拍、反拍、發球／高壓） | ✔（抽球、截擊式快打、高壓；發球另有描述性指標） |
| 自動分析比賽影片 | ✘ 不做 | ✘ 不做 |

### 1.1 為什麼不做自動分析

- 軟式網球是橡膠球，擊球聲比硬式網球悶，場地多在戶外有風聲；匹克球的擊球聲很響，但公園場地常是好幾面場同時打。兩者都沒有實拍資料證明聲音可用。
- 兩者的球都小，單一鏡頭追不穩（排球的球大得多，實拍仍不穩定，`docs/TEST_REPORT.md` 8c）。
- 所以這一輪只做人工標記與單人揮拍分析。桌球若證明「聲音找回合」可行（`docs/table-tennis/SPEC.md` 第 7 節），之後再評估匹克球（列在第 11 節 M5）。

### 1.2 做不到、也不宣稱的事

追球、球速、落點自動判定、旋轉、自動判定得分方、出界與腳踩線（匹克球的非截擊區、發球踩線）的自動判定、匹克球發球是否合法的判決、球拍角度。

## 2. 共用架構：標記核心＋規則外掛

兩個運動（以及桌球）和羽球標記的差別只在**規則、選項表、球場圖**。所以每個運動提供同樣形狀的純函式模組，介面檔照羽球的範本寫：

| 每個運動自己提供（`js/sports/<id>/`） | 內容 |
|---|---|
| `vocab.js` | 賽別、球員代碼、技術表、結局與失誤原因、每一拍序可選的技術 |
| `court.js` | 球場尺寸常數、3×3 區域的界線與名稱（用 `badminton/zones.js` 的編號與左右對應） |
| `model.js` | `createMatch`、`newRally`、`newShot`、增刪改、`validateMatch`、遷移 |
| `rules.js` | `scoreTimeline(match)`、`matchState(match)`、`timelineIssues(match)`、字串格式化 |
| `derive.js`、`stats.js`、`export.js`、`demo.js` | 推導、統計、兩張 CSV＋JSON＋文字摘要、固定種子的示範比賽 |

- 若平台文件提供共用的標記能力，介面檔改用平台的；否則以 `js/app/badminton-{main,setup,tag,court,analysis,storage,dom}.js` 為範本，在 `js/app/<id>-*.js` 新寫。
- 直接 import、不複製的：`badminton/zones.js`（`isZone`、`zoneRow`、`zoneCol`、`directionOf`、`zoneToScreen`、`screenToZone`）、`badminton/export.js`（`csvCell`、`toCsv`、`BOM`）、`badminton/demo.js`（`rng`）、`badminton/stats.js`（`ratio`）、`js/app/charts.js`、`h()`。
- 不改羽球與網球的行為。DOM 一律用 `h()`，不用 `innerHTML`；影片只在本機讀。
- 儲存鍵名 `motionlab.soft-tennis.*`、`motionlab.pickleball.*`。

### 2.1 共用的資料形狀

```js
match = {
  sport: 'soft-tennis' | 'pickleball', version: 1,
  id, createdAt, updatedAt,
  meta: {
    title, date, event,
    discipline,                                 // 見各運動
    scoring: { ...各運動的參數 },
    us:  { name, players: [{ id: 'A', name, hand: 'R' }, { id: 'B', ... }] },
    opp: { name, players: [{ id: '1', ... }, { id: '2', ... }] },
    video: { name, duration } | null,
    mode: 'shot' | 'rally',
    startState: { ... } | 省略,                 // 影片從中途開始（各運動定義）
    edited: true | 省略,                        // 精華剪輯：比分未知
  },
  games: [ { no, ...每局開始時的安排 } ],
  rallies: [ rally ],
}
rally = {
  id: 'R001', game,
  kind: 'point' | 'let',                        // let＝重打，不計分
  tStart, tEnd, shots: [shot], totalShots: null,
  winner: 'Us' | 'Opp' | null,
  endType: '主動得分' | '受迫失誤' | '非受迫失誤' | null,
  errorReason: string | null,
  keyPlayer: 'A' | 'B' | null,
  override: { ... } | null,                     // 手動改過發球資訊
  note: '',
  // 各運動另加欄位（見下）
}
shot = {
  no, t, team, player,
  startZone: 1..9 | null,                       // 擊球者所在半場的區域（擊球者視角）
  endZone: 1..9 | 'OUT' | 'NET' | null,         // 對方半場的區域（接球方視角）
  type, hand: 'FH' | 'BH' | null,
  direction: null, initiative: null,            // null＝用自動值
}
```

- 區域一律 3×3、編號與左右對應同羽球（站在那個半場面向球網的視角；1–3 是靠網的一排）。介面的球場圖固定「我方在下、對方在上」。
- 隊伍交替、`End_Zone` 由下一拍的 `Start_Zone` 帶入、方向推導、得分方與結局建議、「得分的那一拍」的定義，全部照 `docs/badminton/SPEC.md` 5.2 與 6.3。
- 比分與發球資訊不存，每次由 `rules.js` 重算。`validateMatch` 拒絕錯的 `sport`、較新的 `version`、壞資料，並給中文原因。

### 2.2 共用的畫面（中文標籤）

首頁（選運動後）：「標記比賽（選影片）」「不用影片，直接記錄」「載入紀錄檔（JSON）」「分析揮拍（單人練習影片）」「先看示範（模擬資料）」；下方是存過的比賽。

比賽設定 → 標記畫面（比分列、影片、回合控制、逐拍輸入、結束回合、回合列表、只記回合模式、鍵盤快捷鍵、自動存檔、復原 ≥ 30 步）→ 分析頁（篩選、數據卡、長條圖、落點九宮格、表格、每個數字點得回回合清單、匯出）。細節同羽球規格 7.2–7.4；400 px 寬不溢出、點按目標 ≥ 44 px。各運動比分列要顯示的內容見下。

---

## 3. 軟式網球：規則引擎

### 3.1 賽別與參數

賽別：`MD`、`WD`、`XD`（雙打，預設 `MD`）、`MS`、`WS`。

| 參數 | 預設 | 選項 | 說明 |
|---|---|---|---|
| `games` 幾局制 | 7 | 3、5、7、9 | 先贏 `ceil(games/2)` 局者勝 |
| `gamePoints` 一般局 | 4 | 固定 | 先得 4 分；3-3 之後要連得 2 分（平分→領先→得局） |
| `finalGame` 決勝局 | `tiebreak7` | `tiebreak7`、`normal` | 局數到 `(games−1)/2` 平時的最後一局。`tiebreak7`：先得 7 分，6-6 之後要領先 2 分 |
| `partnerServeEvery` 雙打同一局內的換發 | 2 | 2、`game` | 2＝同隊兩人每 2 分輪流發；`game`＝一局由同一人發完，下次輪到該隊時換人 |
| `finalServeEvery` 決勝局換發 | 2 | 固定 | 每 2 分換到下一位 |
| `finalEndChange` 決勝局換邊 | `2then4` | `2then4`、`none` | 打完前 2 分換邊，之後每 4 分換邊 |
| `endChange` 一般局換邊 | `odd` | `odd`、`none` | 奇數局結束後換邊 |
| `serves` 每分幾次發球機會 | 2 | 固定 | 一發失誤 → 二發；兩次都失誤 → 雙發失誤失分 |

### 3.2 `games[]` 與手動指定

```js
games[0] = { no: 1, serveTeam: 'Us',                       // 第 1 局哪一隊發
             serveOrder: { Us: ['A', 'B'], Opp: ['1', '2'] },   // 各隊的發球先後（整場沿用，可逐局改）
             receive:    { Us: { right: 'A', left: 'B' }, Opp: { right: '1', left: '2' } } }   // 各隊誰接右區、誰接左區
```

之後各局缺的欄位沿用上一局。`rally.override = { server, receiver }` 手動指定並從那裡接續。

### 3.3 `scoreTimeline(match)`

每一分回傳 `{ game, isFinalGame, pointsBefore: {us, opp}, pointsAfter, gamesBefore: {us, opp}, serveTeam, server, serveCourt: 'right'|'left', receiver, callBefore, isDeuce, gamePointFor, matchPointFor, endChangeAfter, gameOver, matchOver, scoreKnown }`。

設這一局已打的計分數 `n = us + opp`（`kind: 'let'` 與 `winner: null` 不算）。

1. **發球區**：`n` 為偶數 → 右區，奇數 → 左區（每局從右區開始）。
2. **哪一隊發**（一般局）：第 `g` 局由 `games[0].serveTeam`（`g` 奇數）或另一隊（偶數）發整局。
3. **哪一位發**（雙打一般局）：該隊的 `serveOrder = [p0, p1]`。
   - `partnerServeEvery = 2`：`floor(n / 2)` 為偶數 → `p0`，奇數 → `p1`。
   - `partnerServeEvery = 'game'`：該隊第 `j` 次的發球局（從 0 起算）由 `serveOrder[j mod 2]` 發整局。
   單打：就是那一位。
4. **決勝局**（`isFinalGame`：雙方局數都是 `(games − 1) / 2`，且 `finalGame = 'tiebreak7'`）：輪次 `k = floor(n / 2)`。先發隊伍照第 2 點的交替算出，設為 `X`，另一隊 `Y`。雙打的順序環是 `[X.p0, Y.p0, X.p1, Y.p1]`，第 `k` 輪由環的第 `k mod 4` 位發；單打是 `X`、`Y` 交替。
   `finalGame = 'normal'` 時決勝局照一般局處理。
5. **接發者**：接發隊在 `receive` 裡負責 `serveCourt` 那一區的人。單打就是對手。
6. **一局結束**：一般局——某方 ≥ 4 且領先 ≥ 2。決勝局（`tiebreak7`）——某方 ≥ 7 且領先 ≥ 2。
7. **報分字串 `callBefore`**（發球方在前）：一般局用 `0`、`1`、`2`、`3`；雙方都 ≥ 3 且同分 →「平分」；都 ≥ 3 且差 1 →「發球方領先」或「接發方領先」。決勝局直接用數字。匯出的 `Game_Score` 另用純數字 `我方-對方`。
8. **局點／賽末點**：`gamePointFor` 是「這一分若他贏就得局」的那一方（可為 `null`）；`matchPointFor` 是同時得勝的情況。
9. **換邊 `endChangeAfter`**：`endChange = 'odd'` 時，奇數局結束的那一分為真；決勝局 `2then4` 時，該局打完第 2、6、10、14… 分（`n_after mod 4 = 2`）為真。
10. **一場結束**：某方局數到 `ceil(games / 2)`。
11. `override`、影片從中途開始（`meta.startState = { game, games: {us, opp}, points: {us, opp} }`，並在該局的 `games[]` 記第一分的發球隊）、精華剪輯（`edited`：比分未知、發球只看 `override`）的處理方式同羽球規格 12.4、12.6。

### 3.4 回合的額外欄位與選項

`rally.serveNo: 1 | 2`（這一分用的是一發還是二發；雙發失誤時為 2 且沒有擊球進場）、`rally.formation: { Us, Opp }`（可空）。

| 欄位 | 選項 |
|---|---|
| 技術：發球 | 上手平擊、上手切球、下手切球、其他發球 |
| 技術：底線 | 接發球、正拍抽球、反拍抽球、中高球（半高球）、高吊球、切球短球 |
| 技術：網前 | 正拍截擊、反拍截擊、攔截（前衛搶截）、高壓扣殺、撲擊 |
| 其他 | 其他 |
| 位置角色（雙打，每位球員在這一分） | 前衛、後衛 |
| Formation | 雁行陣（一前一後）、雙後衛並行、雙前衛並行 |
| Error_Reason | 下網、出界、雙發失誤、接發球失誤、截擊失誤、被穿越、搶球／讓球、其他 |
| End_Type | 主動得分、受迫失誤、非受迫失誤 |

主動性建議：高壓扣殺、攔截、撲擊、截擊 → 主動；高吊球（在被壓迫後）、接發球 → 相持；其餘相持。手動優先。隊形建議：依兩位球員擊球的 `startZone` 排（靠網排＝前衛）推，資料不足留空。

### 3.5 統計

| 區塊 | 內容 |
|---|---|
| 總覽 | 各局比分、發球局保住／被破的局數、總分、平均與最長拍數與時長 |
| 發球 | 一發進球率、一發得分率、二發得分率、雙發失誤數；每位發球者；右區／左區 |
| 接發 | 每位接發者的接發局得分率、接發球失誤率 |
| 關鍵分 | 局點、賽末點、平分後的得分率；決勝局的得分率 |
| 前衛 | 每位球員在網前（`startZone` 1–3）的擊球數、截擊與攔截的得分數與失誤數、**前衛參與率**（該隊有逐拍的回合裡，前衛至少碰到一次球的比例） |
| 後衛 | 底線抽球的次數、方向分布（直線／斜線／中路）、高吊球比例、失誤數 |
| 落點 | 雙方擊球落點九宮格（次數與得分數） |
| 回合長度 | 拍數區間 1–2、3–4、5–8、9+ 的回合數與我方勝率 |
| 失分原因 | `Error_Reason` 與 `Key_Player` 分布 |
| 隊形 | 各隊形下的我方勝率（有填才算） |

### 3.6 匯出

回合總表：`Game_No, Game_Score, Games_Score, Rally_ID, Serve_Team, Server, Serve_Court, Serve_No, Receiver, Total_Shots, Duration_Sec, Winner, End_Type, Error_Reason, Key_Player`；附加 `Final_Game, Game_Point, Match_Point, Formation_Us, Formation_Opp, Start_Time, End_Time, Note`。
逐拍明細表：`Rally_ID, Shot_No, Hitter, Role, Start_Zone, End_Zone, Shot_Type, Hand, Direction, Initiative, Time_Sec`。

---

## 4. 匹克球：規則引擎

### 4.1 球場與區域

球場 13.41 × 6.10 m（和羽球雙打場同樣大小）；球網兩側各 2.13 m 是非截擊區（俗稱廚房）；網高中央 0.864 m、邊線處 0.914 m。區域 3×3：第 1 排＝廚房（0–2.13 m）、第 2 排＝過渡區（2.13–4.42 m）、第 3 排＝底線區（4.42–6.705 m）；橫向三等分。所以「第 1 排」剛好就是廚房。

### 4.2 賽別與參數

賽別：`MD`、`WD`、`XD`（雙打，預設）、`MS`、`WS`。

| 參數 | 預設 | 選項 | 說明 |
|---|---|---|---|
| `mode` 計分方式 | `sideout` | `sideout`、`rally` | 發球方得分制／每球得分制 |
| `points` | 11 | 11、15、21 | 領先 2 分才贏，沒有封頂 |
| `bestOf` | 3 | 1、3、5 | |
| `endChangeAt` 決勝局換邊分數 | 6（15 分制 8、21 分制 11） | 數字或 `null` | 最後一局第一次有人到這個分數時換邊 |
| `firstTurnSingleServer`（`sideout` 雙打） | `true` | 固定 | 每局第一個發球輪只有一位發球者（以「第 2 發球員」開始） |
| `rallyFreezeAt`（`rally`） | `null` | `null` 或數字 | 某隊分數 ≥ 這個值時，該隊只有在自己發球的回合贏才得分；接發時贏只取得發球權 |
| `rallyPlayersSwap`（`rally` 雙打） | `false` | `true`、`false` | 發球方得分後兩人是否左右互換 |

每球得分制在各聯賽的細節不同，這裡只提供上面兩個參數，設定畫面要寫明「請依你的賽事規定選擇」。

### 4.3 `games[]`

```js
games[0] = { no: 1, serveTeam: 'Us',
             startRight: { Us: 'A', Opp: '1' } }    // 局開始時各隊站右半區的人（雙打）
```

下一局的 `serveTeam` 預設是上一局先發方的對手（可改）；`startRight` 沿用（可改）。

### 4.4 位置（雙打）

每一隊的位置只由「自己的分數」與「有沒有互換過」決定：

- `sideout` 模式：**某隊分數是偶數時，該隊的 `startRight` 球員在右半區；奇數時在左半區**。（發球方每得 1 分兩人互換；接發方不動；只有發球方會得分，所以分數奇偶就代表換過幾次。）
- `rally` 模式：`rallyPlayersSwap = false` 時位置整局不變（`startRight` 在右）；`true` 時，只有「發球方贏的那一分」讓發球方互換（要記互換次數的奇偶，不能只看分數）。

`positions(team)` 回傳 `{ right, left }`。

### 4.5 `scoreTimeline(match)`：`sideout` 模式

狀態：`serveTeam`、`serverNo`（1 或 2）、`server`（球員）、雙方分數。每一分回傳
`{ game, scoreBefore: {us, opp}, scoreAfter, gamesBefore, serveTeam, server, serverNo, serveCourt, receiver, callBefore, sideOutAfter, gamePointFor, matchPointFor, endChangeAfter, gameOver, matchOver, scoreKnown }`。

1. **局開始**：`serveTeam = games[g].serveTeam`；`server` = 該隊在右半區的人；雙打 `serverNo = 2`（`firstTurnSingleServer`），單打沒有 `serverNo`。
2. **發球區 `serveCourt`**：發球者當下所站的半區。雙打由 4.4 推；單打是「發球者分數偶數 → 右、奇數 → 左」。
3. **接發者**：接發隊站在同名半區的人（兩隊面對面，各自的右區互為對角）；單打就是對手。
4. **發球方贏**：發球方 +1；雙打發球方兩人互換（由 4.4 的奇偶自然得到）；同一人繼續發（所以換到另一個半區）。
5. **發球方輸**（沒有人得分）：
   - 雙打且 `serverNo = 1` → `serverNo = 2`，`server` 換成搭檔（從他當下站的半區發），`sideOutAfter = false`。
   - 雙打且 `serverNo = 2`，或單打 → **換發球權**：`serveTeam` 換隊；雙打 `serverNo = 1`，`server` = 新發球隊此刻站在右半區的人；`sideOutAfter = true`。
6. **報分 `callBefore`**：雙打 `發球方分數-接發方分數-serverNo`（局開始是 `0-0-2`）；單打 `發球方分數-接發方分數`。
7. **一局結束**：某方 ≥ `points` 且領先 ≥ 2。只有發球方能在自己的發球中結束一局。
8. **局點**：`gamePointFor` 只可能是發球方（他贏這一分就得局）。
9. **換邊**：每局結束後；最後一局第一次有一方到 `endChangeAt` 時 `endChangeAfter = true`（換邊不改變 `serverNo` 與位置的奇偶規則）。
10. `kind: 'let'`、`winner: null` 不改變狀態。`override = { serveTeam, server, serverNo }` 手動指定並接續。影片從中途開始：`meta.startState = { game, games, points, serveTeam, server, serverNo }`，位置由分數奇偶與 `startRight` 推，和使用者指定的發球者不一致時以使用者為準並回推 `startRight`。精華剪輯同羽球。

### 4.6 `scoreTimeline`：`rally` 模式

1. 每一分的贏方 +1，**例外**：`rallyFreezeAt` 有值、贏方分數 ≥ 該值、而且贏方是接發方 → 不加分，只換發球權。
2. 贏方是接發方 → 換發球權；贏方是發球方 → 繼續發。
3. 沒有第 2 發球員。雙打發球者 = 發球隊裡站在「依該隊分數奇偶決定的半區」的人（偶數 → 右）；單打同理決定半區。
4. 位置照 4.4。其餘（接發者、局與場的結束、換邊）同 4.5。`callBefore` 是 `發球方分數-接發方分數`。

### 4.7 回合的額外欄位、選項與一致性提示

| 欄位 | 選項 |
|---|---|
| 技術：發球 | 高深發球、平快發球、旋轉發球、其他發球 |
| 技術：第 2 拍 | 回發球（深）、回發球（短）、其他 |
| 技術：第 3 拍 | 第三拍小球、第三拍抽球、第三拍高吊 |
| 技術：一般 | 丁克（網前小球）、截擊、快打（加速球）、卸力回擋（重置）、抽球、高吊球、高壓扣殺、繞柱球、其他 |
| `shot.contact`（可空） | 落地後擊球、截擊（不落地） |
| Error_Reason | 下網、出界、發球失誤、回發球失誤、非截擊區違規（進廚房截擊）、兩跳規則違規、被打穿、其他 |
| End_Type | 主動得分、受迫失誤、非受迫失誤 |

不擋輸入、只顯示提示的一致性檢查（`derive.js` 的 `consistencyNotes`）：

- 第 1、2、3 拍不可能是截擊（發球與回發球都要先落地）：第 2 或第 3 拍的 `contact` 是「截擊」→ 提示「兩跳規則：這一拍應該落地後才打，或應記為違規」。
- `contact` 是「截擊」而 `startZone` 在第 1 排 → 提示「在非截擊區內截擊，是否應記為違規？」
- 發球的 `endZone` 在第 1 排（落在廚房）→ 建議得分方為接發方、原因「發球失誤」。

### 4.8 推導與統計

- **到網前**（推導）：某隊在這一回合第一次有球員在第 1 排附近擊球（`startZone` 1–3）的拍序；沒有就空。
- 統計：

| 區塊 | 內容 |
|---|---|
| 總覽 | 各局比分、回合數、換發球權次數、平均與最長拍數與時長 |
| 發球輪 | 每個發球輪平均得幾分；我方發球時的回合勝率、接發時的回合勝率（`sideout` 模式兩者意義不同，分開列）；每位發球者；發球失誤數 |
| 第三拍 | 我方是發球方的回合裡，第 3 拍三種選擇的次數、該回合勝率、第 3 拍失誤率 |
| 回發球 | 深／短的次數與該回合勝率、失誤率 |
| 網前 | 丁克回合（雙方連續 ≥ 4 拍都是丁克）的次數與我方勝率；丁克失誤數；快打的次數、直接得分數、失誤數 |
| 到網前 | 我方發球與接發時，到網前的拍序分布；「接發方先到網前」的比例 |
| 落點 | 雙方擊球落點九宮格（第 1 排＝廚房） |
| 違規 | 非截擊區違規、兩跳規則違規的次數（每位球員） |
| 回合長度 | 拍數區間 1–3、4–6、7–12、13+ 的回合數與我方勝率 |
| 失分原因 | `Error_Reason`、`Key_Player` 分布；每位球員的非受迫失誤數 |
| 被針對（雙打） | 定義同羽球（同隊同一人連續擊球的最長串 ≥ 4） |

### 4.9 匯出

回合總表：`Game_No, Call, Rally_ID, Serve_Team, Server, Server_No, Serve_Court, Receiver, Total_Shots, Duration_Sec, Winner, Point_Scored, Side_Out, End_Type, Error_Reason, Key_Player`；附加 `Score_After, Game_Point, Third_Shot, Kitchen_Arrival_Us, Kitchen_Arrival_Opp, Start_Time, End_Time, Note`。`Point_Scored` 是「這一分有沒有人得分」（`sideout` 模式下發球方輸時為 0）。
逐拍明細表：`Rally_ID, Shot_No, Hitter, Start_Zone, End_Zone, Shot_Type, Contact, Hand, Direction, Initiative, Time_Sec`。

---

## 5. 揮拍分析：沿用網球流程

### 5.1 共用的做法

- 入口、選人、逐格姿勢、找揮拍、結果頁、移除／補拍／改拍型、3D 骨架重播、CSV：直接用網球的（`js/app/tennis-analyze.js`、`tennis-main.js` 的流程、`tennis-viewer3d.js`、`js/sports/tennis/{series,strokes,metrics,session}.js`）。
- 每個運動有一份**設定檔** `js/sports/<id>/stroke-profile.js`，交給網球的分析函式：`{ algo, typeNames, typesEnabled, minSpeed, peakHalfSec, minGapSec, metrics: [...每個指標的名稱、適用拍型、是否只描述、目標與門檻], spacingMode, enableCorrection, enableDiagnosis, notes }`。
- 需要網球核心加的可選參數（預設值維持現狀，網球的輸出要逐位元相同，加回歸測試）：
  - `analyzeTennis(raw, opts)` 接受 `opts.profile`；沒給就是現在的行為。
  - `findStrokes` 接受以秒為單位的 `peakHalfSec`、`minGapSec`、`minSpeed`。
  - `METRICS` 的目標與門檻可由 `profile.metrics` 覆寫；`diagnose` 與 `correct` 在 `enableDiagnosis`／`enableCorrection` 為 `false` 時不執行。
- 紀錄另存（`sport` 欄位不同），**不和網球的「我的進度」混在一起**；v1 不做跨次比較與前後對照（列在 M5）。
- 幀率規則沿用網球（< 24 fps 警告）；匹克球的短動作在 < 30 fps 時另加一行「動作很短，幀率低時容易漏拍」。

### 5.2 軟式網球：哪些直接沿用、哪些要改

軟式網球的球輕、拍輕，多用西方式握拍，**反拍用和正拍同一個拍面、幾乎都是單手**。

| 網球的項目 | 軟式網球 | 說明 |
|---|---|---|
| 找揮拍（手腕速度峰值、最小間隔約 1 秒） | 沿用 | 底線對抽節奏相近 |
| 拍型：正拍 | 沿用 | |
| 拍型：單手反拍 | 沿用，顯示名稱改「反拍」 | |
| 拍型：雙手反拍 | 關閉（`typesEnabled` 不含 `backhand2`）；偵測到雙手就歸到「反拍」並標「雙手握拍」 | 少見 |
| 拍型：發球／高壓 | 沿用，名稱「發球／高壓扣殺」。**下手切球發球**手腕不過頭，會被歸成正拍 → 結果頁說明，使用者可改成「下手發球」（只列出、不算指標） | |
| `turn` 引拍轉肩、`xfactor` 肩髖扭轉 | 沿用量法；目標值標「參考（取自硬式網球的暫定值）」 | |
| `knee` 引拍時膝蓋 | 沿用 | |
| `lean` 上身前傾 | 沿用量法；只描述 | 軟式網球擊球點較前、較高，前傾的合理範圍可能不同 |
| `finish` 收拍高度 | 沿用量法；只描述 | 收拍繞過頭頂或肩膀的打法都常見 |
| `offImpact`、`offPrep` 非持拍手 | 只描述 | |
| `elbow` 擊球手肘 | 沿用（原本就只描述） | |
| `space` 揮拍空間 | 數值模式（`number`），不分類、不標示 | 分類門檻是硬式網球的暫定值 |
| 問題卡（`diagnose`）與矯正版（`correct`） | **關閉** | 網球的門檻本身沒有經過教練或研究資料校正（`TEST_REPORT.md` 7a），不能再搬到另一種運動 |
| 新增 `impactHeight` 擊球時手腕高度（相對髖中點，倍軀幹長） | 新增，只描述 | 軟式網球強調高打點 |

### 5.3 匹克球：哪些直接沿用、哪些要改

匹克球的揮拍幅度小、節奏快，丁克與卸力回擋的手腕速度很低。

| 網球的項目 | 匹克球 | 說明 |
|---|---|---|
| 找揮拍 | 參數改：`minSpeed` 起點 2.0 m/s、`minGapSec` 0.5、`peakHalfSec` 0.2；`swingLike` 的位移門檻由設定檔給 0.2 m | 網前快打兩拍可以只隔半秒 |
| 丁克、卸力回擋 | **不分析**（速度低於門檻，找不穩）。結果頁寫明「只分析抽球、快打、高壓與發球」 | |
| 拍型：正拍／反拍（單手）／雙手反拍 | 沿用 | 雙手反拍在匹克球常見 |
| 拍型：發球／高壓 | 改名「高壓扣殺」（手腕過頭） | 匹克球發球是下手 |
| 新拍型：下手發球 | 使用者在結果頁把某一拍標成「發球」（自動只在「影片第一拍而且手腕全程低於肩」時建議） | |
| `turn`、`xfactor` | 只描述 | 動作小，硬式網球的目標不適用 |
| `knee` | 沿用量法，只描述 | |
| `lean`、`finish`、`offImpact`、`offPrep`、`space` | 不顯示 | 沒有對應的技術要求 |
| `elbow` | 沿用 | |
| 問題卡與矯正版 | 關閉 | 同上 |
| 新增 `wristPeak` 手腕峰值速度 | 顯示 | |
| 新增 `swingAngle` 揮拍軌跡仰角 | 顯示（量法同桌球規格 8.4） | |
| 新增（只有標成「發球」的拍）`serveContactHeight`：擊球格時持拍手腕相對髖中點的高度（cm，負值＝低於髖）；`serveArc`：擊球前 0.1 秒手腕的垂直速度方向（向上／向下） | 只描述，固定加註：「手腕不是球拍，也看不到球；**這不能用來判定發球是否合法**。」 | 使用者常想知道自己的發球擊球點高不高 |

### 5.4 做不到的

球拍角度與拍面、擊球點（球）的位置、球速與旋轉、兩人同時分析、動作對錯的判斷、匹克球的丁克與卸力。

## 6. 測試

### 6.1 單元測試：軟式網球規則（`tests/unit/soft-tennis.test.mjs`）

- **手算序列**：七局制雙打，第 1 局 4-2（逐分核對發球者、發球區、接發者、報分）；一局打到平分後 6-4；局數 3-3 進決勝局，逐分核對 12 分的發球者（四人各 2 分循環）與第 2、6、10 分後的換邊；決勝局 6-6 後打到 9-7；`partnerServeEvery = 'game'` 的對照序列；單打對照。
- **隨機比賽的性質測試（至少 300 場；局數制、單雙打、兩種 `partnerServeEvery`、兩種 `finalGame` 隨機）**：
  1. 每局終局分數合法（一般局贏方 ≥ 4 且領先 ≥ 2、超過 4 時恰好領先 2；決勝局同理以 7）。
  2. 贏的局數到 `ceil(games/2)` 的那一分才 `matchOver`，而且雙方局數和 ≤ `games`。
  3. 一般局整局都是同一隊發；相鄰兩局發球隊不同。
  4. `partnerServeEvery = 2`：同隊兩人在一局內每 2 分輪替，任一局同一人不連發超過 2 分；`'game'`：一局內同一人，該隊相鄰兩個發球局不同人。
  5. 發球區：每局第 1 分右區，之後交替。
  6. 接發者永遠是接發隊、而且是負責那一區的人；一局內每位接發者只接固定一區。
  7. 只有在局數到 `(games−1)/2` 平時才出現 `isFinalGame`；決勝局每位球員連發恰好 2 分（最後一輪可不滿），四人循環、兩隊交替。
  8. 決勝局換邊只發生在 `n_after mod 4 = 2`；一般局換邊只發生在奇數局結束。
  9. `gamePointFor` 為某方的那一分若由他贏，`gameOver` 一定為真；`gamePointFor` 為 `null` 的那一分不可能結束一局。
  10. 插入 `let`、取前綴、設 `override` 的性質同桌球規格 10.1 第 9–11 項。
- **故意改壞 ≥ 8 處**（平分門檻、決勝局分數、換邊週期、發球區起點、決勝局順序環、`partnerServeEvery` 的輪替、接發者取另一區、最後一局判定）：每處都有測試失敗。
- 推導、每個統計指標（手寫小比賽核對分子分母）、CSV 表頭逐字相符與跳脫、JSON 來回、壞檔與新版本被拒絕、示範資料（固定種子、通過 `timelineIssues`、一發進球率落在合理範圍）。

### 6.2 單元測試：匹克球規則（`tests/unit/pickleball.test.mjs`）

- **手算序列**：`sideout` 雙打從 `0-0-2` 起 20 個回合，逐回合核對報分、發球者、`serverNo`、發球區、接發者、四人位置、是否換發球權；單打 12 個回合；`rally` 模式（有無 `rallyFreezeAt`、有無 `rallyPlayersSwap`）各 12 個回合；決勝局換邊。
- **隨機比賽的性質測試（至少 300 場；模式、單雙打、`points`、`bestOf` 隨機）**：
  1. `sideout`：每一分只有發球方的分數可能增加，而且每個回合最多增加 1 分；接發方贏的回合 `Point_Scored = 0`。
  2. `sideout` 雙打：每局第一個發球輪只有一位發球者；之後每個發球輪恰好最多兩位、順序是 1 → 2；`serverNo` 只在發球方輸時改變。
  3. `sideout` 雙打位置不變式：任何時刻，每一隊「`startRight` 球員在右半區 ⇔ 該隊分數為偶數」。
  4. 換發球權後第一位發球者站在右半區；發球方得分後同一人換到另一個半區發。
  5. 接發者永遠在發球者的對角（同名半區）；接發隊的位置在對方的發球輪中不變。
  6. `sideout` 單打：發球區 = 發球者分數的奇偶。
  7. 終局分數合法（贏方 ≥ `points`、領先 ≥ 2）；`sideout` 模式下每一局的最後一分一定是發球方贏的。
  8. `rally`、沒有 `rallyFreezeAt`：每個計分回合雙方分數和恰好 +1；有 `rallyFreezeAt` 時，被凍結的一方只在自己發球時加分，而且每一局最後一分一定是發球方贏的。
  9. 報分字串能被解析回同樣的狀態；局開始一定是 `0-0-2`（雙打 `sideout`）。
  10. `let`、前綴、`override` 的性質同上。
- **故意改壞 ≥ 8 處**（局開始 `serverNo = 1`、第 2 發球員輸了不換發球權、換發球權後由左區的人發、接發方也互換、接發方得分、位置奇偶反了、凍結條件、決勝局換邊分數）：每處都有測試失敗。
- 一致性提示（4.7 的三條）、「到網前」、第三拍統計、丁克回合、CSV、JSON、示範資料。

### 6.3 單元測試：揮拍設定檔（`tests/unit/racket-variants-stroke.test.mjs`）

- **網球回歸**：不傳 `profile` 時，`analyzeTennis` 對既有合成資料的輸出和改動前逐位元相同（先存一份雜湊）。
- 軟式網球設定檔：合成的雙手反拍被歸到「反拍」並有標記；問題卡與矯正版沒有輸出；每個指標都帶「只描述」。
- 匹克球設定檔：合成的兩拍相隔 0.6 秒都被找到（網球預設會只留一拍）；手腕峰值 1.5 m/s 的合成丁克不被列入；標成發球的拍有 `serveContactHeight`，其他拍沒有。
- 左手鏡射後數值一致。

### 6.4 瀏覽器端對端（`tools/e2e_soft-tennis.cjs`、`tools/e2e_pickleball.cjs`；400×860 與 1280×900）

每個運動：

- 示範資料載入、分析頁每一區塊有內容、篩選有作用、數字點得回回合清單。
- 不用影片記分：軟式網球——雙打兩局加一個進到平分的局、以及從局數 3-3 開始（用 `startState`）的決勝局前 8 分；匹克球——`sideout` 雙打前 14 個回合（含兩次換發球權）、`rally` 模式 8 個回合。每一分畫面上的報分、發球者、發球區、接發者和手算相同。
- 逐拍記一個 6 拍的回合（鍵盤完成其中一拍）；匹克球的三條一致性提示各觸發一次。
- 改、刪、插入、復原與重做；重新整理後還在；JSON 來回相同；CSV 表頭正確；名稱填帶標籤的字串不被當成 HTML；10 種竄改過的檔案被拒絕並留在首頁。
- 揮拍分析：注入模擬姿勢序列走到結果頁；移除、補拍、改拍型、匯出 CSV；沒有問題卡。
- 沒有主控台錯誤、沒有橫向溢出；切換運動正常；網球、羽球既有的端對端檢查重跑通過。

## 7. 公開影片驗證

素材規則同 `docs/table-tennis/SPEC.md` 10.3（只用可直接下載的公開來源如 Wikimedia Commons、Internet Archive、Hugging Face 資料集；不繞過登入、機器人驗證、地區限制；只在本機；影片、畫面、關節點不進版本庫；結果寫進各自的 `TEST_REPORT.md`）。

### 7.1 標記功能（A）：用真實比賽驗證規則與可用性

標記功能不從影像量東西，驗證的是「規則引擎和真實比賽對得上」與「記得完」。

| 項目 | 軟式網球 | 匹克球 |
|---|---|---|
| 素材 | 有記分板（或裁判報分聽得清楚）的比賽影片 ≥ 2 場，其中至少一場進到決勝局；找不到決勝局的影片就只驗一般局並在報告註明 | 有報分或記分板的雙打比賽 ≥ 2 場（發球方得分制）；若找得到每球得分制的比賽再加 1 場 |
| 做法 | 規劃者用「只記回合」模式從頭記到尾，只輸入每一分的得分方（與一發／二發） | 同左，只輸入每個回合的贏方 |
| 通過條件 | 引擎推出的局分、每局比分與影片**完全一致**；抽查 ≥ 40 分的發球者與發球區和畫面一致，不一致數為 0；決勝局的換邊時機與畫面一致 | 引擎推出的每一次報分（含第幾發球員）與影片**完全一致**，≥ 60 個回合；發球者與接發者抽查 ≥ 40 個回合，不一致數為 0 |
| 不一致時 | 先判斷是規則寫錯、參數預設不對、還是該賽事用了別的規則；前兩者要修，第三種在報告列為「此賽事規則不同」並確認有對應的參數可選 | 同左 |
| 逐拍可用性 | 每個運動逐拍標 ≥ 15 個回合，記下每一拍的平均點按數與「找不到合適技術名稱」的次數；> 10% 的拍子找不到合適名稱 → 修選項表 | 同左 |

### 7.2 揮拍分析（C）

| 項目 | 軟式網球 | 匹克球 |
|---|---|---|
| 素材 | 單人底線抽球或發球練習 ≥ 3 支、≥ 2 位球員、合計 ≥ 40 拍；≥ 30 fps，球員身高 ≥ 畫面高度 15% | 單人抽球／快打／高壓／發球 ≥ 3 支、≥ 2 位球員、合計 ≥ 40 拍 |
| 答案 | 逐格數拍、標拍型 | 同左；另標哪些是丁克（預期不被列入） |
| 切分 | 一半拍數開發用，一半調整定案後才評分 | 同左 |

門檻（看沒調過的那一半）：

| 項目 | 上線 | 未達標時 |
|---|---|---|
| 找到的拍：召回 ≥ 85%、精確 ≥ 85%（匹克球的丁克不算漏） | 揮拍分析上線 | 召回或精確 < 70% → 該運動的揮拍分析不上線 |
| 拍型正確 ≥ 80% | 顯示自動拍型 | 否則拍型預設「未分類」，由使用者選 |
| 同一支影片跑兩次：拍數相同；角度類指標差的中位數 ≤ 5°（比照網球 7d 的量法，寫出實測數字） | 上線 | 超過的指標拿掉或標「不穩定」 |
| 每一格都有偵測到人 ≥ 90%，沒有跳到別人身上 | 上線 | 寫進限制 |

角度的絕對準確度沒有真值可比，報告照實寫「未驗證」。

### 7.3 上線等級

| 等級 | 條件 |
|---|---|
| 上線（標記＋揮拍） | 6.1–6.4 全過，7.1 通過，7.2 的第一列與第三列達標 |
| 只上線標記 | 6.1、6.2、6.4（標記部分）全過且 7.1 通過，但 7.2 未達標或素材不足 |
| 不上線 | 7.1 發現規則引擎與真實比賽不一致而且兩輪修正後仍不一致，或找不到任何可核對的比賽影片而使用者也沒有確認規則 |

> **實作狀態（2026-12-26）**：兩個運動的比賽標記（A）都做好了，6.1–6.4 的標記部分全過，但 7.1 可核對的比賽影片是 0 場、規則預設也還沒確認，所以依本節「不上線」：manifest 維持 `planned`（程式與測試保留，端對端在瀏覽器裡暫時改成 `beta` 測完整流程）。揮拍分析（C）因為平台還沒提供網球核心的 profile（第 0 節）沒有做。詳見 `docs/pickleball/TEST_REPORT.md`、`docs/soft-tennis/TEST_REPORT.md`。

## 8. 審查方式

每個里程碑交付後由規劃者審查（重跑測試、手算抽查、故意改壞、讀程式、兩種螢幕尺寸實際操作），**最多兩輪**；仍未達標的照實寫進測試報告並依 7.3 降級。

## 9. 硬性規定

不用建置工具、原生 ES module、不新增相依套件、不從網路載入任何東西；純邏輯不碰 DOM；DOM 用 `h()`；不改其他運動的行為（共用檔只加可選參數並重跑該運動的測試）；文字自己寫，不用任何品牌或聯賽名稱；不放影片、截圖、個人資料進版本庫。

## 10. 這一輪不做

自動分析比賽影片、雙打兩人同時的揮拍分析、跨次比較與「我的進度」、3D 回合重播、播放時的畫面標註與分享卡、多場彙整、輪椅賽制、匹克球的其他每球得分變體（超出 4.2 兩個參數能表達的）。

## 11. 里程碑

| | 內容 | 驗收 |
|---|---|---|
| M0 | 素材調查（7.1、7.2 的表）；確認平台文件的介面；使用者確認第 12 節的規則預設 | 素材清單與預設值 |
| M1 | 兩個運動的核心（`vocab`、`court`、`model`、`rules`、`derive`、`stats`、`export`、`demo`） | 6.1、6.2 |
| M2 | 兩個運動的標記介面與分析頁 | 6.4 的標記部分；7.1 |
| M3 | 網球核心的可選參數（含回歸）＋兩份揮拍設定檔＋入口與結果頁 | 6.3、6.4 的揮拍部分 |
| M4 | 揮拍分析的公開影片驗證、測試報告、依 7.3 定上線等級 | 7.2、7.3 |
| M5（之後） | 匹克球的聲音找回合（視桌球的結果）、跨次比較、分享卡 | — |

兩個運動可以平行做；軟式網球的 M1–M2 不依賴匹克球。

## 12. 需要使用者決定的事

1. **軟式網球的規則預設**：七局制、決勝局 7 分、雙打同一局內每 2 分換發球員、奇數局後換邊、決勝局前 2 分後換邊之後每 4 分換邊。台灣的比賽（中小學聯賽、全國賽、國際賽）若常用別的組合，請指定預設。
2. **匹克球的預設**：發球方得分制、11 分、三戰兩勝。每球得分制只提供第 4.2 節的兩個參數，夠不夠用。
3. **技術名稱表**（3.4、4.7）是否符合教學與研究的慣用語（例如「丁克」「卸力回擋」「中高球」「攔截」）。
4. 有沒有可提供的**自己拍的比賽與練習影片**（已取得同意）；公開素材裡軟式網球的固定機位練習影片可能很少。
