// MediaPipe Pose Landmarker 包裝：載入模型、逐格偵測。模型與 wasm 都放在專案自己的 vendor/ 底下，不連外。
import { FilesetResolver, PoseLandmarker } from '../../vendor/mediapipe/vision_bundle.mjs';

const BASE = new URL('../../vendor/', import.meta.url).href;

export const MODELS = {
  lite: { file: 'models/pose_landmarker_lite.task', label: '快速' },
  full: { file: 'models/pose_landmarker_full.task', label: '標準' },
  heavy: { file: 'models/pose_landmarker_heavy.task', label: '精準' },
};

let fileset = null;

export async function createPoseEngine({ model = 'full', delegate = 'GPU', onStatus } = {}) {
  onStatus?.('載入姿勢模型…');
  fileset = fileset ?? await FilesetResolver.forVisionTasks(BASE + 'mediapipe/wasm');
  const make = (dg) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: BASE + MODELS[model].file, delegate: dg },
    runningMode: 'VIDEO',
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
  return {
    delegate: used,
    model,
    /** source: canvas 或 video；tMs 必須遞增。回傳 { lm:[33×{x,y,z,v}], world:[33×{x,y,z}] } 或 null。 */
    detect(source, tMs) {
      let ts = Math.round(tMs);
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;
      const r = landmarker.detectForVideo(source, ts);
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
