// 量槓片橢圓的試驗：真實影片的一格，或合成影像（已知壓扁比例）。
// 用法：node tools/try_ellipse.mjs synth
//       node tools/try_ellipse.mjs <影片> <t> <cx,cy,r（長邊 1280 的座標）> [輸出圖]
import { grayFrames, saveDebug } from './frames.mjs';
import { measureEllipse, detectPlates } from '../js/core/plate.js';
import { synthFrames } from '../tests/synth.mjs';

/** 把影像沿水平（或垂直）方向以 (cx,cy) 為中心壓扁 q 倍（雙線性取樣）。 */
export function squeeze(gray, w, h, cx, cy, qx, qy = 1) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = cy + (y - cy) / qy; const y0 = Math.floor(sy), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = cx + (x - cx) / qx; const x0 = Math.floor(sx), fx = sx - x0;
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) { out[y * w + x] = 40; continue; }
      const i = y0 * w + x0;
      out[y * w + x] = (gray[i] * (1 - fx) + gray[i + 1] * fx) * (1 - fy) + (gray[i + w] * (1 - fx) + gray[i + w + 1] * fx) * fy;
    }
  }
  return out;
}

const [a0, a1, a2, a3] = process.argv.slice(2);
if (a0 === 'synth') {
  for (const style of ['dark', 'light']) for (const rPx of [45, 75, 100]) {
    const cfg = { w: 1280, h: 720, fps: 30, rPx, plateM: 0.45, style, noise: 3, shutter: 0, rotate: 0, seed: 7, reps: [{ depth: 0.5, down: 1, pause: 0.1, up: 1 }] };
    const fr = synthFrames(cfg).next().value;
    const rows = [];
    for (const [qx, qy] of [[1, 1], [0.95, 1], [0.9, 1], [0.85, 1], [0.8, 1], [0.75, 1], [1, 0.9], [1, 0.85]]) {
      const img = squeeze(fr.gray, fr.w, fr.h, fr.truth.cx, fr.truth.cy, qx, qy);
      const trueA = rPx * qx, trueB = rPx * qy;
      // 模擬使用者／圓形偵測給的圓：半徑介於兩軸之間、圓心偏 2 px
      const c = { cx: fr.truth.cx + 2, cy: fr.truth.cy - 1.5, r: (trueA + trueB) / 2 };
      const e = measureEllipse(img, fr.w, fr.h, c);
      rows.push(`q真值=${(qx / qy).toFixed(2)} → ` + (e ? `q=${e.q.toFixed(3)} b=${e.b.toFixed(1)}(真${trueB.toFixed(1)}，${((e.b - trueB) / trueB * 100).toFixed(1)}%) a=${e.a.toFixed(1)}(真${trueA.toFixed(1)}) cov=${e.coverage.toFixed(2)} 增益=${e.gain.toFixed(2)} qRaw=${e.qRaw.toFixed(3)} 橢圓=${e.isEllipse} 偏角=${e.yawDeg.toFixed(0)}°` : '量不到'));
    }
    console.log(`--- ${style} r=${rPx}`); rows.forEach(r => console.log('  ' + r));
  }
} else {
  const [cx, cy, r] = a2.split(',').map(Number);
  for await (const g of grayFrames(a0, { maxSide: 1280, start: Math.max(0, Number(a1) - 0.001), duration: 0.2 })) {
    const snap = detectPlates(g.gray, g.w, g.h, { hint: { x: cx, y: cy }, hintReach: r * 0.5, hintSigma: r * 0.3, rMin: r * 0.78, rMax: r * 1.28, minCover: 0.4, fill: 0.35 })[0];
    const c = snap ?? { cx, cy, r };
    const t0 = performance.now();
    const e = measureEllipse(g.gray, g.w, g.h, c);
    console.log('circle', snap ? `snap (${snap.cx.toFixed(1)},${snap.cy.toFixed(1)}) r=${snap.r.toFixed(1)} cov=${snap.coverage.toFixed(2)}` : 'no snap; using given', '|', e ? `ellipse q=${e.q.toFixed(3)} a=${e.a.toFixed(1)} b=${e.b.toFixed(1)} centre=(${e.cx.toFixed(1)},${e.cy.toFixed(1)}) cov=${e.coverage.toFixed(2)} gain=${e.gain.toFixed(2)} qRaw=${e.qRaw.toFixed(3)} isEllipse=${e.isEllipse} tilt=${e.tilt} ${e.yawDeg.toFixed(0)}°` : 'no ellipse', `${(performance.now() - t0).toFixed(0)}ms`);
    if (a3) {
      const marks = [{ type: 'circle', cx: c.cx, cy: c.cy, r: c.r, color: [255, 60, 60] }];
      if (e) for (let k = 0; k < 360; k += 1) { const th = k * Math.PI / 180; marks.push({ type: 'dot', x: e.cx + e.a * Math.cos(th), y: e.cy + e.b * Math.sin(th), color: [60, 255, 90] }); }
      saveDebug(a3, g.gray, g.w, g.h, marks);
    }
    break;
  }
}
