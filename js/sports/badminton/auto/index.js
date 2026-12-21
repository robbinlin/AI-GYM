// 羽球自動分析影片（規格第 11 節）的核心入口。純函式，Node 與瀏覽器共用。
//
// ===== 給介面（milestone B）的 API =====
// 校正（court.js）：
//   landmarks() → [{ id, name, p:[x,y,z], kind:'ground'|'net', diagram:[x,y] }]，CLICK_ORDER
//   calibrateBadminton(points:[{id,u,v}], { width, height }) → 相機（排球 calibrate 的格式：ok, P, C, rmsPx, quality, relabeled…）
//   assessBadmintonCalibration(points, { width, height }) → { cam|null, level:'none'|'bad'|'poor'|'ok'|'good', title, lines[], relabeled?, fixedPoints? }
//   projectCourtLines(cam) → [{ kind:'line'|'singles'|'net'|'post', a:[u,v], b:[u,v] }]（疊圖）
//   detectionRoi(cam) → { x, y, w, h }（11.4 的偵測範圍）
//   groundToImage(cam, x, y, z) / imageToGroundXY(cam, u, v) / toMatchFrame(p, nearTeam) / zoneAt(team, x, y, singles)
//   volleyballLooksLikeBadminton(volleyPoints, { width, height }) → { badmintonFits, rmsVolley, rmsBadminton }（排球的提示用）
// 聲音（audio.js）：audioOnsets(Float32Array 單聲道, sampleRate, { t0 }) → [{ t, strength }]
// 分析：
//   analyzeObservations({ frames, cam, meta, fps, audio }) → { match, report, analysis }
//     frames：11.4 的 frame 陣列（也接受 persons[].s 當 score、frame.poses 平行陣列；缺 view 當 1）
//     cam：calibrateBadminton 的結果，或 { points, width, height }（在這裡校正）
//     meta：createMatch 的參數＋ nearTeam（'Us'|'Opp'，近端＝球場座標 y<0 的那一隊，預設 'Us'）；discipline 決定 2 人或 4 人
//     audio：null／undefined（只用姿勢）、{ onsets:[{t,strength}] }、或 { samples, sampleRate, t0 }（在這裡找尖峰）
//     match：符合第 3 節、已通過 validateMatch 的紀錄；shot.auto / rally.auto / match.track（11.5；track.segments＝主鏡頭的時段）
//     meta.startScore（影片開始時的比分，見 model.js）會用來推第一球的發球站位與比分
//     report：{ rallies:[{ index, id, tStart, tEnd, shots, conf, served, serveTeam, winner, issues[] }], audio:{ used, onsets, offset, offsetPairs, offsetApplied },
//               segments, timing:{ msTotal, videoSec, msPerVideoSec, frames }, warnings[] }
//     meta.edited＝true（精華剪輯：回合之間不連續）：不推得分方（留空並標示「精華剪輯：得分方要手動填」）、每一回合的發球方用畫面上看到的、
//       不標「和比分推算不一致」；比分標成未知（rules.js）。沒勾而看起來像精華剪輯時，report.edited.suggest＝true（只是建議）。
//     meta.sideChanges：[{ t, nearTeam, game }]（換邊；見 rules.js）。有給（就算是空陣列）就照使用者的；沒給時自動偵測
//       （sides.js，比較切鏡頭前後兩個半場的上衣顏色），信心 ≥ applyConf 的直接套用，其餘只放在 report.sides.detected 當建議。
//       追蹤、隊伍、發球與得分方都用當時的近端；有 game 的換邊會讓紀錄從那裡開新的一局。紀錄的 meta.sideChanges＝實際套用的。
//     report.sides：{ auto（是不是自動決定的）, applied:[…], detected:[{ t, gap, conf, nearTeam, game, applied }] }
//     report.edited：{ on, suggest, checks, conflicts }（精華剪輯：發球站位和推出來的得分方對不上的次數）
//   mergeAutoIntoMatch(baseMatch, autoMatch) → 新的 match：保留 baseMatch 的 id、meta（名稱、計分制…），換上自動的 games、rallies、track
//   validateMatch（model.js）多回傳 warnings（擊球隊伍和球員代碼對不上的拍）；teamPlayerMismatches(match) 列出這些拍。自動紀錄保證沒有。
//   回合的 rally.auto.issues 會說明：沒看到發球（轉播切回主機位時已在打，這種回合照樣報出來，發球者依畫面、上一回合得分方留空）、
//   看到的發球方和計分規則推算不同（已用 override 指定發球方，紀錄裡的隊伍和畫面一致）、擊球判斷不可靠、推測補上的拍、
//   推測補上的發球／由接發者動作推測的發球（轉播剛切回主機位時；這兩種也用來推上一回合的得分方）、強制找出的回合（擊球證據很弱）。
//   沒看到發球的回合，第 1、2 拍不給發球／接發類球種建議，拍數是下限。
// 模擬（sim.js）：simulateObservations({ seed, rallies, camera, nearTeam, discipline, audio, lateViewProb }) → { frames, cam, calibPoints, audio:{onsets}, meta, truth }
//   evaluateAgainstTruth(truth, match, opts) → 11.8 的各項指標（測試與報告用）
//
// 和規格不同的地方：
//   - 身分（同隊兩人誰是誰）在每一回合的發球時刻依計分規則接回（發球方得分→發球方兩人換邊；接發方得分→都不換），
//     代號 A／1 給「第一個看到發球的回合裡站右發球區的人」；跨切鏡頭不靠位置連續。
//   - match.track 的位置是比賽座標（我方 y<0），和 3D 重播相同；只放主機位、信心 ≥ 0.5 的樣本。
import { normalizeFrames, trackPlayers, TRACK_DEFAULTS } from './track.js';
import { poseCandidates, estimateAudioOffset } from './hits.js';
import { detectRallies } from './rally.js';
import { buildAutoMatch } from './shots.js';
import { calibrateBadminton } from './court.js';
import { audioOnsets } from './audio.js';
import { detectSideChanges, sideChangeList, SIDE_DEFAULTS } from './sides.js';
import { validateMatch, normSideChanges, sideChangeErrors } from '../model.js';
import { isDoubles } from '../vocab.js';

