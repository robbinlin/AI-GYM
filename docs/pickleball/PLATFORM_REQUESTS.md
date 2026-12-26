# 對平台的請求（匹克球、軟式網球）

規格：`docs/racket-variants/SPEC.md` 第 0 節。這兩個運動共用下面的請求；軟式網球的文件指向這裡。

## 1. 把「球拍類比賽標記」的共用核心與介面搬到 shared（需要）

目前兩個運動的標記核心與介面是**逐字相同的兩份**（平台規則不准跨運動 import）：

| 檔案（匹克球） | 檔案（軟式網球） | 內容 |
|---|---|---|
| `js/sports/pickleball/kit.js` | `js/sports/soft-tennis/kit.js` | 回合／擊球的資料形狀、`syncMatch`、增刪改、隊伍交替、落點帶入、方向、結局建議、`validateMatch` 的共同部分、復原堆疊、CSV 的公式防護 |
| `js/app/pickleball-tagui.js` | `js/app/soft-tennis-tagui.js` | 首頁區塊、比賽設定、標記畫面（比分列、影片／碼表、逐拍輸入、球場九宮格、回合列表、鍵盤）、分析頁的共用元件、匯出 |
| `css/pickleball.css` | `css/soft-tennis.css` | 只差前綴 |

`tests/unit/pickleball-kit.test.mjs` 檢查兩份一致（樣式只差前綴），改一份沒改另一份會失敗。
請求的 diff（純搬移，行為不變）：

```diff
+ js/sports/shared/racket-tagging.js   ← js/sports/pickleball/kit.js 原封不動（它只 import js/sports/shared/tagging-zones.js）
+ js/app/shared/racket-tagui.js        ← js/app/pickleball-tagui.js 原封不動（import 路徑 ./shared/… 改成 ./…、../charts.js、../../sports/shared/…）
- js/sports/pickleball/kit.js、js/sports/soft-tennis/kit.js（改成 export * from '../shared/racket-tagging.js'）
- js/app/pickleball-tagui.js、js/app/soft-tennis-tagui.js（改成 export * from './shared/racket-tagui.js'）
```

CSS 因為平台的範圍規則（每條規則要以運動前綴開頭）不能共用，維持各自一份。桌球的規格（`docs/table-tennis/SPEC.md`）也是同樣的「標記核心＋規則外掛」，搬到 shared 後可以直接用。

## 2. 網球分析核心的可選 profile（揮拍分析需要；這一版沒有做）

規格 5.1 要的：`analyzeTennis(raw, { profile })`、`findStrokes` 以秒為單位的 `peakHalfSec`／`minGapSec`／`minSpeed`、`METRICS` 可覆寫、`enableDiagnosis`／`enableCorrection` 為 false 時不跑問題卡與矯正版；不傳 `profile` 時輸出逐位元相同（網球回歸測試），並從 `js/sports/shared/` 匯出。
平台還沒提供，所以依規格第 0 節：**兩個運動的揮拍分析延後（只上線標記），不各自複製網球核心**。首頁寫明「單人揮拍分析還沒開放」。

## 3. 自動分析（docs/SPORTS_SCIENCE_SPEC.md D.4）的請求（可選，這一輪不需要）

1. **樣式**：`css/pickleball.css` 必須和軟式網球那一份只差前綴（`tests/unit/pickleball-kit.test.mjs`），所以自動分析的畫面這一輪全部用行內樣式（顏色用設計變數）。第 1 項搬到 shared 之後，或平台允許一個運動有第二個樣式檔（manifest `css` 收陣列）之後，再把行內樣式搬成 `.pickleball-auto-*` 規則。
2. **共用的回合切分的發球判斷**：`js/sports/shared/court-auto/rally.js` 的 `serveScore` 要求發球者是自己這一隊「最靠網」的人（羽球的發球站位）。匹克球雙打發球時搭檔常站在發球者旁邊，這一點約一半的時候不成立。請考慮一個參數（例如 `params.rally.serverFrontMost: false`）讓呼叫端關掉這個條件；預設值不變（羽球的等價測試不受影響）：
   ```diff
   -  if (frontMost(seg, me.side, t) !== slotKey) return null;
   +  if (R.serverFrontMost !== false && frontMost(seg, me.side, t) !== slotKey) return null;
   ```
   （`RALLY_DEFAULTS` 加 `serverFrontMost: true`。）匹克球目前用的參數見 `js/sports/pickleball/auto-analyze.js` 的 `PB_RALLY`。

   **第一輪審查的補充（2026-12-26）**：只改 `serveScore` 不夠。`segmentRallies` 只拿每一側「最靠網」的那個人去問 `serveScore`——
   一處是篩選「站位像發球的起動」（`serveOnsets`：`const k = frontMost(seg, sd, o + R.onsetLag); … serveScore(seg, k, …)`），
   另一處是每個起動補「推測的發球」候選（`for (const side of ['N', 'F']) { const k = frontMost(seg, side, t); … }`）。
   `serverFrontMost: false` 時這兩處都要改成「這一側的每一個人都試」（取分數高的那位），真正的發球者才會被試到。
   `receiverLunge`／`formationScore` 也假設羽球的站位（接發方的搭檔站在非截擊區線，會被當成「最靠網、而且不動」的人）。
   審查者確認：預設值不變時羽球完全不受影響（羽球用自己的 `badminton/auto/rally.js`）；要求共用版本的等價測試與羽球 e2e 照過。
   因為匹克球不用發球者是誰，這只影響回合的召回（相鄰兩分黏在一起，公開影片裡有一個 16 秒的回合），應該和 C.3 的實拍驗證一起做。
   合成資料上預設參數（`PB_PARAMS`）的結果：8 組 48 個回合找到 42 個、切出的 40 個裡 36 個對得上，但只有 2 個被認成「看到發球」
   （模擬的發球站位是羽球的，所以這不是匹克球的驗證）。
