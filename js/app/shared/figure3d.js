// 3D 人形檢視（docs/SPORTS_SCIENCE_SPEC.md A.7；D.0）。平台共用模組，只用不改。
// 一到兩個半透明發光人形（本人＝珊瑚橘、參考＝青色）、疊合／並排／只看一個、四個視角、可拖曳旋轉與縮放、可掛示意器材的線段（例如高爾夫的示意球桿）。
// 由網球的 js/app/tennis-viewer3d.js 抽出通用的部分（發光材質、人形的骨架、視角與拖曳的手感）重新寫成；網球維持用自己的檔案（見 docs/PLATFORM.md「D.0 實作紀錄」）。
// 單一鏡頭推出來的 3D 深度是推估的：用來看形狀，不適合量角度（呼叫端要在畫面上寫明）。
//
//   createFigureViewer(host, { frames, ref, props, views, yDown, colors, ground, label }) → 物件或 null（沒有 WebGL）
//     frames：本人的影格 [{ world: 33×[x,y,z] } | 33×[x,y,z]]（公尺；預設 y 朝上，yDown: true 時是 MediaPipe 原始的 y 朝下）
//     ref：參考人形（同樣格式，可以沒有；長度可以不同，用同一個格數，超出時停在最後一格）
//     props：[{ id, name, color, dashed, opacity, of: 'you'|'ref', segment(pose, i) → [[x,y,z],[x,y,z]] | null, visible }]（示意器材）
//     views：[{ id, name, az, elv, dist }]（預設 VIEWS：正面、側面、上方、後方；az＝繞垂直軸的角度，弧度）
//     ground：true（預設）＝每一格把腳的最低點放在地面上（9 格平滑）
//   回傳 { ok, setFrame(i), setMode(m), setView(id), setProp(id, on), getOrbit(), setOrbit(o), resize(), render(), info(), dispose() }
//     mode：'overlay'（疊合）｜'split'（並排）｜'you'（只看本人）｜'ref'（只看參考）
import * as THREE from '../../../vendor/three/three.module.min.js';
import { h } from './dom.js';

export const VIEWS = [
  { id: 'front', name: '正面', az: 0, elv: 0.12, dist: 5.0 },
  { id: 'side', name: '側面', az: Math.PI / 2, elv: 0.12, dist: 5.0 },
  { id: 'top', name: '上方', az: 0, elv: 1.38, dist: 6.0 },
  { id: 'back', name: '後方', az: Math.PI, elv: 0.12, dist: 5.0 },
];
export const MODES = ['overlay', 'split', 'you', 'ref'];
const C = { you: 0xff7a59, ref: 0x5fe3f0, grid: 0x16293a, gridMain: 0x2a4a60 };
const UP = new THREE.Vector3(0, 1, 0);
const VS = 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }';
const FS = 'uniform vec3 uColor; uniform float uBase; uniform float uRim; uniform float uAlpha; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0); gl_FragColor = vec4(uColor, (uBase + uRim * f) * uAlpha); }';
const glowMat = (color) => new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(color) }, uBase: { value: 0.07 }, uRim: { value: 0.72 }, uAlpha: { value: 1 } },
  vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [29, 31], [30, 32]];
const DOTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const LIMBS = [[11, 13, 0.05, 0.042], [13, 15, 0.042, 0.034], [12, 14, 0.05, 0.042], [14, 16, 0.042, 0.034], [23, 25, 0.08, 0.06], [25, 27, 0.056, 0.04], [24, 26, 0.08, 0.06], [26, 28, 0.056, 0.04], [29, 31, 0.04, 0.032], [30, 32, 0.04, 0.032]];

