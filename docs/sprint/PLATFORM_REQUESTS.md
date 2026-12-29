# 短跑起跑：對平台的請求

平台測試與 `e2e_platform` 都從登記表讀，沒有擋住短跑起跑的請求。

另外一個可有可無的請求（不擋上線）：`js/core/jump.js` 的 `edgeFit`（格與格之間的離地／落地時刻）沒有匯出，短跑照規格 7 自己寫了一份直線外推的簡化版（`js/sports/sprint/contacts.js`）。若平台把它搬到 `js/sports/shared/`，兩邊可以共用。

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
