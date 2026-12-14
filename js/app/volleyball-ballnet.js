// 學習式的球偵測（可選）：VballNetFastV1（MIT，約 50 KB 的 ONNX），輸入連續 9 格灰階 512×288，輸出 9 張熱度圖。
// 用 onnxruntime-web 的 wasm、單執行緒：網站放在 GitHub Pages，不能送 COOP/COEP 標頭，沒有跨來源隔離就不能開多執行緒。
// 載不到（檔案不在、瀏覽器不支援 wasm）時 createBallNet 回傳 null，不丟錯：整個流程改用三格差分的候選點。
const BASE = new URL('../../vendor/', import.meta.url).href;
export const BALLNET_MODEL = 'models/vballnet/VballNetFastV1_seq9_grayscale_233_h288_w512.onnx';
export const NET_W = 512, NET_H = 288, NET_SEQ = 9;
export const NET_THR = 0.5; // 原作者的推論程式用的熱度門檻

/** onStatus：狀態文字。modelUrl 可以換（測試「模型載不到」用）。 */
export async function createBallNet({ onStatus, modelUrl = BASE + BALLNET_MODEL } = {}) {
  try {
    onStatus?.('載入球偵測模型…');
    const t0 = performance.now();
    let ort = await import('../../vendor/ort/ort.wasm.min.mjs');
    ort = ort.default?.InferenceSession ? ort.default : ort;
    ort.env.wasm.wasmPaths = BASE + 'ort/';
    ort.env.wasm.numThreads = 1;   // 沒有跨來源隔離只能單執行緒；設成 1 也避免它去試 SharedArrayBuffer
    ort.env.wasm.proxy = false;
    const sess = await ort.InferenceSession.create(modelUrl, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    const input = sess.inputNames[0], output = sess.outputNames[0];
    const buf = new Float32Array(NET_SEQ * NET_W * NET_H);
    const info = { loadMs: Math.round(performance.now() - t0), runs: 0, backend: 'wasm-1thread' };
    return {
      info,
      /**
       * frames：9 張 Float32Array（NET_W×NET_H，值 0–1）。回傳 9 格的候選點陣列，
       * 每格 [{ u, v, r, score }]（網路輸入影像的像素，依熱度區塊面積排序，最多 10 個）。
       */
      async run(frames) {
        for (let k = 0; k < NET_SEQ; k++) buf.set(frames[k], k * NET_W * NET_H);
        const res = await sess.run({ [input]: new ort.Tensor('float32', buf, [1, NET_SEQ, NET_H, NET_W]) });
        const hm = res[output].data;
        info.runs++;
        const out = [];
        for (let k = 0; k < NET_SEQ; k++) out.push(heatComponents(hm.subarray(k * NET_W * NET_H, (k + 1) * NET_W * NET_H), NET_W, NET_H, NET_THR));
        res[output].dispose?.();
        return out;
      },
      close() { try { sess.release?.(); } catch { /* 已釋放 */ } },
    };
  } catch (e) {
    onStatus?.('球偵測模型載入失敗，改用傳統方法找球');
    console.warn('ball net unavailable:', e?.message || e);
    return null;
  }
}

/**
 * 熱度圖 → 候選點：門檻以上的 8 連通區塊，依面積排序（第 1 名＝原作者程式取的那個），最多 10 個。
 * 半徑取等效圓半徑（熱度區塊的大小，不一定等於球的大小）。
 */
export function heatComponents(hm, W, H, thr = NET_THR, K = 10) {
  const lab = new Uint8Array(W * H), st = [], comps = [];
  for (let p = 0; p < W * H; p++) {
    if (hm[p] < thr || lab[p]) continue;
    let area = 0, sx = 0, sy = 0, mx = 0; lab[p] = 1; st.push(p);
    while (st.length) {
      const q = st.pop(), x = q % W, y = (q / W) | 0;
      area++; sx += x; sy += y; if (hm[q] > mx) mx = hm[q];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const r = yy * W + xx; if (!lab[r] && hm[r] >= thr) { lab[r] = 1; st.push(r); }
      }
    }
    comps.push({ u: sx / area, v: sy / area, r: Math.sqrt(area / Math.PI), score: mx, area });
  }
  comps.sort((a, b) => b.area - a.area);
  return comps.slice(0, K);
}