export * from './court.js';
export * from './audio.js';
export * from './track.js';
export * from './hits.js';
export * from './rally.js';
export * from './shots.js';
export * from './sides.js';

const SOFT_DB = 8;
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/** 整理聲音輸入：回傳 onsets 陣列或 null。 */
function onsetsOf(audio) {
  if (!audio) return null;
  if (Array.isArray(audio.onsets)) return audio.onsets.filter(o => Number.isFinite(o.t)).map(o => ({ t: o.t, strength: Number.isFinite(o.strength) ? o.strength : 15 })).sort((a, b) => a.t - b.t);
  // 門檻放低一點（softDb）一起找；比 thresholdDb 弱的尖峰只在發球附近使用（發球的聲音輕，見 rally.js）
  if (audio.samples && audio.sampleRate) return audioOnsets(audio.samples, audio.sampleRate, { t0: audio.t0 || 0, thresholdDb: SOFT_DB });
  return null;
}

/**
 * 主鏡頭的時段：view ≥ viewThr 的格子連成的段落 [[t0, t1]…]（秒，前後各加半格）。轉播切到特寫、重播的時段不在裡面。
 * 介面只在這些時段畫球場線、球員代號與球種標籤（切走的畫面上，量到的位置對不到人）。
 */
export function mainViewSegments(frames, fps = 12.5, viewThr = TRACK_DEFAULTS.viewThr) {
  const half = 0.5 / (fps > 0 ? fps : 12.5);
  const out = [];
  let cur = null;
  for (const f of frames) {
    if (!Number.isFinite(f?.t)) continue;
    const good = (f.view ?? 1) >= viewThr;
    if (good) { if (!cur) cur = [f.t, f.t]; else cur[1] = f.t; }
    else if (cur) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.map(([a, b]) => [+(a - half).toFixed(3), +(b + half).toFixed(3)]);
}

/**
 * 自動分析。見檔頭的說明。params：各階段的可調參數 { track, hits, rally }（測試用）。
 */
export function analyzeObservations({ frames, cam, meta = {}, fps = 12.5, audio = null } = {}, params = {}) {
  const t0 = nowMs();
  const warnings = [];
  const F = normalizeFrames(frames);
  let camera = cam;
  if (cam && cam.points && !cam.P) camera = calibrateBadminton(cam.points, { width: cam.width, height: cam.height });
  if (!camera || !camera.P) throw new Error('需要校正好的相機（calibrateBadminton 的結果）');
  const discipline = meta.discipline || 'MD';
  const nearTeam = meta.nearTeam === 'Opp' ? 'Opp' : 'Us';
  const edited = meta.edited === true;
  // 換邊：使用者給的照用；沒給時自動偵測，有把握的才套用
  const SP = { ...SIDE_DEFAULTS, ...(params.sides || {}), track: params.track };
  const det = detectSideChanges(F, camera, SP);
  const startGame = meta.startScore?.game || 1;
  const detList = sideChangeList(det.changes, nearTeam, startGame);
  const userSides = Array.isArray(meta.sideChanges);
  if (userSides) { const errs = sideChangeErrors(normSideChanges(meta.sideChanges)); if (errs.length) throw new Error(errs.join('；')); }
  let applied;
  if (userSides) applied = normSideChanges(meta.sideChanges);
  else {
    // 只套用有把握的。近端照偵測自己的結論（detList：每一次偵測到的換邊都對調），略過中間一次信心低的換邊時，
    // 之後的時段仍是偵測認為的那一隊（不會因為少了一次對調而整段反過來）；局數依套用的這幾次依序編
    const sureIdx = det.changes.map((c, k) => k).filter(k => det.changes[k].conf >= SP.applyConf);
    const games = sideChangeList(sureIdx.map(k => det.changes[k]), nearTeam, startGame);
    applied = sureIdx.map((k, j) => ({ t: det.changes[k].t, nearTeam: detList[k].nearTeam, game: games[j].game }));
  }
  const near = (t) => { let n = nearTeam; for (const c of applied) if (c.t <= t) n = c.nearTeam; return n; };
  const detected = det.changes.filter(c => c.conf >= SP.suggestConf).map((c) => {
    const a = applied.find(x => Math.abs(x.t - c.t) <= Math.max(2, (c.gap[1] - c.gap[0]) / 2 + 0.5));
    const k = det.changes.indexOf(c);
    // 建議的近端：自動時照偵測的結論（detList）；使用者給了換邊時，和這裡之前（依目前套用的）相反
    const nearAfter = a ? a.nearTeam : !userSides ? detList[k].nearTeam : near(c.t - 1e-3) === 'Us' ? 'Opp' : 'Us';
    return { t: c.t, gap: c.gap, conf: c.conf, z: c.z, nearTeam: nearAfter, game: a ? a.game : detList[k]?.game ?? null, applied: !!a };
  });
  const tracks = trackPlayers(F, camera, { doubles: isDoubles(discipline), nearTeam, sideChanges: applied }, params.track);
  // 聲音：估時間差（所有區段的姿勢候選一起）
  const onsets = onsetsOf(audio);
  let audioUse = null, audioReport = { used: false, onsets: 0, offset: 0, offsetPairs: 0, offsetApplied: false };
  if (onsets && onsets.length) {
    const peaks = tracks.segments.flatMap(seg => seg.slots.flatMap(s => poseCandidates(s, params.hits)));
    const est = estimateAudioOffset(onsets, peaks, params.hits);
    audioUse = { onsets, offset: est.n >= 5 ? est.offset : 0, correct: est.applied };
    audioReport = { used: true, onsets: onsets.length, offset: est.offset, offsetPairs: est.n, offsetApplied: est.applied };
    if (est.applied) warnings.push(`聲音和畫面差了 ${est.offset.toFixed(2)} 秒，已自動修正`);
    if (est.n < 5) warnings.push('聲音尖峰和揮拍對得上的太少，聲音和畫面的時間差無法估計');
  } else if (audio) warnings.push('沒有可用的聲音，只用姿勢判斷擊球');
  const rallies = detectRallies(tracks, audioUse, { nearTeam }, params);
  const an = { rallies, tracks, nearTeam, discipline, params };
  const meta1 = { ...meta };
  delete meta1.sideChanges;   // 換邊用這次實際套用的（applied）
  const match = buildAutoMatch(an, { ...meta1, discipline, ...(edited ? { edited: true } : {}), ...(applied.length ? { sideChanges: applied } : {}) });
  // 精華剪輯的建議：發球站位和推出來的得分方對不上好幾次
  const cont = an.continuity || { checks: 0, conflicts: 0, rallies: [] };
  const EP = { minConflicts: 3, minFrac: 0.35, ...(params.edited || {}) };
  const suggestEdited = !edited && cont.conflicts >= EP.minConflicts && cont.conflicts / Math.max(1, cont.checks) >= EP.minFrac;
  if (suggestEdited) warnings.push(`有 ${cont.conflicts} 個回合的發球站位和推出來的比分對不上（比對了 ${cont.checks} 次）：這段影片可能是精華剪輯（回合不連續），建議在比賽設定勾選「這段影片是精華剪輯（回合之間不連續）」後重新分析`);
  const undecided = detected.filter(d => !d.applied);
  if (undecided.length) warnings.push(`可能有 ${undecided.length} 次換邊沒有套用（信心不夠），請在「換邊」確認`);
  if (match.track) match.track.segments = mainViewSegments(F, fps, params.track?.viewThr ?? TRACK_DEFAULTS.viewThr);
  const videoSec = F.length ? F.at(-1).t - F[0].t + 1 / fps : 0;
  const ms = nowMs() - t0;
  if (!tracks.segments.length) warnings.push('找不到和校正畫面相像的片段（主機位），請確認校正與影片');
  const report = {
    rallies: match.rallies.map((r, i) => ({
      index: i, id: r.id, tStart: r.tStart, tEnd: r.tEnd, shots: r.shots.length, conf: r.auto?.conf ?? null,
      served: rallies.filter(x => x.hits.length)[i]?.served ?? false,
      serveTeam: r.shots[0]?.team ?? null, winner: r.winner, issues: r.auto?.issues ?? [],
    })),
    audio: audioReport,
    segments: tracks.segments.length,
    sides: { auto: !userSides, applied, detected },
    edited: { on: edited, suggest: suggestEdited, checks: cont.checks, conflicts: cont.conflicts, rallies: cont.rallies },
    timing: { msTotal: Math.round(ms), videoSec: +videoSec.toFixed(2), msPerVideoSec: videoSec > 0 ? +(ms / videoSec).toFixed(1) : null, frames: F.length },
    warnings,
  };
  return { match, report, analysis: { tracks, rallies, camera, sides: det, identity: an.identity, continuity: cont } };
}

/**
 * 把自動分析的結果合併進一場新建立（createMatch）的比賽：保留 baseMatch 的 id、建立時間與 meta（隊名、球員名稱、計分制、影片），
 * 換上自動分析的 games、rallies、track。回傳新的 match（通過 validateMatch）。
 */
export function mergeAutoIntoMatch(baseMatch, autoMatch) {
  if (isDoubles(baseMatch.meta.discipline) !== isDoubles(autoMatch.meta.discipline)) {
    throw new Error('比賽設定的賽別（單打／雙打）和自動分析時用的不一樣，請用同一個賽別重新分析');
  }
  const baseMeta = { ...baseMatch.meta };
  delete baseMeta.sideChanges;
  const m = {
    ...baseMatch,
    // 換邊是影片的事：用自動分析這次實際套用的（沒有就不存）
    meta: { ...baseMeta, discipline: baseMatch.meta.discipline, mode: 'shot', ...(autoMatch.meta.sideChanges?.length ? { sideChanges: autoMatch.meta.sideChanges } : {}) },
    games: autoMatch.games,
    rallies: autoMatch.rallies,
    ...(autoMatch.track ? { track: autoMatch.track } : {}),
  };
  const v = validateMatch(m);
  if (!v.ok) throw new Error(`合併失敗：${v.errors.join('；')}`);
  return v.match;
}
