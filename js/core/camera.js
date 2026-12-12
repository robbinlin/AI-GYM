// 鏡頭移動監測：手持或跟拍時，整個畫面在動，槓鈴的位移會混進鏡頭的位移。
// 做法：在第一格挑幾塊「不會動、紋理夠」的背景，之後每一格用樣板比對量它們位移了多少；
// 取各塊的中位數當作鏡頭造成的畫面位移。不依賴 DOM，Node 與瀏覽器共用。
import { makeTemplate, matchTemplate } from './ncc.js';

/** 一塊區域的紋理強度：結構張量較小的特徵值（兩個方向都有變化才高，單純一條邊不算）。 */
function cornerness(gray, w, h, cx, cy, r) {
  let sxx = 0, syy = 0, sxy = 0, n = 0;
  const step = Math.max(1, Math.round(r / 12));
  for (let y = Math.round(cy - r); y <= cy + r; y += step) {
    if (y < 1 || y >= h - 1) continue;
    for (let x = Math.round(cx - r); x <= cx + r; x += step) {
      if (x < 1 || x >= w - 1) continue;
      const i = y * w + x;
      const gx = (gray[i + 1] - gray[i - 1]) * 0.5, gy = (gray[i + w] - gray[i - w]) * 0.5;
      sxx += gx * gx; syy += gy * gy; sxy += gx * gy; n++;
    }
  }
  if (!n) return 0;
  sxx /= n; syy /= n; sxy /= n;
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  return tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det));
}

function median(a) { const s = Array.from(a).sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

/**
 * 建立監測器。
 * opts.exclude：[{x0,y0,x1,y1}]，人和槓鈴會經過的區域，這些地方不挑。
 * 回傳 { patches, update(gray,w,h) → { dx, dy, n, spread } | null }；null 表示這一格量不出來。
 */
export function createCameraMonitor(gray, w, h, opts = {}) {
  const r = Math.max(10, Math.round(Math.min(w, h) * (opts.patch ?? 0.055)));
  const exclude = opts.exclude ?? [];
  const cols = opts.cols ?? 8, rows = opts.rows ?? 5;
  const cands = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const cx = (i + 0.5) / cols * w, cy = (j + 0.5) / rows * h;
    if (cx - r < 4 || cy - r < 4 || cx + r > w - 5 || cy + r > h - 5) continue;
    if (exclude.some(b => cx + r > b.x0 && cx - r < b.x1 && cy + r > b.y0 && cy - r < b.y1)) continue;
    const c = cornerness(gray, w, h, cx, cy, r);
    if (c >= (opts.minCorner ?? 6)) cands.push({ cx, cy, c });
  }
  cands.sort((a, b) => b.c - a.c);
  const patches = cands.slice(0, opts.maxPatches ?? 8).map(p => ({ ...p, tpl: makeTemplate(gray, w, h, p.cx, p.cy, r, { extent: 1 }) }));
  const search = opts.search ?? r * 0.7;
  const minScore = opts.minScore ?? 0.72;
  let last = { dx: 0, dy: 0 };
  return {
    patches, r,
    update(g, gw, gh) {
      const dxs = [], dys = [];
      for (const p of patches) {
        const m = matchTemplate(g, gw, gh, p.tpl, p.cx + last.dx - p.tpl.ox, p.cy + last.dy - p.tpl.oy, search);
        if (m.score < minScore) continue;
        dxs.push(m.x + p.tpl.ox - p.cx); dys.push(m.y + p.tpl.oy - p.cy);
      }
      if (dxs.length < 2) return null;
      const dx = median(dxs), dy = median(dys);
      const spread = median(dxs.map((v, i) => Math.hypot(v - dx, dys[i] - dy)));
      last = { dx, dy };
      return { dx, dy, n: dxs.length, spread };
    },
  };
}

/**
 * 整理整段的鏡頭位移。cam：[{ t, dx, dy, n, spread } | { t, dx: NaN }]（與槓片取樣同一批時間點）。
 * 回傳 { known, coverage, maxPx, rangePx, moving, reliable, series:[{t,dx,dy}] }
 *  - moving：位移超過 opts.movePx（預設 3 px）
 *  - reliable：量得到的格數夠多、各塊背景彼此一致，可以拿來補償
 */
export function summarizeCamera(cam, opts = {}) {
  const out = { known: false, coverage: 0, maxPx: 0, rangePx: 0, moving: false, reliable: false, series: [] };
  if (!cam || !cam.length) return out;
  const ok = cam.filter(c => c && Number.isFinite(c.dx));
  out.coverage = ok.length / cam.length;
  if (ok.length < 3) return out;
  out.known = true;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxR = 0;
  for (const c of ok) { minX = Math.min(minX, c.dx); maxX = Math.max(maxX, c.dx); minY = Math.min(minY, c.dy); maxY = Math.max(maxY, c.dy); maxR = Math.max(maxR, Math.hypot(c.dx, c.dy)); }
  out.maxPx = maxR; out.rangePx = Math.hypot(maxX - minX, maxY - minY);
  out.moving = out.rangePx >= (opts.movePx ?? 3);
  const spread = median(ok.map(c => c.spread ?? 0));
  out.spreadPx = spread;
  out.reliable = out.coverage >= 0.85 && spread <= Math.max(1.5, out.rangePx * 0.15) && median(ok.map(c => c.n ?? 0)) >= 3;
  // 補洞：量不出來的格子用前後內插
  let prev = null;
  const series = cam.map(c => ({ t: c.t, dx: c && Number.isFinite(c.dx) ? c.dx : NaN, dy: c && Number.isFinite(c.dx) ? c.dy : NaN }));
  for (let i = 0; i < series.length; i++) {
    if (Number.isFinite(series[i].dx)) { prev = i; continue; }
    let next = -1;
    for (let j = i + 1; j < series.length; j++) if (Number.isFinite(series[j].dx)) { next = j; break; }
    if (prev === null && next < 0) { series[i].dx = 0; series[i].dy = 0; }
    else if (prev === null) { series[i].dx = series[next].dx; series[i].dy = series[next].dy; }
    else if (next < 0) { series[i].dx = series[prev].dx; series[i].dy = series[prev].dy; }
    else { const f = (series[i].t - series[prev].t) / Math.max(1e-6, series[next].t - series[prev].t); series[i].dx = series[prev].dx + f * (series[next].dx - series[prev].dx); series[i].dy = series[prev].dy + f * (series[next].dy - series[prev].dy); }
  }
  out.series = series;
  return out;
}
