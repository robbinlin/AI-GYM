# 划船機（與短跑起跑）：對平台的請求

目前沒有待處理的請求：划船機與短跑起跑照規格 9.3 維持 `planned`，平台測試照舊把它們當規劃中的運動。

上線時（manifest 改成 `beta`）要注意：`tests/unit/platform-registry.test.mjs` 的 `resolveSportId：別名、大小寫與空白、不認得的值` 第 61–62 行寫死用 `rowing` 當「planned 的 id」的例子，划船機一改成 `beta` 這一項就會失敗。請求的改法：

```diff
-  assert.equal(resolveSportId('rowing'), 'rowing');
-  assert.equal(isVisible(getSport(resolveSportId('rowing'))), false);
+  const plannedId = SPORTS.find(s => s.status === 'planned')?.id;
+  if (plannedId) { assert.equal(resolveSportId(plannedId), plannedId); assert.equal(isVisible(getSport(resolveSportId(plannedId))), false); }
```
