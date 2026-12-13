// 開啟示範模式並截圖：node tools/shot_demo.cjs <輸出前綴> [寬] [高]
const { chromium } = require('playwright');
(async () => {
  const [out, w = '400', hgt = '860'] = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: +w, height: +hgt }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await page.goto(process.env.URL || 'http://localhost:8765/index.html');
  await page.waitForTimeout(800);
  await page.screenshot({ path: out + '_home.png', fullPage: true });
  await page.click('#btn-demo');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: out + '_result.png', fullPage: true });
  const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  console.log('overflow', JSON.stringify(overflow), 'errors', errs.length ? errs : 'none');
  await browser.close();
})();
