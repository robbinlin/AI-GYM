// 動作登記表：每個槓鈴動作一個模組（docs/lifts/SPEC.md 第 4 節）。垂直跳（cmj）不在表裡，走 jump-session.js。
import squat from './squat.js';
import bench from './bench.js';
import deadlift from './deadlift.js';
import snatch from './snatch.js';
import cnj from './cnj.js';
import other from './other.js';
import { detectReps } from '../reps.js';
import { repPoseMetrics } from '../pose-metrics.js';
import { speedOnlyDiagnose } from './common.js';

export const JUMP_ID = 'cmj';

/** 選單順序（不含垂直跳）。 */
export const EXERCISE_IDS = ['squat', 'bench', 'deadlift', 'snatch', 'cnj', 'other'];

/** 每個動作的完整實作（不論上線分級）。單元測試用它直接測新功能。 */
export const MODULES = { squat, bench, deadlift, snatch, cnj, other };

const LEGACY_LABEL = { bench: '臥推（只有速度）', deadlift: '硬舉（只有速度）' };
/**
 * 上線分級（docs/lifts/SPEC.md 9.3）套到模組上：
 *   rep 類「不上線」→ 退回重構前的行為（只有速度：既有的切分、姿勢角度、只有速度相關的判讀、沒有多的 CSV 欄位與卡片）；
 *   奧舉「不上線」→ 模組照樣在，但不出現在選單（menuOptions）。
 */
function effective(m) {
  if (m.kind === 'rep' && m.release === 'numbers' && m.id === 'deadlift') {
    // 只給數字：指標、卡片、CSV 照常；姿勢判讀不給（只留速度相關的既有規則）
    return {
      ...m,
      label: `${m.name}（速度與數字，參考值）`,
      capabilities: { ...m.capabilities, poseDiag: false, sumo: false },
      diagnose: (reps, pose, ctx) => {
        const d = speedOnlyDiagnose(reps, pose, ctx);
        d.warnings = d.warnings.filter(w => w.id !== 'module');
        d.warnings.push({ id: 'numbers_only', title: '只給數字', text: `${m.name}的姿勢判讀還沒有通過真實影片的驗證門檻（docs/lifts/TEST_REPORT.md），這一版只顯示量到的數字（參考值），不給姿勢好壞的判讀。` });
        return d;
      },
    };
  }
  if (m.kind !== 'rep' || m.release !== 'off') return m;
  return {
    ...m,
    label: LEGACY_LABEL[m.id] ?? `${m.name}（只有速度）`,
    capabilities: { poseDiag: false, repScore: false, poseOnly: false, live: false, lvp: true, footRef: false, poseTable: null, extraCard: null, sumo: false },
    segment: (k, o = {}) => detectReps(k, { minRomM: o.minRomM ?? m.minRomM }),
    poseMetrics: (series, reps, o = {}) => repPoseMetrics(series, reps, o.bar && o.pxPerM ? { bar: o.bar, pxPerM: o.pxPerM } : {}),
    diagnose: (reps, pose, ctx) => speedOnlyDiagnose(reps, pose, ctx),
    csv: null, summary: null, demo: null, legacy: true,
  };
}
/** 某個動作「不上線」時的樣子（測試用：確認退回的行為和重構前相同）。 */
export const legacyOf = (m) => effective({ ...m, release: 'off' });
/** 介面與 computeResults 用的（已套上線分級）。 */
export const EXERCISES = Object.fromEntries(Object.entries(MODULES).map(([k, m]) => [k, effective(m)]));

/** 找不到的 id（舊資料、'none'）一律當成「其他槓鈴動作」：和重構前 session.js 的行為相同。 */
export function getExercise(id) {
  return EXERCISES[id] ?? other;
}

export const isOlympic = (id) => getExercise(id).kind === 'olympic' && id in EXERCISES;

/**
 * 首頁「動作」選單：依上線分級（第 9 節）。奧舉 release 為 'off' 時不出現在選單（模組與測試留著）；rep 類 'off' 退回只有速度、照樣在選單。
 * 回傳 [{ value, text }]，最後是垂直跳。
 */
export function menuOptions() {
  const out = EXERCISE_IDS.map(id => EXERCISES[id]).filter(e => !(e.kind === 'olympic' && e.release === 'off')).map(e => ({ value: e.id, text: e.label }));
  out.push({ value: JUMP_ID, text: '垂直跳（跳躍高度，不用槓鈴）' });
  return out;
}
