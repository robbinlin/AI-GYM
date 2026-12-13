// MediaPipe Pose Landmarker 包裝：載入模型、逐格偵測。wasm 放在專案自己的 vendor/ 底下，不連外。
// 模型用內建檔；沒有內建檔時用使用者自己選取的檔案（見 model-store.js）。
import { FilesetResolver, PoseLandmarker } from '../../vendor/mediapipe/vision_bundle.mjs';
import { resolveModelSource } from './model-store.js';

const BASE = new URL('../../vendor/', import.meta.url).href;

export const MODELS = {
  lite: { file: 'models/pose_landmarker_lite.task', label: '快速' },
  full: { file: 'models/pose_landmarker_full.task', label: '標準' },
  heavy: { file: 'models/pose_landmarker_heavy.task', label: '精準' },
};

let fileset = null;

/** mode：'VIDEO'（連續畫面，模型自己追蹤）或 'IMAGE'（每一格獨立偵測，給每格都重新裁切的流程用）。 */
export async function createPoseEngine({ model = 'full', delegate = 'GPU', onStatus, mode = 'VIDEO' } = {}) {
  onStatus?.('載入姿勢模型…');
  const src = await resolveModelSource(model);
  if (!src) throw Object.assign(new Error('這個頁面沒有內建姿勢模型。'), { code: 'POSE_MODEL_MISSING' });
  fileset = fileset ?? await FilesetResolver.forVisionTasks(BASE + 'mediapipe/wasm');
  const make = (dg) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: src.path ? { modelAssetPath: src.path, delegate: dg } : { modelAssetBuffer: src.buffer, delegate: dg },
    runningMode: mode,
    numPoses: 1,
    minPoseDetectionConfidence: 0.3,
    minPosePresenceConfidence: 0.3,
    minTrackingConfidence: 0.3,
  });
  let landmarker, used = delegate;
  try { landmarker = await make(delegate); }
  catch (e) {
    if (delegate === 'CPU') throw e;
    used = 'CPU';
    landmarker = await make('CPU');
  }
  let lastTs = -1;
  const stats = { calls: 0, errors: 0 };
  return {
    stats,
    delegate: used,
    model: src.path ? model : 'custom',
    /** source: canvas 或 video；tMs 必須遞增。回傳 { lm:[33×{x,y,z,v}], world:[33×{x,y,z}] } 或 null。 */
    detect(source, tMs) {
      let ts = Math.round(tMs);
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;
      stats.calls++;
      let r;
      try { r = mode === 'IMAGE' ? landmarker.detect(source) : landmarker.detectForVideo(source, ts); }
      catch (e) { stats.errors++; throw e; }
      if (!r.landmarks || !r.landmarks.length) return null;
      const lm = r.landmarks[0], wl = r.worldLandmarks?.[0];
      return {
        lm: lm.map(p => ({ x: p.x, y: p.y, z: p.z, v: p.visibility ?? 0 })),
        world: wl ? wl.map(p => ({ x: p.x, y: p.y, z: p.z })) : null,
      };
    },
    close() { landmarker.close(); },
  };
}
