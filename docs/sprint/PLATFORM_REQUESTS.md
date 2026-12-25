# 短跑起跑：對平台的請求

合併 `feature/sports-platform`（6ed394f）之後，平台測試與 `e2e_platform` 都從登記表讀，短跑起跑改成 `beta` 不再造成失敗。短跑起跑目前維持 `planned`。

另外一個可有可無的請求（不擋上線）：`js/core/jump.js` 的 `edgeFit`（格與格之間的離地／落地時刻）沒有匯出，短跑照規格 7 自己寫了一份直線外推的簡化版（`js/sports/sprint/contacts.js`）。若平台把它搬到 `js/sports/shared/`，兩邊可以共用。
