// 端對端測試：頁面沒有內建姿勢模型時的流程。
// 用法：node tools/e2e_nomodel.cjs <網址> <只有槓片的影片> "cx,cy,r,sample" <有人的影片> <模型檔> <輸出前綴>
// 檢查：首頁出現模型說明 → 沒模型也能分析槓鈴 → 選錯檔案有說明 → 載入模型後有姿勢 → 重新整理後還記得 → 移除後回到沒有模型。
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
(async () => {
  const [base, barVideo, circle, poseVideo, modelFile, out] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 400, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [], checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); console.log(ok ? 'ok  ' : 'FAIL', name, detail); };
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/XNNPACK|GL version|gl_context|OpenGL error checking|404/.test(m.text())) errs.push('console: ' + m.text()); });
  await page.goto(base);
  await page.waitForFunction(() => window.__motionlab && window.__motionlab.state.poseReady !== undefined);
  check('首頁顯示模型說明', await page.isVisible('#model-box'), (await page.textContent('#model-state')).slice(0, 40));
  check('下載連結指向官方模型', /storage\.googleapis\.com\/mediapipe-models\/.*\.task$/.test(await page.getAttribute('#model-link', 'href')));
  check('狀態：沒有姿勢模型', await page.evaluate(() => window.__motionlab.state.poseReady === false));
  await page.screenshot({ path: out + '_home.png', fullPage: true });
  const overflowHome = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('首頁沒有橫向溢出', overflowHome <= 0, String(overflowHome));

  // 1. 沒模型：只分析槓鈴
  const [cx, cy, r, si] = circle.split(',').map(Number);
  await page.setInputFiles('#file-input', barVideo);
  await page.waitForSelector('#align-panel:not([hidden])', { timeout: 120000 });
  const prep1 = await page.evaluate(() => { const s = window.__motionlab.state; return { un: s.prep.poseUnavailable, pose: s.prep.poseSamples, help: document.querySelector('#align-help').textContent, poseBtn: document.querySelector('#btn-poseonly').hidden }; });
  check('對位：標示沒有姿勢模型', prep1.un === 'missing' && prep1.pose === 0 && /沒有姿勢模型/.test(prep1.help), JSON.stringify(prep1).slice(0, 120));
  check('對位：隱藏「只分析姿勢」', prep1.poseBtn === true);
  // 用真的滑鼠在槓片中心附近點一下（偏離中心 0.2r），讓程式自己找圓
  await page.evaluate((si) => { const el = document.querySelector('#align-sample'); el.value = si; el.dispatchEvent(new Event('input')); }, si);
  const box = await page.locator('#work-canvas').boundingBox();
  const kk = box.width / await page.evaluate(() => window.__motionlab.state.prep.W);
  await page.mouse.click(box.x + (cx + 0.2 * r) * kk, box.y + (cy - 0.1 * r) * kk);
  await page.waitForTimeout(600);
  const tap = await page.evaluate(() => { const c = window.__motionlab.state.circle; return { cx: c.cx, cy: c.cy, r: c.r, tapped: !!c.tapped, state: document.querySelector('#align-state').textContent }; });
  check('點一下槓片就找到外緣', tap.tapped && Math.hypot(tap.cx - cx, tap.cy - cy) < 0.1 * r && Math.abs(tap.r / r - 1) < 0.06, `(${tap.cx.toFixed(1)},${tap.cy.toFixed(1)}) r=${tap.r.toFixed(1)}`);
  check('找到後請使用者確認', /請確認/.test(tap.state), tap.state.slice(0, 24));
  await page.screenshot({ path: out + '_tap.png', fullPage: true });
  await page.click('#btn-start');
  const done = await Promise.race([
    page.waitForSelector('#view-result:not([hidden])', { timeout: 600000 }).then(() => 'ok'),
    page.waitForFunction(() => document.querySelector('#work-title').textContent.includes('沒有完成'), null, { timeout: 600000 }).then(() => 'failed'),
  ]);
  check('沒模型也完成分析', done === 'ok', done === 'ok' ? '' : await page.textContent('#work-status'));
  if (done === 'ok') {
    await page.waitForTimeout(1500);
    const res = await page.evaluate(() => { const { res, raw } = window.__motionlab.state; return { hasBar: res.hasBar, hasPose: res.hasPose, reps: res.reps.map(r => +r.mv.toFixed(3)), problems: res.problems.map(p => p.id), model: raw.timing.model, track: res.quality.track?.trackedPct }; });
    console.log('    ', JSON.stringify(res));
    check('結果：有槓鈴、沒有姿勢', res.hasBar && !res.hasPose);
    check('結果：算出每一下速度', res.reps.length >= 1 && res.reps.every(v => v > 0.05), res.reps.join('/'));
    check('結果：提示沒有姿勢模型', res.problems.includes('pose_unavailable'));
    await page.screenshot({ path: out + '_baronly.png', fullPage: true });
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('結果頁沒有橫向溢出', ov <= 0, String(ov));
  }

  // 2. 選錯檔案
  await page.click('#btn-home');
  const bad = path.join(os.tmpdir(), 'not_a_model.task');
  fs.writeFileSync(bad, Buffer.alloc(2 * 1024 * 1024, 7));
  await page.setInputFiles('#model-input', bad);
  await page.waitForSelector('#model-msg:not([hidden])', { timeout: 10000 });
  check('選錯檔案有說明', /不是姿勢模型檔/.test(await page.textContent('#model-msg')), await page.textContent('#model-msg'));
  check('選錯檔案後仍是沒有模型', await page.evaluate(() => window.__motionlab.state.poseReady === false));

  // 3. 載入正確模型
  await page.setInputFiles('#model-input', modelFile);
  await page.waitForFunction(() => window.__motionlab.state.poseReady === true, null, { timeout: 30000 });
  const st = await page.textContent('#model-state');
  check('載入模型後顯示已載入', /已載入姿勢模型/.test(st), st);
  check('已記在這台裝置', /已記在這台裝置/.test(st));
  check('步驟說明收起、出現移除按鈕', await page.isHidden('#model-steps') && await page.isVisible('#btn-model-clear'));
  await page.screenshot({ path: out + '_loaded.png', fullPage: true });
  await page.setInputFiles('#file-input', poseVideo);
  await page.waitForSelector('#align-panel:not([hidden])', { timeout: 180000 });
  const prep2 = await page.evaluate(() => { const s = window.__motionlab.state; return { un: s.prep.poseUnavailable, pose: s.prep.poseSamples, model: s.prep.engineInfo.model, delegate: s.prep.engineInfo.delegate, auto: !!s.prep.auto }; });
  check('自行載入的模型偵測到人體', prep2.un == null && prep2.pose >= 3 && prep2.model === 'custom', JSON.stringify(prep2));

  // 4. 重新整理後還在
  await page.goto(base);
  await page.waitForFunction(() => window.__motionlab && window.__motionlab.state.poseReady !== undefined);
  check('重新整理後還記得模型', await page.evaluate(() => window.__motionlab.state.poseReady === true), (await page.textContent('#model-state')).slice(0, 30));

  // 5. 移除
  await page.click('#btn-model-clear');
  await page.waitForFunction(() => window.__motionlab.state.poseReady === false, null, { timeout: 10000 });
  check('移除後回到沒有模型', await page.isVisible('#model-steps'));
  await page.goto(base);
  await page.waitForFunction(() => window.__motionlab && window.__motionlab.state.poseReady !== undefined);
  check('移除後重新整理仍是沒有模型', await page.evaluate(() => window.__motionlab.state.poseReady === false));

  const failed = checks.filter(c => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} 通過`, 'errors', errs.length ? errs : 'none');
  await browser.close();
  process.exit(failed || errs.length ? 1 : 0);
})();
