// 網球的 3D 視窗：半透明發光人形（球員＝珊瑚橘、矯正版＝青色）、球拍、手腕軌跡、
// 出問題的部位變紅、擊球瞬間的角度弧線與不互相重疊的標註框。
// 單一鏡頭推出來的 3D 有誤差，球拍位置是用前臂與手掌方向推估的。
import * as THREE from '../../vendor/three/three.module.min.js';
import { J, sides } from '../sports/tennis/series.js';
import { METRIC, fmtNum } from '../sports/tennis/metrics.js';
import { SPACE_GOAL, CLS_NAME, CONF_NAME } from '../sports/tennis/spacing.js';

const C = { you: 0xff7a59, fix: 0x5fe3f0, bad: 0xff4d6d, warn: 0xffc857, line: 0x1d3243, grid: 0x16293a };
const UP = new THREE.Vector3(0, 1, 0);
const VS = 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }';
const FS = 'uniform vec3 uColor; uniform float uBase; uniform float uRim; uniform float uAlpha; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0); gl_FragColor = vec4(uColor, (uBase + uRim * f) * uAlpha); }';
const glowMat = (color) => new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(color) }, uBase: { value: 0.07 }, uRim: { value: 0.72 }, uAlpha: { value: 1 } },
  vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});
// 哪個問題讓哪個部位變紅、在這一拍的哪一段時間（距離擊球的格數）
export const PART_WINDOW = { turn: ['torso', -30, -2], knee: ['legs', -26, 3], lean: ['torso', -8, 6], offPrep: ['offArm', -28, -5], offImpact: ['offArm', -5, 8], finish: ['hitArm', 1, 18] };
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [29, 31], [30, 32]];
const DOTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