/** 一格的姿勢（33 點，y 朝上）。 */
export function poseOf(f, yDown = false) {
  const p = Array.isArray(f) ? f : f?.world;
  if (!p || p.length < 33) return null;
  return yDown ? p.map(q => [q[0], -q[1], q[2]]) : p;
}
/** 每一格腳的最低點，9 格平滑（讓人形站在地面上）。 */
export function groundLine(poses) {
  const n = poses.length, low = new Array(n).fill(0), out = new Array(n).fill(0);
  for (let i = 0; i < n; i++) { const p = poses[i]; if (!p) { low[i] = i ? low[i - 1] : 0; continue; } let m = Infinity; for (const j of [27, 28, 29, 30, 31, 32]) m = Math.min(m, p[j][1]); low[i] = m; }
  for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let k = Math.max(0, i - 4); k <= Math.min(n - 1, i + 4); k++) { s += low[k]; c++; } out[i] = s / c; }
  return out;
}

function makeFigure(color) {
  const g = new THREE.Group();
  const mat = glowMat(color);
  const sph = new THREE.SphereGeometry(1, 16, 12);
  const limbs = [], balls = [];
  for (const [a, b, ra, rb] of LIMBS) { const m = new THREE.Mesh(new THREE.CylinderGeometry(rb, ra, 1, 14, 1, true), mat); g.add(m); limbs.push({ a, b, m }); }
  for (const [j, r] of [[11, 0.055], [12, 0.055], [13, 0.044], [14, 0.044], [15, 0.036], [16, 0.036], [25, 0.062], [26, 0.062], [27, 0.042], [28, 0.042]]) { const m = new THREE.Mesh(sph, mat); m.scale.setScalar(r); g.add(m); balls.push({ j, m }); }
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(1, 0.8, 1, 22, 1, false), mat);
  const pelvis = new THREE.Mesh(sph, mat), head = new THREE.Mesh(sph, mat);
  g.add(torso, pelvis, head);
  const lineGeo = new THREE.BufferGeometry(); lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BONES.length * 6), 3));
  const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 }));
  const dotGeo = new THREE.BufferGeometry(); dotGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DOTS.length * 3), 3));
  const dots = new THREE.Points(dotGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.035, transparent: true, opacity: 0.9, sizeAttenuation: true }));
  lines.frustumCulled = false; dots.frustumCulled = false;
  g.add(lines, dots);
  const v = Array.from({ length: 33 }, () => new THREE.Vector3());
  const a = new THREE.Vector3(), q = new THREE.Quaternion(), m4 = new THREE.Matrix4();
  return {
    group: g, v,
    setOpacity(o) { mat.uniforms.uAlpha.value = o; lines.material.opacity = 0.85 * o; dots.material.opacity = 0.9 * o; },
    update(pose) {
      for (let i = 0; i < 33; i++) v[i].set(pose[i][0], pose[i][1], pose[i][2]);
      for (const L of limbs) {
        a.subVectors(v[L.b], v[L.a]); const len = a.length() || 1e-6;
        L.m.position.copy(v[L.a]).addScaledVector(a, 0.5); q.setFromUnitVectors(UP, a.normalize()); L.m.quaternion.copy(q); L.m.scale.set(1, len, 1);
      }
      for (const B of balls) B.m.position.copy(v[B.j]);
      const shC = v[11].clone().add(v[12]).multiplyScalar(0.5), hipC = v[23].clone().add(v[24]).multiplyScalar(0.5);
      const Y = shC.clone().sub(hipC); const tl = Y.length() || 1e-6; Y.normalize();
      const X = v[12].clone().sub(v[11]); X.addScaledVector(Y, -X.dot(Y)); if (X.lengthSq() < 1e-8) X.set(1, 0, 0); X.normalize();
      const Z = X.clone().cross(Y);
      torso.position.copy(hipC).addScaledVector(Y, tl * 0.52); m4.makeBasis(X, Y, Z); torso.quaternion.setFromRotationMatrix(m4); torso.scale.set(0.185, tl * 1.02, 0.105);
      pelvis.position.copy(hipC); pelvis.quaternion.setFromRotationMatrix(m4); pelvis.scale.set(0.17, 0.10, 0.115);
      head.position.copy(v[7].clone().add(v[8]).multiplyScalar(0.5).lerp(v[0], 0.2)); head.scale.setScalar(0.1);
      const lp = lineGeo.attributes.position.array;
      BONES.forEach(([i, j], k) => { lp.set([v[i].x, v[i].y, v[i].z, v[j].x, v[j].y, v[j].z], k * 6); });
      lineGeo.attributes.position.needsUpdate = true;
      const dp = dotGeo.attributes.position.array;
      DOTS.forEach((j, k) => dp.set([v[j].x, v[j].y, v[j].z], k * 3));
      dotGeo.attributes.position.needsUpdate = true;
    },
    dispose() { g.traverse(o => { o.geometry?.dispose?.(); }); mat.dispose(); lines.material.dispose(); dots.material.dispose(); sph.dispose(); },
  };
}

