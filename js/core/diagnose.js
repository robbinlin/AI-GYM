// 深蹲的診斷規則：把每一下的數據轉成「主要問題、次要觀察、做得好的地方」。純函式。
// 門檻是暫定值（依一般教學經驗設定，尚未以實驗資料校正），集中放在 THRESHOLDS，之後好調整。
import { mean } from './signal.js';

export const THRESHOLDS = {
  depthHighDeg: 12,        // 大腿角高於水平這麼多，算「沒蹲到平行」
  depthNearDeg: 4,         // 介於這個值與上面之間：接近平行
  hipLead: 0.16,           // 起身前段，髖上升比例領先肩膀這麼多
  trunkRiseDeg: 7,         // 起身前段軀幹多傾的角度
  barRangeCm: 9,           // 槓鈴路徑前後總擺幅
  barFwdCm: 7,             // 槓鈴超出足中往前的距離
  lossWarnPct: 20,         // 速度流失
  lossHighPct: 35,
  romCvPct: 8,             // 每一下行程的變異係數
  thighSdDeg: 6,
  stickDropPct: 0.25,
  eccFastSec: 0.9,
  minRepsForMain: 2,       // 同一個問題至少出現幾下才列為主要問題
};

const fmt = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '–');
const sd = a => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); };

/**
 * reps：槓鈴（或替代點）的每一下指標；pose：repPoseMetrics 的結果（可為 null）；
 * ctx：{ hasBar, view, summary, scaleSource: 'plate'|'height' }
 * 回傳 { main: [...], notes: [...], good: [...], warnings: [...] }
 * 每個項目：{ id, title, severity: 'high'|'mid'|'info', reps: [index…], data, why, fix, drills: [..] }
 */