function makeFigure(color, hand) {
  const g = new THREE.Group();
  const { hit, off } = sides(hand);
  const mats = { torso: glowMat(color), legs: glowMat(color), hitArm: glowMat(color), offArm: glowMat(color), head: glowMat(color) };
  const base = new THREE.Color(color), red = new THREE.Color(C.bad);
  const sph = new THREE.SphereGeometry(1, 16, 12);
  const limbs = [], balls = [];
  const limb = (a, b, ra, rb, part) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(rb, ra, 1, 14, 1, true), mats[part]); g.add(m); limbs.push({ a, b, m }); };
  const ball = (j, r, part) => { const m = new THREE.Mesh(sph, mats[part]); m.scale.setScalar(r); g.add(m); balls.push({ j, m }); };
  for (const [s, part] of [[hit, 'hitArm'], [off, 'offArm']]) { limb(s.sh, s.el, 0.05, 0.042, part); limb(s.el, s.wr, 0.042, 0.034, part); ball(s.sh, 0.055, part); ball(s.el, 0.044, part); ball(s.wr, 0.036, part); }
  for (const [h, k, a, heel, toe] of [[J.lHip, J.lKnee, J.lAnk, J.lHeel, J.lToe], [J.rHip, J.rKnee, J.rAnk, J.rHeel, J.rToe]]) {
    limb(h, k, 0.08, 0.06, 'legs'); limb(k, a, 0.056, 0.04, 'legs'); limb(heel, toe, 0.04, 0.032, 'legs'); ball(k, 0.062, 'legs'); ball(a, 0.042, 'legs');
  }
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(1, 0.8, 1, 22, 1, false), mats.torso);
  const pelvis = new THREE.Mesh(sph, mats.torso), neck = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.045, 1, 12, 1, true), mats.head), head = new THREE.Mesh(sph, mats.head);
  g.add(torso, pelvis, neck, head);
  // 身體裡的細骨架線與關節光點
  const lineGeo = new THREE.BufferGeometry(); lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BONES.length * 6), 3));
  const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 }));
  const dotGeo = new THREE.BufferGeometry(); dotGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DOTS.length * 3), 3));
  const dots = new THREE.Points(dotGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.035, transparent: true, opacity: 0.9, sizeAttenuation: true }));
  g.add(lines, dots);
  // 球拍：握把＋橢圓拍框＋幾條拍線
  const racket = new THREE.Group();
  const rMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 });
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.015, 0.33, 10), rMat); handle.position.y = 0.165;
  const frame = new THREE.Mesh(new THREE.TorusGeometry(1, 0.055, 8, 40), rMat); frame.scale.set(0.125, 0.16, 0.125); frame.position.y = 0.49;
  const sp = [];
  for (const u of [-0.5, 0, 0.5]) { const hx = 0.125 * Math.sqrt(1 - u * u), hy = 0.16 * Math.sqrt(1 - u * u); sp.push(-hx, 0.49 + u * 0.16, 0, hx, 0.49 + u * 0.16, 0, u * 0.125, 0.49 - hy, 0, u * 0.125, 0.49 + hy, 0); }
  const sGeo = new THREE.BufferGeometry(); sGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  racket.add(handle, frame, new THREE.LineSegments(sGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45 })));
  g.add(racket);
  // 持拍手腕的軌跡
  const TRAIL = 22;
  const tGeo = new THREE.BufferGeometry();
  tGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
  tGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
  const trail = new THREE.Line(tGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  trail.frustumCulled = false; lines.frustumCulled = false; dots.frustumCulled = false;
  g.add(trail);

  const v = Array.from({ length: 33 }, () => new THREE.Vector3());
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), q = new THREE.Quaternion(), m4 = new THREE.Matrix4();
  const basis = (mesh, X, Y, Z) => { m4.makeBasis(X, Y, Z); mesh.quaternion.setFromRotationMatrix(m4); };
  return {
    group: g, v, mats,
    setOpacity(o) { for (const k in mats) mats[k].uniforms.uAlpha.value = o; lines.material.opacity = 0.85 * o; dots.material.opacity = 0.9 * o; rMat.opacity = 0.9 * o; },
    /** pose：33 個關節（y 朝上，已含地面位移）；hot：要變紅的部位；pulse：0–1 的閃爍強度；trailPts：手腕軌跡。 */
    update(pose, hot, pulse, trailPts) {
      for (let i = 0; i < 33; i++) v[i].set(pose[i][0], pose[i][1], pose[i][2]);
      for (const k in mats) { const on = hot && hot.has(k); mats[k].uniforms.uColor.value.copy(on ? base.clone().lerp(red, 0.75 + 0.25 * pulse) : base); mats[k].uniforms.uRim.value = on ? 0.8 + 0.5 * pulse : 0.72; }
      for (const L of limbs) {
        a.subVectors(v[L.b], v[L.a]); const len = a.length() || 1e-6;
        L.m.position.copy(v[L.a]).addScaledVector(a, 0.5); q.setFromUnitVectors(UP, a.normalize()); L.m.quaternion.copy(q); L.m.scale.set(1, len, 1);
      }
      for (const B of balls) B.m.position.copy(v[B.j]);
      const shC = a.copy(v[11]).add(v[12]).multiplyScalar(0.5).clone(), hipC = b.copy(v[23]).add(v[24]).multiplyScalar(0.5).clone();
      const Y = shC.clone().sub(hipC); const tl = Y.length() || 1e-6; Y.normalize();
      let X = v[12].clone().sub(v[11]); X.addScaledVector(Y, -X.dot(Y)); if (X.lengthSq() < 1e-8) X.set(1, 0, 0); X.normalize();
      const Z = X.clone().cross(Y);
      torso.position.copy(hipC).addScaledVector(Y, tl * 0.52); basis(torso, X, Y, Z); torso.scale.set(0.185, tl * 1.02, 0.105);
      let HX = v[24].clone().sub(v[23]); HX.addScaledVector(Y, -HX.dot(Y)); if (HX.lengthSq() < 1e-8) HX.copy(X); HX.normalize();
      pelvis.position.copy(hipC); basis(pelvis, HX, Y, HX.clone().cross(Y)); pelvis.scale.set(0.17, 0.10, 0.115);
      const headC = v[7].clone().add(v[8]).multiplyScalar(0.5).lerp(v[0], 0.2);
      c.subVectors(headC, shC); const nl = c.length() || 1e-6;
      neck.position.copy(shC).addScaledVector(c, 0.5); q.setFromUnitVectors(UP, c.clone().normalize()); neck.quaternion.copy(q); neck.scale.set(1, nl, 1);
      head.position.copy(headC); head.scale.setScalar(0.1);
      const lp = lineGeo.attributes.position.array;
      BONES.forEach(([i, j], k) => { lp[k * 6] = v[i].x; lp[k * 6 + 1] = v[i].y; lp[k * 6 + 2] = v[i].z; lp[k * 6 + 3] = v[j].x; lp[k * 6 + 4] = v[j].y; lp[k * 6 + 5] = v[j].z; });
      lineGeo.attributes.position.needsUpdate = true;
      const dp = dotGeo.attributes.position.array;
      DOTS.forEach((j, k) => { dp[k * 3] = v[j].x; dp[k * 3 + 1] = v[j].y; dp[k * 3 + 2] = v[j].z; });
      dotGeo.attributes.position.needsUpdate = true;
      // 球拍方向：前臂方向 55% ＋ 手掌方向 45%
      const fore = v[hit.wr].clone().sub(v[hit.el]).normalize(), palm = v[hit.index].clone().sub(v[hit.wr]).normalize();
      const dir = fore.multiplyScalar(0.55).addScaledVector(palm, 0.45).normalize();
      let n = dir.clone().cross(UP); if (n.lengthSq() < 1e-6) n.set(1, 0, 0); n.normalize();
      const rx = dir.clone().cross(n).normalize();
      racket.position.copy(v[hit.wr]); basis(racket, rx, dir, rx.clone().cross(dir));
      const tp = tGeo.attributes.position.array, tc = tGeo.attributes.color.array;
      for (let i = 0; i < TRAIL; i++) {
        const p = trailPts[Math.min(trailPts.length - 1, i)] || pose[hit.wr], f = Math.pow(1 - i / TRAIL, 1.6);
        tp[i * 3] = p[0]; tp[i * 3 + 1] = p[1]; tp[i * 3 + 2] = p[2];
        tc[i * 3] = base.r * f; tc[i * 3 + 1] = base.g * f; tc[i * 3 + 2] = base.b * f;
      }
      tGeo.attributes.position.needsUpdate = true; tGeo.attributes.color.needsUpdate = true;
    },
  };
}

