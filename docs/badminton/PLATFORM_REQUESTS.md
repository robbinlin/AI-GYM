# 羽球：對平台的請求（運科規格 D.3）

和排球共用一份：`docs/volleyball/PLATFORM_REQUESTS.md`（外部負荷的誤差模型搬到 shared、取樣太稀時的雜訊估計、面板欄名、`drawNotice` 的負半徑）。

羽球自己另外一項：

## `match.track` 的取樣率

`auto/shots.js` 的 `buildTrack` 每秒最多 5 筆；觀測每 0.08 秒一格，所以實際約每 0.24 秒一筆。外部負荷的 0.4 秒低通在這種取樣下沒有作用（規格 B.5 的 σ = 0.15／0.30 m 門檻做不到，見 `docs/badminton/TEST_REPORT.md`）。
這一輪 `auto/` 只能加檔、不能改既有檔，所以沒有動。之後若要加高（例如每 0.08 秒一筆），要重跑 `tools/e2e_badminton_auto.cjs` 與模擬評估，並確認存檔大小。