export function diagnoseSquat(reps, pose, ctx = {}) {
  const T = { ...THRESHOLDS, ...(ctx.thresholds || {}) };
  const issues = [], good = [], warnings = [];
  const n = reps.length;
  const P = (pose || []).filter(Boolean);
  const viewOK = !ctx.view || ctx.view.level !== 'poor';

  if (ctx.view && ctx.view.level === 'poor') {
    warnings.push({ id: 'view', title: '拍攝角度偏離側面太多', text: `估計偏離正側面約 ${fmt(ctx.view.yawDeg)}°。關節角度與深度判定的誤差會明顯變大，下列姿勢相關的結論僅供參考。建議把手機放在正側面、約髖部高度重拍。` });
  } else if (ctx.view && ctx.view.level === 'ok') {
    warnings.push({ id: 'view', title: '拍攝角度略偏', text: `估計偏離正側面約 ${fmt(ctx.view.yawDeg)}°，角度數值可能有幾度的偏差。` });
  }
  if (ctx.scaleSource === 'height') {
    warnings.push({ id: 'scale', title: '速度為估計值', text: '這次沒有追蹤槓片，位移與速度是用肩膀位置和你輸入的身高換算的，誤差比追蹤槓片大，適合看趨勢，不適合當精確數字。' });
  }

  // 1. 深度
  if (P.length && viewOK) {
    const high = P.filter(p => p.thighAtBottom > T.depthHighDeg);
    const near = P.filter(p => p.thighAtBottom > T.depthNearDeg && p.thighAtBottom <= T.depthHighDeg);
    const avg = mean(P.map(p => p.thighAtBottom));
    if (high.length) {
      issues.push({
        id: 'depth_high', title: '蹲得不夠深', severity: high.length >= Math.max(T.minRepsForMain, n * 0.5) ? 'high' : 'mid', reps: high.map(p => p.index),
        data: `${high.length}/${P.length} 下在最低點時，大腿仍高於水平 ${fmt(Math.min(...high.map(p => p.thighAtBottom)))}–${fmt(Math.max(...high.map(p => p.thighAtBottom)))}°（0° 表示髖與膝同高）。`,
        why: '行程變短，臀腿的訓練刺激減少；每一下深度不同也會讓速度數據無法互相比較。',
        fix: '先減輕重量，把每一下都蹲到髖與膝同高或更低，再逐步加重。',
        drills: ['箱上深蹲：用箱子或板凳設定固定深度，臀部輕碰就起身。', '底部暫停深蹲：在最低點停 2 秒，熟悉最低點的位置。', '高腳杯深蹲：手持啞鈴或壺鈴在胸前，較容易蹲深並保持軀幹直立。'],
      });
    } else if (!near.length) {
      good.push({ id: 'depth_ok', title: '深度足夠', text: `每一下都蹲到平行或更低（最低點大腿角平均 ${fmt(avg)}°）。` });
    } else {
      issues.push({ id: 'depth_near', title: '深度接近平行', severity: 'info', reps: near.map(p => p.index), data: `${near.length}/${P.length} 下在最低點時，大腿高於水平 ${fmt(T.depthNearDeg)}–${fmt(T.depthHighDeg)}°。`, why: '以單一鏡頭估計，這個範圍在誤差之內，無法確定有沒有到平行。', fix: '如果目標是蹲到平行以下，可以再蹲低一點點，留出餘裕。', drills: [] });
    }
    const s = sd(P.map(p => p.thighAtBottom));
    if (P.length >= 3 && s > T.thighSdDeg) {
      issues.push({ id: 'depth_var', title: '每一下的深度不一致', severity: 'mid', reps: [], data: `最低點大腿角的標準差 ${fmt(s, 1)}°（最深 ${fmt(Math.min(...P.map(p => p.thighAtBottom)))}°，最淺 ${fmt(Math.max(...P.map(p => p.thighAtBottom)))}°）。`, why: '深度不一致會讓速度與次數失去可比性，疲勞時越蹲越淺也很常見。', fix: '用固定的深度參考（箱子、彈力繩）練習，並在疲勞時注意維持深度。', drills: ['箱上深蹲', '節奏深蹲（下 3 秒、停 1 秒、起）'] });
    }
  }

  // 2. 髖先起（起身時臀部先抬、軀幹前傾增加）
  if (P.length && viewOK) {
    const hit = P.filter(p => p.hipLead > T.hipLead && p.trunkRiseEarly > T.trunkRiseDeg);
    if (hit.length) {
      issues.push({
        id: 'hips_first', title: '起身時臀部先抬起', severity: hit.length >= T.minRepsForMain ? 'high' : 'mid', reps: hit.map(p => p.index),
        data: `${hit.length}/${P.length} 下在起身前段，髖部已完成 ${fmt(mean(hit.map(p => p.hipFracEarly)) * 100)}% 的上升，肩膀只完成 ${fmt(mean(hit.map(p => p.shFracEarly)) * 100)}%；軀幹同時多前傾 ${fmt(mean(hit.map(p => p.trunkRiseEarly)))}°。`,
        why: '臀部先起會把動作變成「早安式」起身，負擔從腿轉到下背與髖伸肌，通常代表股四頭肌相對不足，或重量已超過能維持姿勢的範圍。',
        fix: '起身時想著「胸口和臀部一起上來」，用上背把槓往上頂。重量先降到能維持軀幹角度的範圍。',
        drills: ['底部暫停深蹲：停 2 秒後起身，練習胸與髖同步。', '節奏深蹲（下 3 秒）：放慢離心，建立最低點的張力。', '前蹲或高腳杯深蹲：加強股四頭肌與軀幹直立能力。'],
      });
    } else if (P.length >= 2) {
      good.push({ id: 'sync_ok', title: '起身時胸與髖同步', text: `起身前段軀幹角度穩定（平均只多傾 ${fmt(mean(P.map(p => Math.max(0, p.trunkRiseEarly))))}°）。` });
    }
  }

  // 3. 槓鈴路徑
  if (ctx.hasBar && n) {
    const wide = reps.filter(r => r.xRange * 100 > T.barRangeCm);
    const fwd = P.filter(p => Number.isFinite(p.barVsFootMaxFwd) && p.barVsFootMaxFwd * 100 > T.barFwdCm);
    const avgRange = mean(reps.map(r => r.xRange * 100));
    if (wide.length || fwd.length) {
      const idx = [...new Set([...wide.map(r => r.index), ...fwd.map(p => p.index)])].sort((a, b) => a - b);
      const parts = [];
      if (wide.length) parts.push(`${wide.length}/${n} 下的槓鈴前後擺幅超過 ${T.barRangeCm} cm（平均 ${fmt(avgRange, 1)} cm）`);
      if (fwd.length && viewOK) parts.push(`${fwd.length}/${P.length} 下槓鈴跑到足中前方 ${fmt(Math.max(...fwd.map(p => p.barVsFootMaxFwd * 100)), 1)} cm`);
      issues.push({
        id: 'bar_path', title: '槓鈴路徑前後飄移', severity: idx.length >= T.minRepsForMain ? 'high' : 'mid', reps: idx,
        data: parts.join('；') + '。',
        why: '槓鈴偏離足中上方時，力臂變長，同樣的重量會更費力，也增加下背負擔。',
        fix: '全程讓槓鈴維持在足中正上方：下蹲時膝與髖同時彎，起身時不要讓重心跑到腳尖。',
        drills: ['靠牆面對深蹲：腳尖離牆約一個腳掌，蹲下時不能碰牆。', '節奏深蹲：放慢速度，感覺全腳掌均勻受力。', '用空槓對著側面鏡頭練習，逐下檢查軌跡。'],
      });
    } else {
      good.push({ id: 'path_ok', title: '槓鈴路徑接近垂直', text: `前後擺幅平均 ${fmt(avgRange, 1)} cm。` });
    }
  }

  // 4. 速度流失（疲勞）
  if (ctx.summary && n >= 3) {
    const loss = ctx.summary.lossFromBestPct;
    if (loss >= T.lossWarnPct) {
      issues.push({
        id: 'vel_loss', title: loss >= T.lossHighPct ? '速度流失很大，已接近力竭' : '速度流失超過 20%', severity: loss >= T.lossHighPct ? 'high' : 'mid', reps: [n],
        data: `最快的一下（第 ${ctx.summary.bestRep} 下）${fmt(ctx.summary.best, 2)} m/s，最後一下 ${fmt(ctx.summary.last, 2)} m/s，流失 ${fmt(loss)}%。`,
        why: '同一組內速度下降越多，代表累積的疲勞越大。以發展力量與爆發力為目標時，一般會在流失 10–20% 時停組；以肌肥大為目標可以接受較大的流失。',
        fix: '依訓練目標決定停組點。若目標是力量或速度，這一組可以少做 1–2 下，或增加組間休息。',
        drills: [],
      });
    } else {
      good.push({ id: 'loss_ok', title: '速度維持得不錯', text: `整組速度流失 ${fmt(Math.max(0, loss))}%。` });
    }
  }

  // 5. 行程不一致（用槓鈴位移看，有沒有姿勢都能算）
  if (n >= 3 && ctx.summary && ctx.summary.romCv > T.romCvPct && !issues.some(i => i.id === 'depth_var')) {
    issues.push({ id: 'rom_var', title: '每一下的行程不一致', severity: 'mid', reps: [], data: `行程平均 ${fmt(ctx.summary.meanRom * 100)} cm，變異係數 ${fmt(ctx.summary.romCv, 1)}%。`, why: '行程不同，速度就不能直接比較。', fix: '固定站距與深度參考點。', drills: ['箱上深蹲'] });
  }

  // 6. 卡點
  {
    const st = reps.filter(r => r.sticking && r.sticking.dropPct >= T.stickDropPct);
    if (st.length >= T.minRepsForMain) {
      const at = mean(st.map(r => r.sticking.atRomPct)) * 100;
      issues.push({ id: 'sticking', title: '起身途中有明顯卡點', severity: 'info', reps: st.map(r => r.index), data: `${st.length}/${n} 下在上升到約 ${fmt(at)}% 行程時，速度掉了 ${fmt(mean(st.map(r => r.sticking.dropPct)) * 100)}%。`, why: '卡點是力量曲線最弱的位置，重量接近極限時最明顯。', fix: '針對卡點位置做輔助訓練。', drills: ['暫停深蹲：停在卡點高度 2 秒。', '針式深蹲：把保護槓設在卡點高度，從靜止起身。'] });
    }
  }

  // 7. 下降太快
  {
    const fast = reps.filter(r => r.ecc && r.ecc.duration < T.eccFastSec);
    if (fast.length >= Math.max(T.minRepsForMain, Math.ceil(n * 0.6))) {
      issues.push({ id: 'ecc_fast', title: '下降速度偏快', severity: 'info', reps: fast.map(r => r.index), data: `${fast.length}/${n} 下的下降時間少於 ${T.eccFastSec} 秒（平均 ${fmt(mean(fast.map(r => r.ecc.duration)), 2)} 秒）。`, why: '快速下降可以利用反彈，但也比較難控制最低點的位置與軀幹角度。這不一定是錯誤，取決於訓練目的。', fix: '如果最低點的姿勢不穩，試著把下降放慢到 2 秒左右。', drills: ['節奏深蹲（下 3 秒）'] });
    }
  }

  const rank = { high: 0, mid: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity] || b.reps.length - a.reps.length);
  // 主要問題：嚴重度不是 info，且至少出現在 minRepsForMain 下（整組型的問題如速度流失不受此限）
  const setLevel = new Set(['vel_loss', 'rom_var', 'depth_var']);
  const main = issues.filter(i => i.severity !== 'info' && (setLevel.has(i.id) || i.reps.length >= T.minRepsForMain));
  const notes = issues.filter(i => !main.includes(i));
  return { main, notes, good, warnings };
}