const lerpPose = (p, q, u) => p.map((a, j) => [a[0] + (q[j][0] - a[0]) * u, a[1] + (q[j][1] - a[1]) * u, a[2] + (q[j][2] - a[2]) * u]);

/**
 * host：放 3D 畫面的元素（裡面可以有 .hud-tl／.hud-tr／.hud-bl，標註框會避開它們）。
 * opts.onOrbit({ az, elv, dist })：使用者拖曳或縮放之後呼叫（前後對照讓兩個視窗一起轉）；opts.onlyKey：只為這個指標加標註框。
 * 回傳 { setStroke, setFrame, setMode, setView, setAnnot, getOrbit, setOrbit, resize, dispose, ok }；沒有 WebGL 時回傳 null。
 */
export function createTennisViewer(host, res, opts = {}) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }); } catch { return null; }
  const S = res.S, n = S.n;
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x070d13, 1);
  const dom = renderer.domElement;
  dom.className = 'tv-canvas'; dom.style.touchAction = 'none';
  host.prepend(dom);
  const overlay = document.createElement('div'); overlay.className = 'tv-annot';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'tv-leaders');
  overlay.append(svg); host.append(overlay);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x070d13, 7, 17);
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 60);
  scene.add(new THREE.GridHelper(14, 28, 0x2a4a60, C.grid));
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.65, 56), new THREE.MeshBasicMaterial({ color: C.fix, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.004; scene.add(ring);
  const court = new THREE.Group(); scene.add(court);
  const flat = (w, l, color, op) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false })); m.rotation.x = -Math.PI / 2; return m; };
  const baseline = flat(7, 0.05, 0xffffff, 0.5), sideline = flat(0.05, 7, 0xffffff, 0.35);
  baseline.position.set(0, 0.003, 0.75); sideline.position.set(2.6, 0.003, -2.4);
  const arrow = new THREE.Group();
  const shaft = flat(0.06, 0.9, C.warn, 0.85); shaft.position.set(0, 0.005, -1.15);
  const tip = new THREE.Mesh(new THREE.CircleGeometry(0.16, 3), new THREE.MeshBasicMaterial({ color: C.warn, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
  tip.rotation.x = -Math.PI / 2; tip.rotation.z = Math.PI / 2 * 3; tip.position.set(0, 0.005, -1.7);
  arrow.add(shaft, tip); court.add(baseline, sideline, arrow);

  const you = makeFigure(C.you, res.hand), fix = makeFigure(C.fix, res.hand);
  scene.add(fix.group, you.group);
  const annot3d = new THREE.Group(); scene.add(annot3d);

  // 地面：每一格腳部最低點，做 9 格平滑
  const lowRaw = new Float32Array(n), ground = new Float32Array(n);
  for (let i = 0; i < n; i++) { let m = Infinity; for (const j of [27, 28, 29, 30, 31, 32]) m = Math.min(m, S.world[i][j][1]); lowRaw[i] = m; }
  for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let k = Math.max(0, i - 4); k <= Math.min(n - 1, i + 4); k++) { s += lowRaw[k]; c++; } ground[i] = s / c; }
  const clampI = (i) => Math.max(0, Math.min(n - 1, i));
  const lift = (pose, g) => pose.map(p => [p[0], p[1] - g, p[2]]);
  function poseAt(src, f) {
    const i0 = clampI(Math.floor(f)), i1 = clampI(i0 + 1), u = Math.max(0, Math.min(1, f - i0));
    const g = ground[i0] + (ground[i1] - ground[i0]) * u;
    return lift(u > 1e-4 && i1 !== i0 ? lerpPose(src(i0), src(i1), u) : src(i0), g);
  }

  let stroke = res.strokes[0], frame = stroke ? stroke.a : 0, mode = 'overlay', annot = false, view = 'cam', tick = 0;
  let az = 0, elv = 0.12, dist = 5.2;
  const target = new THREE.Vector3(0, 0.95, 0);
  const { hit, off } = sides(res.hand);

  function setView(vw) {
    view = vw;
    const d = stroke ? stroke.dir : [0, 0, -1];
    const lat = [-d[2] * (res.hand === 'L' ? -1 : 1), 0, d[0] * (res.hand === 'L' ? -1 : 1)]; // 持拍手那一側
    elv = 0.12; dist = 5.2;
    if (vw === 'cam') az = 0;
    else if (vw === 'front') az = Math.atan2(d[0], d[2]);
    else if (vw === 'side') az = Math.atan2(lat[0], lat[2]);
    else if (vw === 'top') { az = Math.atan2(-d[0], -d[2]); elv = 1.38; dist = 6; }
    render();
  }
  function place() {
    const dd = dist * (mode === 'split' && stroke && stroke.fix.length ? 1.3 : 1); // 並排時拉遠一點，兩個人都放得進畫面
    camera.position.set(target.x + dd * Math.sin(az) * Math.cos(elv), target.y + dd * Math.sin(elv), target.z + dd * Math.cos(az) * Math.cos(elv));
    camera.lookAt(target);
  }

  // ---- 擊球瞬間的標註 ----
  const labels = [];
  const lineMat = (color, dashed) => (dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.05, gapSize: 0.04, transparent: true, opacity: 0.9 }) : new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 }));
  function addLine(pts, color, dashed) { const g = new THREE.BufferGeometry().setFromPoints(pts); const l = new THREE.Line(g, lineMat(color, dashed)); if (dashed) l.computeLineDistances(); annot3d.add(l); return l; }
  function addArc(center, d0, d1, radius, color) {
    const a0 = d0.clone().normalize(), a1 = d1.clone().normalize();
    const ang = a0.angleTo(a1); if (ang < 0.02) return;
    const axis = a0.clone().cross(a1).normalize(), pts = [], steps = 18, pos = [];
    for (let i = 0; i <= steps; i++) pts.push(center.clone().addScaledVector(a0.clone().applyAxisAngle(axis, ang * i / steps), radius));
    addLine(pts, color, false);
    for (let i = 0; i < steps; i++) pos.push(center.x, center.y, center.z, pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    annot3d.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false })));
    addLine([center, center.clone().addScaledVector(a1, radius * 1.15)], color, false);
  }
  function addRing(p, color) {
    const m = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.008, 8, 28), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 }));
    m.position.copy(p); m.userData.billboard = true; annot3d.add(m); return m;
  }
  const V = (p) => new THREE.Vector3(p[0], p[1], p[2]);
  const fmtV = (key, v) => (v == null ? '—' : METRIC[key].digits ? `${fmtNum(key, v)} ${METRIC[key].unit}` : `${Math.round(v)}${METRIC[key].unit === '°' ? '°' : ' cm'}`);
  function clearAnnot() {
    for (const o of [...annot3d.children]) { annot3d.remove(o); o.geometry?.dispose(); o.material?.dispose(); }
    for (const l of labels) l.el.remove();
    labels.length = 0; svg.textContent = '';
  }
  function addLabel(key, anchor, s) {
    if (opts.onlyKey && key !== opts.onlyKey) return;   // 前後對照：只標要比的那個指標，畫面才不會被標註框蓋住
    const m = METRIC[key], v = s.metrics[key]; if (v == null) return;
    const bad = s.flags.includes(key), cv = s.corMetrics[key];
    const el = document.createElement('div');
    el.className = 'tv-label ' + (bad ? 'bad' : 'ok');
    const t = document.createElement('span'); t.className = 'k'; t.textContent = `${m.name} · ${m.target}`;
    const val = document.createElement('span'); val.className = 'v'; val.textContent = bad && s.fix.includes(key) ? `${fmtV(key, v)} → ${fmtV(key, cv)}` : fmtV(key, v);
    el.append(t, val); overlay.append(el);
    labels.push({ el, anchor, key });
  }
  /** 自己寫內容的標註框（揮拍空間用）。 */
  function addTextLabel(key, anchor, title, value, sub, bad) {
    if (opts.onlyKey && key !== opts.onlyKey) return;
    const el = document.createElement('div');
    el.className = 'tv-label ' + (bad ? 'bad' : 'ok');
    for (const [cls, txt] of [['k', title], ['v', value], ['k', sub]]) { if (!txt) continue; const e = document.createElement('span'); e.className = cls; e.textContent = txt; el.append(e); }
    overlay.append(el);
    labels.push({ el, anchor, key });
  }
  function addQuad(a, b, c, d, color, op) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([a, b, c, a, c, d].flatMap(p => [p.x, p.y, p.z]), 3));
    annot3d.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false })));
  }
  /** 建立這一拍的標註（以擊球格的姿勢為準）。 */
  function buildAnnot() {
    clearAnnot();
    if (!annot || !stroke) return;
    const s = stroke, c = s.c;
    const P = poseAt(res.at, c), Q = poseAt(s.cor, c);
    const mid = (p, a, b) => V(p[a]).add(V(p[b])).multiplyScalar(0.5);
    // 上身前傾：垂直虛線當基準，球員黃色、矯正青色
    if (s.metrics.lean != null) {
      const hip = mid(P, 23, 24), sh = mid(P, 11, 12), shQ = mid(Q, 11, 12), hipQ = mid(Q, 23, 24);
      addLine([hip, hip.clone().add(new THREE.Vector3(0, 0.7, 0))], 0xdce8ee, true);
      addArc(hip, UP, sh.clone().sub(hip), 0.42, C.warn);
      if (s.fix.includes('lean')) addArc(hip, UP, shQ.clone().sub(hipQ), 0.32, C.fix);
      addLabel('lean', sh.clone().lerp(hip, 0.35), s);
    }
    // 膝蓋角度（比較彎的那一側）
    if (s.metrics.knee != null) {
      const ang = (p, h, k, a) => V(p[h]).sub(V(p[k])).angleTo(V(p[a]).sub(V(p[k])));
      const left = ang(P, 23, 25, 27) <= ang(P, 24, 26, 28);
      const [h, k, a] = left ? [23, 25, 27] : [24, 26, 28];
      addArc(V(P[k]), V(P[h]).sub(V(P[k])), V(P[a]).sub(V(P[k])), 0.17, s.flags.includes('knee') ? C.warn : C.you);
      if (s.fix.includes('knee')) addArc(V(Q[k]), V(Q[h]).sub(V(Q[k])), V(Q[a]).sub(V(Q[k])), 0.13, C.fix);
      addLabel('knee', V(P[k]), s);
    }
    if (s.metrics.turn != null) addLabel('turn', mid(P, 11, 12).add(new THREE.Vector3(0, 0.06, 0)), s);
    // 目標圈：矯正版在引拍中段非持拍手的位置、收拍時持拍手的位置
    s.rings = [];
    if (s.fix.includes('offPrep')) { const p = V(poseAt(s.cor, c - 14)[off.wr]); s.rings.push({ ring: addRing(p, C.fix), joint: off.wr, line: addLine([p, V(P[off.wr])], C.fix, true), p }); addLabel('offPrep', p, s); }
    if (s.fix.includes('finish')) { const p = V(poseAt(s.cor, c + 10)[hit.wr]); s.rings.push({ ring: addRing(p, C.fix), joint: hit.wr, line: addLine([p, V(P[hit.wr])], C.fix, true), p }); addLabel('finish', p, s); }
    else if (s.metrics.finish != null && !s.flags.includes('finish')) addLabel('finish', V(P[hit.wr]), s);
    if (s.metrics.offImpact != null) addLabel('offImpact', V(P[off.wr]), s);
    // 揮拍空間：地面上從軀幹中心到手腕的橫向線段、建議範圍的色帶
    if (s.sp && s.metrics.space != null && Number.isFinite(res.T)) {
      const T = res.T, f = s.sp.dir, C0 = mid(P, 11, 12).add(mid(P, 23, 24)).multiplyScalar(0.5), W = V(P[hit.wr]);
      const F = new THREE.Vector3(f[0], 0, f[2]).normalize(), L = new THREE.Vector3(f[2], 0, -f[0]).normalize();
      const dx = W.x - C0.x, dz = W.z - C0.z, side = dx * L.x + dz * L.z, along = dx * F.x + dz * F.z;
      if (side < 0) L.multiplyScalar(-1);
      const y0 = 0.006, base = new THREE.Vector3(C0.x, y0, C0.z).addScaledVector(F, along);
      const at = (k, w) => base.clone().addScaledVector(L, k * T).addScaledVector(F, w);
      addQuad(at(SPACE_GOAL[0], -0.14), at(SPACE_GOAL[1], -0.14), at(SPACE_GOAL[1], 0.14), at(SPACE_GOAL[0], 0.14), C.fix, 0.3);
      addLine([at(SPACE_GOAL[0], -0.14), at(SPACE_GOAL[0], 0.14)], C.fix, false); addLine([at(SPACE_GOAL[1], -0.14), at(SPACE_GOAL[1], 0.14)], C.fix, false);
      const tip = base.clone().addScaledVector(L, Math.abs(side));
      addLine([base, tip], C.warn, false);
      addLine([tip, new THREE.Vector3(W.x, W.y, W.z)], C.warn, true);
      const bad = s.flags.includes('space');
      const cls = s.sp.cls ? `・${CLS_NAME[s.sp.cls]}${s.sp.near ? '（接近門檻）' : ''}` : '';
      addTextLabel('space', new THREE.Vector3(W.x, W.y, W.z), `揮拍空間・建議範圍 ${SPACE_GOAL[0]}–${SPACE_GOAL[1]}（暫定）`, `手腕離身體 ${fmtNum('space', s.metrics.space)} 倍軀幹長・信心${CONF_NAME[s.sp.conf] || ''}${s.sp.conf === 'high' ? '' : '（僅供參考）'}${cls}`, `前後位置約 ${fmtNum('space', s.sp.frontLo)}～${fmtNum('space', s.sp.frontHi)}（受擊球格影響，僅供參考）`, bad);
    }
  }
  const toScreen = (p, w, h) => { const q = p.clone().project(camera); return { x: (q.x * 0.5 + 0.5) * w, y: (-q.y * 0.5 + 0.5) * h, behind: q.z > 1 }; };
  /** 把標註框排在人形的左右兩欄，互相不重疊，並避開畫面角落的面板。 */
  function layoutLabels(offX) {
    const w = host.clientWidth, h = host.clientHeight;
    if (!labels.length) return;
    let minX = Infinity, maxX = -Infinity;
    for (const fig of [you, fix]) { if (!fig.group.visible) continue; for (const j of DOTS.concat([0])) { const p = toScreen(fig.v[j].clone().add(fig.group.position), w, h); minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); } }
    const cx = (minX + maxX) / 2, hr = host.getBoundingClientRect();
    const zone = (sel) => { const e = host.querySelector(sel); if (!e || !e.offsetParent) return null; const r = e.getBoundingClientRect(); return { top: r.top - hr.top, bottom: r.bottom - hr.top }; };
    const tl = zone('.hud-tl'), tr = zone('.hud-tr'), bl = zone('.hud-bl'), bar = zone('.impact-bar');
    const lim = { L: [tl ? tl.bottom + 8 : 8, (bl ? bl.top : bar ? bar.top : h) - 8], R: [tr ? tr.bottom + 8 : 8, (bar ? bar.top : h) - 8] };
    const items = labels.map(l => { const a = toScreen(l.anchor.clone().add(annot3d.position), w, h); return { l, a, w: l.el.offsetWidth, h: l.el.offsetHeight, side: a.x < cx ? 'L' : 'R' }; });
    const colH = (side) => items.filter(i => i.side === side).reduce((s2, i) => s2 + i.h + 8, 0);
    // 一欄太擠：把離中線最近的移到另一欄
    for (let guard = 0; guard < items.length; guard++) {
      const over = ['L', 'R'].find(sd => colH(sd) > lim[sd][1] - lim[sd][0]);
      if (!over) break;
      const other = over === 'L' ? 'R' : 'L';
      if (colH(other) >= colH(over)) break;
      const cand = items.filter(i => i.side === over).sort((p, q) => Math.abs(p.a.x - cx) - Math.abs(q.a.x - cx))[0];
      cand.side = other;
    }
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.textContent = '';
    for (const side of ['L', 'R']) {
      const col = items.filter(i => i.side === side).sort((p, q) => p.a.y - q.a.y);
      let y = lim[side][0];
      for (const it of col) { it.y = Math.max(y, it.a.y - it.h / 2); y = it.y + it.h + 8; }
      let bottom = lim[side][1];
      for (let k = col.length - 1; k >= 0; k--) { const it = col[k]; if (it.y + it.h > bottom) it.y = bottom - it.h; bottom = it.y - 8; }
      for (const it of col) {
        const maxW = Math.min(it.w, w - 12);
        it.x = side === 'L' ? Math.max(6, Math.min(minX - 14 - maxW, w - maxW - 6)) : Math.min(w - maxW - 6, Math.max(maxX + 14, 6));
        it.l.el.style.transform = `translate(${Math.round(it.x)}px, ${Math.round(Math.max(4, it.y))}px)`;
        const ex = side === 'L' ? it.x + maxW : it.x, ey = Math.max(4, it.y) + it.h / 2, kx = ex + (it.a.x - ex) * 0.35;
        const mk = (tag, at) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) e.setAttribute(k, at[k]); svg.append(e); };
        const col2 = it.l.el.classList.contains('bad') ? '#FF4D6D' : '#7BE0A8';
        mk('polyline', { points: `${ex},${ey} ${kx},${ey} ${it.a.x},${it.a.y}`, fill: 'none', stroke: col2, 'stroke-width': 1.2, opacity: 0.85 });
        mk('circle', { cx: it.a.x, cy: it.a.y, r: 2.6, fill: col2 });
        mk('circle', { cx: it.a.x, cy: it.a.y, r: 6, fill: 'none', stroke: col2, 'stroke-width': 1, opacity: 0.6 });
      }
    }
  }

  function render() {
    if (!stroke) { renderer.render(scene, camera); return; }
    place();
    const t = frame - stroke.c;
    const P = poseAt(res.at, frame), Q = poseAt(stroke.cor, frame);
    const hot = new Set();
    for (const k of stroke.flags) { const w = PART_WINDOW[k]; if (w && t >= w[1] && t <= w[2]) hot.add(w[0]); }
    const pulse = 0.5 + 0.5 * Math.sin(tick * 0.22);
    const trail = (src) => { const out = []; for (let i = 0; i < 22; i++) out.push(poseAt(src, Math.max(stroke.a, frame - i))[hit.wr]); return out; };
    you.update(P, hot, pulse, trail(res.at));
    fix.update(Q, null, 0, trail(stroke.cor));
    const hasFix = stroke.fix.length > 0;
    you.group.visible = mode !== 'fix';
    fix.group.visible = mode === 'fix' || ((mode === 'overlay' || mode === 'split') && hasFix);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion); right.y = 0; right.normalize();
    const sep = mode === 'split' && hasFix ? 0.62 : 0;
    you.group.position.copy(right).multiplyScalar(-sep); fix.group.position.copy(right).multiplyScalar(sep);
    you.setOpacity(1); fix.setOpacity(mode === 'overlay' ? 0.85 : 1);
    ring.scale.setScalar(1 + 0.05 * Math.sin(tick * 0.06)); ring.material.opacity = 0.28 + 0.1 * Math.sin(tick * 0.06);
    court.rotation.y = Math.atan2(-stroke.dir[0], -stroke.dir[2]);
    annot3d.visible = annot; overlay.style.visibility = annot ? 'visible' : 'hidden';
    if (annot) {
      annot3d.position.copy(you.group.position);
      for (const o of annot3d.children) if (o.userData.billboard) o.quaternion.copy(camera.quaternion);
      for (const r of stroke.rings || []) { const pos = r.line.geometry.attributes.position; pos.setXYZ(1, P[r.joint][0], P[r.joint][1], P[r.joint][2]); pos.needsUpdate = true; r.line.computeLineDistances(); }
    }
    renderer.render(scene, camera);
    if (annot) layoutLabels(-sep);
  }
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.fov = w / h < 0.9 ? 44 : 36; camera.updateProjectionMatrix();
    render();
  }
  // 拖曳旋轉、滾輪或雙指縮放
  const pts = new Map(); let pinch = 0;
  dom.addEventListener('pointerdown', (e) => { dom.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); });
  dom.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId);
    if (pts.size === 1) { az -= (e.clientX - p[0]) * 0.008; elv = Math.max(-0.15, Math.min(1.45, elv + (e.clientY - p[1]) * 0.006)); }
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) dist = Math.max(2.4, Math.min(11, dist * pinch / d)); pinch = d; }
    render(); opts.onOrbit?.({ az, elv, dist });
  });
  const up = (e) => { pts.delete(e.pointerId); pinch = 0; };
  dom.addEventListener('pointerup', up); dom.addEventListener('pointercancel', up);
  dom.addEventListener('wheel', (e) => { e.preventDefault(); dist = Math.max(2.4, Math.min(11, dist * (1 + e.deltaY * 0.001))); render(); opts.onOrbit?.({ az, elv, dist }); }, { passive: false });
  const ro = new ResizeObserver(resize); ro.observe(host);
  resize();
  return {
    ok: true,
    setStroke(s) { stroke = s; buildAnnot(); setView(view); },
    setFrame(f) { frame = f; tick++; render(); },
    setMode(m) { mode = m; render(); },
    setView,
    setAnnot(on) { if (on === annot) return; annot = on; buildAnnot(); render(); },
    getOrbit: () => ({ az, elv, dist }),
    setOrbit(o) { if (!o) return; az = o.az; elv = o.elv; dist = o.dist; render(); },
    refresh() { buildAnnot(); render(); },
    resize,
    dispose() { ro.disconnect(); clearAnnot(); renderer.dispose(); try { renderer.forceContextLoss(); } catch { /* 已釋放 */ } dom.remove(); overlay.remove(); },
  };
}
