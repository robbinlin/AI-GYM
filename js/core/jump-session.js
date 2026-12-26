// 垂直跳：把原始影格整理成結果頁要的東西（數據、提醒、CSV、文字摘要）。純函式。
import { analyzeJumps, footLowY, heightErrorPerFrame } from './jump.js';
import { summarizeCamera } from './camera.js';
import { analyzeView, LM } from './pose-metrics.js';

const cm = (m, d = 1) => (Number.isFinite(m) ? (m * 100).toFixed(d) : '');
const num = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '');

export const CONF_WORD = { high: '高', medium: '中', low: '低' };
export const NOTE_TEXT = {
  bent_landing: '落地屈膝',
  edge_fallback: '邊緣取中間值',
  edge_gap: '起跳或落地附近有幾格沒抓到人',
  pose_gaps: '滯空中多格沒抓到人',
  camera_moving: '鏡頭在動',
};

/**
 * raw：和其他動作相同的原始資料（frames 的 t 是真實秒數）。
 * opts.timeFactor：把時間再除以這個倍率（影片其實是慢動作、但設定沒選時，用來重算）。
 * opts.overrides：手動指定的起跳格／落地格（見 analyzeJumps）。
 */
export function computeJumpResults(raw, opts = {}) {
  const s = raw.settings || {};
  const tf = opts.timeFactor > 0 ? opts.timeFactor : 1;
  const src = raw.frames || [];
  if (raw.poseUnavailable) return { ok: false, error: '垂直跳需要姿勢模型才能分析（要看腳什麼時候離地）。請先載入姿勢模型，或換一個支援的瀏覽器。' };
  const frames = tf === 1 ? src : src.map(f => ({ ...f, t: f.t / tf }));
  // 鏡頭在動（手持）：整個畫面往上飄 1 公分，量到的腳就離地 1 公分。背景各處的位移一致時，從關節點扣掉再分析；
  // 回放用的 frames 不動（要疊在原影片上）。
  const camera = summarizeCamera(raw.cam);
  camera.compensated = camera.known && camera.moving && camera.reliable && camera.series.length === src.length;
  const steady = !camera.compensated ? frames : frames.map((f, i) => {
    const c = camera.series[i];
    return f.lm ? { ...f, lm: f.lm.map(q => [q[0] - c.dx, q[1] - c.dy, q[2], q[3]]) } : f;
  });
  const J = analyzeJumps(steady, { heightM: s.heightM || 1.7, overrides: opts.overrides });
  if (!J.ok) return { ok: false, error: J.error };
  const view = analyzeView(frames);
  const problems = [];
  const fps = J.quality.fps, declared = (raw.slow || 1) * tf;

  // 影片速度設錯
  let suggestFactor = null;
  if (J.gravity.known && J.gravity.status !== 'ok' && J.gravity.suggest !== 1) {
    suggestFactor = tf * J.gravity.suggest;
    // 第一次的估計常常不夠（滯空被當成「太久」時，下墜加速度在實拍上會量得偏大，8 倍的慢動作容易只估到 4 倍）。
    // 照建議的倍率試算一次，看換算後還差不差，還差就再修正；最多三輪，最後給使用者一個總倍率。
    if (!raw.recording) for (let i = 0; i < 3; i++) {
      const Jt = analyzeJumps(steady.map((f, i) => ({ ...f, t: src[i].t / suggestFactor })), { heightM: s.heightM || 1.7 });
      if (!Jt.ok || !Jt.gravity.known || Jt.gravity.status === 'ok' || Jt.gravity.suggest === 1) break;
      const next = suggestFactor * Jt.gravity.suggest;
      if (!(next >= 1 / 16 && next <= 16)) break;
      suggestFactor = next;
    }
    const total = (raw.slow || 1) * suggestFactor;
    if (raw.recording) problems.push({
      // App 自己錄的影片是照實際時間錄的，沒有倍率可以選錯；對不上多半是錄影時時間戳亂掉或掉了很多格
      id: 'time_scale', level: 'bad',
      text: `這段錄影的時間和重力對不上：滯空中身體下墜得比重力該有的${J.gravity.status === 'slower' ? '慢' : '快'}（約 ${(J.gravity.status === 'slower' ? J.gravity.timeFactor : 1 / J.gravity.timeFactor).toFixed(1)} 倍）。可能是錄影時掉了很多格，或身高填錯。這次的高度不可靠，請重錄一次；仍然出現的話，改用手機內建相機錄，再用「選擇或拍攝影片」分析。`,
    });
    else problems.push({
      id: 'time_scale', level: 'bad',
      text: J.gravity.status === 'slower'
        ? `這支影片看起來是慢動作：滯空中身體下墜得比重力該有的慢，推算實際大約慢了 ${+(suggestFactor / tf).toFixed(1)} 倍，但目前是用「${declared === 1 ? '正常速度' : `慢動作 ${declared} 倍`}」換算的。時間沒換算對，跳躍高度會差很多。`
        : `目前的「影片速度」設定可能太大：滯空中身體下墜得比重力該有的快（約 ${+(tf / suggestFactor).toFixed(1)} 倍）。時間沒換算對，跳躍高度會差很多。`,
      action: { type: 'timeFactor', factor: suggestFactor, label: total === 1 ? '改用正常速度重算' : total > 1 ? `改用慢動作 ${total} 倍重算` : `改用 ${total} 倍重算` },
    });
  }
  if (!J.jumps.length) {
    const cut = J.rejected.some(r => r.reason === 'cut');
    const long = J.rejected.some(r => r.reason === 'long');
    problems.push({ id: 'no_jumps', level: 'bad', text: '沒有偵測到跳躍。' + (long ? '有一段雙腳離地的時間長得不合理（常見原因：慢動作影片沒有選對「影片速度」）。' : '') + (cut ? '影片開始時人已經在空中，或還沒落地影片就結束了：請從起跳前站好開始拍，落地站穩後再停。' : '請確認雙腳是同時離地、從頭到腳都在畫面裡，而且畫面裡只有一個人。') });
  }
  if (fps < 50 && J.jumps.length) {
    const h = J.summary.bestM;
    const perFrame = `離地和落地只能準到一格左右，以這次的高度來說，一格大約等於 ±${cm(heightErrorPerFrame(h, fps))} cm。`;
    problems.push({
      id: 'fps_low', level: 'warn',
      text: raw.recording
        ? `這次錄到的影片實際是每秒 ${fps.toFixed(0)} 格（這支手機的相機在瀏覽器裡給得出的幀率，光線不足時會更低）。${perFrame}要更準，請用手機內建相機的慢動作模式（120 或 240 fps）錄，再回首頁用「選擇或拍攝影片」分析，並在「影片速度」選對倍率。`
        : `影片實際幀率約 ${fps.toFixed(0)} fps。${perFrame}要更準，請用手機的慢動作模式（120 或 240 fps）拍，並在「影片速度」選對倍率；或改用首頁的「開相機錄垂直跳」，讓這裡用相機給得出的最高幀率錄。`,
    });
  }
  if (camera.known && camera.moving) {
    const cmv = camera.rangePx * J.scale.mPerPx * 100;
    const size = `畫面位移約 ${camera.rangePx.toFixed(0)} 像素${Number.isFinite(cmv) ? `，相當於 ${cmv.toFixed(0)} 公分` : ''}`;
    problems.push(camera.compensated
      ? { id: 'camera_moving', level: 'warn', text: `鏡頭在動（${size}）。已經用背景的位移扣掉，但離地和落地的時刻還是比固定鏡頭時不可靠。請把手機固定在腳架上，或靠著東西放好再拍。` }
      : { id: 'camera_moving', level: 'bad', text: `鏡頭在動（${size}），而且背景的位移量不準，沒辦法扣掉。畫面往上或往下飄，會直接被算成腳離地或落地，這次的高度不可靠。請把手機固定好重拍。` });
    // 可信度：扣得掉最多算「中」，扣不掉算「低」
    for (const j of J.jumps) { if (!camera.compensated) j.confidence = 'low'; else if (j.confidence === 'high') j.confidence = 'medium'; j.notes.push('camera_moving'); }
  }
  const bent = J.jumps.filter(j => j.notes.includes('bent_landing')).map(j => j.index);
  if (bent.length) problems.push({ id: 'bent_landing', level: 'warn', text: `第 ${bent.join('、')} 跳落地時腿彎得比起跳時多。用滯空時間算高度的前提是離地和落地姿勢相同；屈膝落地會讓滯空時間變長、高度被高估。請用腳尖先著地、膝蓋接近伸直的方式落地，再往下緩衝。` });
  const gaps = J.jumps.filter(j => j.notes.includes('edge_gap') || j.notes.includes('pose_gaps')).map(j => j.index);
  if (gaps.length) problems.push({ id: 'pose_gaps', level: 'warn', text: `第 ${gaps.join('、')} 跳在起跳或落地附近有影格沒抓到人，時刻是用前後的影格補的，請用下面的「逐格確認」看一下。` });
  if (J.others.length) {
    const d = J.others.filter(o => o.kind === 'drop').length, u = J.others.length - d;
    problems.push({ id: 'level_change', level: 'info', text: `${d ? `有 ${d} 次落地的位置在畫面上比起跳低很多（從高處落下，或朝鏡頭往前跳了一大步）` : ''}${d && u ? '，' : ''}${u ? `有 ${u} 次落地的位置比起跳高很多（跳上箱子，或往後跳了一大步）` : ''}。這幾次不是原地跳，滯空時間換算不出跳躍高度，所以沒有列入；從高處落下之後緊接著的那一跳會算觸地時間。要量跳躍高度請原地起跳、原地落地。` });
  }
  if (J.rejected.some(r => r.reason === 'occluded')) problems.push({ id: 'occluded', level: 'warn', text: `在 ${J.rejected.filter(r => r.reason === 'occluded').map(r => r.t.toFixed(1) + ' 秒').join('、')} 附近有好幾格沒抓到人（可能有人從鏡頭前走過，或腳出了畫面），那一段沒有列入。` });
  if (J.rejected.some(r => r.reason === 'cut') && J.jumps.length) problems.push({ id: 'cut', level: 'info', text: '影片開頭或結尾有一跳沒有拍完整（開始時已在空中，或還沒落地就結束），沒有列入。' });
  // 站著的時候腳有沒有貼著畫面下緣或出畫面：腳看不到，離地和落地就找不準（實拍上會漏掉跳躍）
  if (raw.height) {
    const ys = [];
    for (const f of frames) { const y = footLowY(f.lm); if (Number.isFinite(y)) ys.push(y); }
    if (ys.length >= 10) {
      ys.sort((x, y) => x - y);
      const ground = ys[Math.floor(ys.length * 0.8)];
      if (ground > raw.height * 0.985) problems.unshift({ id: 'feet_cropped', level: 'bad', text: '腳貼著畫面下緣或超出畫面。腳看不清楚時，離地和落地的時刻找不準，也可能漏掉跳躍，這次的結果不可靠。請把手機放遠一點或鏡頭往下，讓腳下方留一點地面再拍一次。' });
    }
  }
  // 跳到最高點時頭有沒有出畫面
  if (raw.height && J.jumps.length) {
    let out = 0;
    for (const j of J.jumps) for (let k = j.iTakeoff; k < j.iLanding; k++) { const lm = frames[k].lm; if (lm && lm[LM.nose][1] < 2) { out++; break; } }
    if (out) problems.push({ id: 'cropped', level: 'warn', text: `有 ${out} 跳在最高點時頭超出畫面上緣。超出畫面時模型是用猜的，可能影響結果；請把手機放遠一點或放低一點，讓跳到最高點時全身還在畫面裡。` });
  }
  if (J.quality.posePct < 0.9) problems.push({ id: 'pose_low', level: 'warn', text: `有 ${((1 - J.quality.posePct) * 100).toFixed(0)}% 的影格沒有抓到人。請確認光線充足、全身入鏡，背景裡沒有其他人。` });

  return {
    ok: true, exercise: 'cmj', frames, timeFactor: tf, suggestFactor,
    jump: J, jumps: J.jumps, others: J.others, summary: J.summary, view, problems,
    recording: raw.recording || null,
    camera: { known: camera.known, moving: camera.moving, compensated: camera.compensated, rangePx: camera.rangePx, offsets: camera.compensated ? camera.series.map(c => [c.dx, c.dy]) : null },
    quality: { ...J.quality, slow: raw.slow || 1, declaredSlow: declared, frameStats: raw.frameStats || null, msPerFrame: raw.timing?.msPerFrame ?? null, delegate: raw.timing?.delegate ?? null, model: raw.timing?.model ?? null },
  };
}

