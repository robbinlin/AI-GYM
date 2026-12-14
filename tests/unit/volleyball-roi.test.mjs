// roi.js 的單元測試：由校正相機算球員偵測範圍與球的半徑範圍。用合成相機（cameraFromPose），不用實拍影片。
// roi.js 依賴核心的 calib.js／court.js；這兩個檔案在另一條分支，合併之前這裡的測試會標成略過（skip），不會假裝通過。
import test from 'node:test';
import assert from 'node:assert/strict';

let C = null, R = null, why = '';
try {
  C = await import('../../js/sports/volleyball/calib.js');
  R = await import('../../js/sports/volleyball/roi.js');
} catch (e) { why = `需要核心的 calib.js／court.js（尚未合併）：${e.message}`; }
const opt = why ? { skip: why } : {};

const W = 1280, H = 720;
const inside = (roi, [u, v]) => u >= roi[0] - 1e-6 && u <= roi[0] + roi[2] + 1e-6 && v >= roi[1] - 1e-6 && v <= roi[1] + roi[3] + 1e-6;

test('ROI：端線後方高處的相機，涵蓋整個場地、自由區、遠端球員的頭頂與標誌桿，夾在畫面內', opt, () => {
  const cam = C.cameraFromPose({ position: [-24, 0, 6], lookAt: [0, 0, 0], hfovDeg: 60 });
  const roi = R.roiFromCalibration(cam, { width: W, height: H, margin: 0 });
  assert.ok(roi[0] >= 0 && roi[1] >= 0 && roi[0] + roi[2] <= W && roi[1] + roi[3] <= H, JSON.stringify(roi));
  for (const X of [[-9, -4.5, 0], [-9, 4.5, 0], [9, -4.5, 0], [9, 4.5, 0], [12, 0, 2.2], [12, 7.5, 2.2], [0, 4.5, 3.23], [0, -4.5, 3.23]]) {
    const uv = C.project(cam, X);
    if (uv[0] >= 0 && uv[0] <= W && uv[1] >= 0 && uv[1] <= H) assert.ok(inside(roi, uv), `${X} → ${uv} 不在 ROI ${roi}`);
  }
  // 遠端自由區的人頭頂是 ROI 的上緣（誤差 1 px）
  const topHead = Math.min(...[-7.5, 0, 7.5].map(y => C.project(cam, [12, y, 2.2])[1]));
  assert.ok(Math.abs(roi[1] - Math.floor(topHead)) <= 1, `上緣 ${roi[1]}，頭頂 ${topHead}`);
  assert.ok(roi[2] < W || roi[1] > 0, 'ROI 應該比整個畫面小');
});

test('ROI：場地在畫面中間只占一小塊時，ROI 也小（不是整個畫面），外擴 margin', opt, () => {
  const cam = C.cameraFromPose({ position: [0, -60, 12], lookAt: [0, 0, 1], hfovDeg: 40 });
  const r0 = R.roiFromCalibration(cam, { width: W, height: H, margin: 0 });
  const r1 = R.roiFromCalibration(cam, { width: W, height: H, margin: 0.02 });
  assert.ok(r0[2] < 0.9 * W && r0[3] < 0.9 * H && r0[0] > 0 && r0[1] > 0, JSON.stringify(r0));
  assert.ok(Math.abs((r0[0] - r1[0]) - 14.4) <= 1.5 && Math.abs((r1[2] - r0[2]) - 28.8) <= 3, `${r0} / ${r1}`);
  // 網柱與標誌桿頂端在 ROI 內
  for (const X of [[0, -5.5, 2.43], [0, 5.5, 0], [0, 4.5, 3.23]]) assert.ok(inside(r0, C.project(cam, X)), String(X));
});

test('ROI：相機架在自由區裡（近端地面在相機後方）時，ROI 延伸到畫面下緣', opt, () => {
  const cam = C.cameraFromPose({ position: [-10.5, 0, 2.5], lookAt: [0, 0, 1], hfovDeg: 70 });
  const roi = R.roiFromCalibration(cam, { width: W, height: H });
  assert.equal(roi[1] + roi[3], H);
});

test('球半徑範圍：等於場內最遠、最近可見點的 f·R／距離；相機離遠一倍半徑約減半', opt, () => {
  const near = C.cameraFromPose({ position: [-22, 0, 3], lookAt: [0, 0, 1], hfovDeg: 60 });
  const [lo, hi] = R.ballRadiusRangeFromCalibration(near, { width: W, height: H });
  assert.ok(lo > 0 && lo < hi, `${lo} ${hi}`);
  // 遠端角落地面（看得到）的半徑一定在範圍內；遠端角落 8 m 高的點更遠，範圍下限不會比它大
  const rOf = (X) => near.f * 0.105 / Math.hypot(X[0] - near.C[0], X[1] - near.C[1], X[2] - near.C[2]);
  const far = rOf([9, 4.5, 0.105]), nearPt = rOf([-9, 0, 0.105]);
  assert.ok(lo <= far + 1e-6 && hi >= nearPt - 1e-6, `${lo}–${hi} vs ${far}, ${nearPt}`);
  assert.ok(hi <= rOf([-9, 0, 1]) * 1.6, `上限 ${hi} 太大`);
  const away = C.cameraFromPose({ position: [-44, 0, 6], lookAt: [0, 0, 1], hfovDeg: 60 });
  const [lo2] = R.ballRadiusRangeFromCalibration(away, { width: W, height: H });
  assert.ok(lo2 < lo * 0.8, `${lo2} vs ${lo}`);
});