export function createFigureViewer(host, o = {}) {
  let renderer;
  try {
    const test = document.createElement('canvas');
    if (!(test.getContext('webgl2') || test.getContext('webgl'))) return null;
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  } catch { return null; }
  const youP = (o.frames || []).map(f => poseOf(f, o.yDown));
  const refP = (o.ref || []).map(f => poseOf(f, o.yDown));
  const n = youP.length;
  const views = o.views?.length ? o.views : VIEWS;
  const useGround = o.ground !== false;
  const gY = useGround ? groundLine(youP) : youP.map(() => 0), gR = useGround ? groundLine(refP) : refP.map(() => 0);
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x070d13, 1);
  const dom = renderer.domElement;
  dom.className = 'fig3d-canvas';
  Object.assign(dom.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none' });
  dom.setAttribute('role', 'img'); dom.setAttribute('aria-label', `${o.label || '3D 人形'}：拖曳旋轉、兩指或滾輪縮放`);
  host.prepend(dom);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x070d13, 7, 17);
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 60);
  scene.add(new THREE.GridHelper(14, 28, C.gridMain, C.grid));
  const you = makeFigure(o.colors?.you ?? C.you), ref = makeFigure(o.colors?.ref ?? C.ref);
  scene.add(ref.group, you.group);
  const props = (o.props || []).map(p => {
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const mat = p.dashed ? new THREE.LineDashedMaterial({ color: p.color ?? 0xffc857, dashSize: 0.06, gapSize: 0.05, transparent: true, opacity: p.opacity ?? 0.6 }) : new THREE.LineBasicMaterial({ color: p.color ?? 0xffc857, transparent: true, opacity: p.opacity ?? 0.8 });
    const line = new THREE.Line(geo, mat); line.frustumCulled = false; scene.add(line);
    return { ...p, on: p.visible !== false, line, geo, mat };
  });
  let frame = 0, mode = refP.length ? 'overlay' : 'you', view = views[0].id;
  let az = views[0].az, elv = views[0].elv, dist = views[0].dist;
  const target = new THREE.Vector3(0, 0.95, 0);
  const clampI = (arr, i) => Math.max(0, Math.min(arr.length - 1, Math.round(i)));
  const lifted = (arr, gl, i) => { const k = clampI(arr, i); const p = arr[k]; if (!p) return null; const g0 = gl[k] || 0; return p.map(q => [q[0], q[1] - g0, q[2]]); };
  function place() {
    const dd = dist * (mode === 'split' && refP.length ? 1.3 : 1);
    camera.position.set(target.x + dd * Math.sin(az) * Math.cos(elv), target.y + dd * Math.sin(elv), target.z + dd * Math.cos(az) * Math.cos(elv));
    camera.lookAt(target);
  }
  function render() {
    place();
    const P = n ? lifted(youP, gY, frame) : null, Q = refP.length ? lifted(refP, gR, frame) : null;
    if (P) you.update(P);
    if (Q) ref.update(Q);
    you.group.visible = !!P && mode !== 'ref';
    ref.group.visible = !!Q && mode !== 'you';
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion); right.y = 0; right.normalize();
    const sep = mode === 'split' && Q ? 0.62 : 0;
    you.group.position.copy(right).multiplyScalar(-sep); ref.group.position.copy(right).multiplyScalar(sep);
    you.setOpacity(1); ref.setOpacity(mode === 'overlay' ? 0.85 : 1);
    for (const p of props) {
      const src = p.of === 'ref' ? Q : P, grp = p.of === 'ref' ? ref.group : you.group;
      const segm = src && p.on && grp.visible ? p.segment(src, frame) : null;
      p.line.visible = !!segm;
      if (segm) {
        const arr = p.geo.attributes.position.array;
        arr.set([segm[0][0] + grp.position.x, segm[0][1], segm[0][2] + grp.position.z, segm[1][0] + grp.position.x, segm[1][1], segm[1][2] + grp.position.z]);
        p.geo.attributes.position.needsUpdate = true;
        if (p.dashed) p.line.computeLineDistances();
      }
    }
    renderer.render(scene, camera);
  }
  function setView(id) {
    const v = views.find(x => x.id === id) || views[0];
    view = v.id; az = v.az; elv = v.elv; dist = v.dist; render();
  }
  function resize() {
    const w = host.clientWidth, hh = host.clientHeight;
    if (!w || !hh) return;
    renderer.setSize(w, hh, false);
    camera.aspect = w / hh; camera.fov = w / hh < 0.9 ? 44 : 36; camera.updateProjectionMatrix();
    render();
  }
  const pts = new Map(); let pinch = 0;
  dom.addEventListener('pointerdown', (e) => { dom.setPointerCapture?.(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); });
  dom.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId);
    if (pts.size === 1) { az -= (e.clientX - p[0]) * 0.008; elv = Math.max(-0.15, Math.min(1.45, elv + (e.clientY - p[1]) * 0.006)); }
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) dist = Math.max(2.4, Math.min(11, dist * pinch / d)); pinch = d; }
    view = 'orbit'; render(); o.onOrbit?.({ az, elv, dist });
  });
  const up = (e) => { pts.delete(e.pointerId); pinch = 0; };
  dom.addEventListener('pointerup', up); dom.addEventListener('pointercancel', up);
  dom.addEventListener('wheel', (e) => { e.preventDefault(); dist = Math.max(2.4, Math.min(11, dist * (1 + e.deltaY * 0.001))); render(); o.onOrbit?.({ az, elv, dist }); }, { passive: false });
  const ro = new ResizeObserver(resize); ro.observe(host);
  resize();
  return {
    ok: true, views, el: dom,
    setFrame(i) { frame = Math.max(0, Math.min(Math.max(n, refP.length) - 1, Math.round(i))); render(); },
    setMode(m) { if (MODES.includes(m)) { mode = m === 'ref' && !refP.length ? 'you' : m; render(); } },
    setView,
    setProp(id, on) { const p = props.find(x => x.id === id); if (p) { p.on = !!on; render(); } },
    getOrbit: () => ({ az, elv, dist }),
    setOrbit(x) { if (!x) return; az = x.az; elv = x.elv; dist = x.dist; view = 'orbit'; render(); },
    resize, render,
    info: () => ({ frame, frames: n, mode, view, you: you.group.visible, ref: ref.group.visible, props: props.map(p => ({ id: p.id, on: p.on, visible: p.line.visible })) }),
    dispose() {
      ro.disconnect(); you.dispose(); ref.dispose();
      for (const p of props) { p.geo.dispose(); p.mat.dispose(); }
      renderer.dispose(); try { renderer.forceContextLoss(); } catch { /* 已釋放 */ }
      dom.remove();
    },
  };
}

/** 視角切換的按鈕列（給沒有自己畫按鈕的運動）。回傳元素；按了呼叫 viewer.setView。 */
export function viewButtons(viewer, { label = '視角' } = {}) {
  const row = h('div', { class: 'seg fig3d-views', role: 'group', 'aria-label': label });
  for (const v of viewer.views) row.append(h('button', { type: 'button', class: 'btn small', 'data-view': v.id, onclick: () => { viewer.setView(v.id); for (const b of row.children) b.setAttribute('aria-pressed', b.dataset.view === v.id ? 'true' : 'false'); } }, v.name));
  return row;
}