/** opts.science：jump-science.js 的 jumpScienceCsv（運科欄位，接在最後）；沒給時輸出和以前逐位相同。 */
export function jumpsToCsv(res, opts = {}) {
  const sci = opts.science && Array.isArray(opts.science.header) ? opts.science : null;
  const lines = [];
  lines.push('# exercise,cmj');
  lines.push(`# fps,${num(res.quality.fps, 1)}`);
  lines.push(`# height_method,flight_time (h = g*tf^2/8)`);
  lines.push('jump,height_cm,height_err_cm,flight_s,takeoff_v_mps,takeoff_t_s,landing_t_s,takeoff_frame,landing_frame,cm_depth_cm,time_to_takeoff_s,rsi_mod,contact_s,rsi,after_drop,confidence,manual,notes' + (sci ? ',' + sci.header.join(',') : ''));
  for (const [ji, j] of res.jumps.entries()) {
    lines.push([
      j.index, cm(j.heightM), cm(j.heightErrM), num(j.flightS, 3), num(j.vTakeoff, 2), num(j.tTakeoff, 3), num(j.tLanding, 3), j.iTakeoff, j.iLanding,
      j.cm ? cm(j.cm.depthM) : '', j.cm ? num(j.cm.timeToTakeoffS, 3) : '', j.cm ? num(j.cm.rsiMod, 2) : '',
      j.contactS != null ? num(j.contactS, 3) : '', j.rsi != null ? num(j.rsi, 2) : '', j.afterDrop ? 1 : 0, j.confidence, j.manual ? 1 : 0, j.notes.join('|'),
      ...(sci ? sci.rows[ji] ?? [] : []),
    ].join(','));
  }
  return lines.join('\n') + '\n';
}

export function jumpSummaryText(res) {
  const s = res.summary;
  if (!s.count) return '垂直跳：沒有偵測到跳躍。';
  const L = [];
  L.push(`垂直跳 ${s.count} 跳（影片 ${res.quality.fps.toFixed(0)} fps，用滯空時間換算）`);
  L.push(`最高：${cm(s.bestM)} cm（第 ${s.bestIndex} 跳）${s.count > 1 ? `；平均 ${cm(s.meanM)} cm` : ''}`);
  for (const j of res.jumps) {
    const parts = [`第 ${j.index} 跳 ${cm(j.heightM)} cm（±${cm(j.heightErrM)}）`, `滯空 ${num(j.flightS, 3)} s`];
    if (j.cm) parts.push(`下蹲 ${cm(j.cm.depthM, 0)} cm`, `RSImod ${num(j.cm.rsiMod, 2)}`);
    if (j.rsi != null) parts.push(`觸地 ${num(j.contactS, 3)} s`, `RSI ${num(j.rsi, 2)}`);
    if (j.confidence !== 'high') parts.push(`可信度${CONF_WORD[j.confidence]}`);
    L.push(parts.join('，'));
  }
  if (Number.isFinite(s.meanRsi)) L.push(`連續跳平均：觸地 ${num(s.meanContactS, 3)} s，RSI ${num(s.meanRsi, 2)}`);
  L.push('（手機影片估計值，尚未和測力板比對）');
  return L.join('\n');
}
