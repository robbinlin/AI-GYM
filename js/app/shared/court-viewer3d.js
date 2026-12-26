// 場地型運動的 3D 球場重播（平台共用模組；複製自 js/app/badminton-viewer3d.js，球場與重播資料改成參數，見 docs/PLATFORM.md「D.0 實作紀錄」）。
// 羽球繼續用自己的檔案。畫出球場（線、半場底色、額外著色的區域，例如匹克球的非截擊區）、球網、球員、球與尾跡、落點。
// 座標換算只在這裡：x 右、y 往對方、z 向上（公尺）→ three.x = x、three.y = z、three.z = −y。
// 沒有 WebGL 時 createCourtViewer 回傳 null，改用同一份資料畫的俯視 2D 動畫（createCourt2d），兩者介面相同。
//
// opts.court（必要）：{ halfLen, halfW, netCenter（網中央高）, netPost（網柱高）, netDepth（網子上下的寬度，預設 0.76）,
//   lines: [[x0, y0, x1, y1, kind]]（kind：'b' 一律畫、'd' 雙打用、's' 單打用）, fills: [{ x0, y0, x1, y1, color, opacity }]（額外著色的區域）}
// opts.sample(replay, t) → { t, players: [{ id, x, y }], ball: { x, y, z } | null, shotNo }（重播在時刻 t 的狀態；各運動自己給）
// opts.ballOn(shot, t) → { x, y, z }（一拍的球在時刻 t 的位置；畫球路與尾跡用）
// opts.colors：{ 球員 id: 0xRRGGBB }；opts.names：{ 球員 id: 名稱 }（視角的名稱見匯出的 PRESETS）
// replay（setReplay 的參數）：{ ok, duration, players: [{ id, team: 'Us'|'Opp' }], shots: [{ no, t0, t1, hitter, end?, to? }], court: { singles } }
// 和羽球原檔的差別：COURT／courtLines 改成 opts.court；sampleReplay／ballOnSegment 改成 opts.sample／opts.ballOn；顏色與名稱由呼叫端給；
// 樣式改成行內樣式（類別 cv3d-*，不另外加 CSS）。
import * as THREE from '../../../vendor/three/three.module.min.js';
import { h } from './dom.js';

const T = (x, y, z) => new THREE.Vector3(x, z, -y);
export const PRESETS = { us: '我方後場', side: '側面', top: '俯視', opp: '對方後場' };
const TRAIL_SEC = 0.35, TRAIL_N = 24, PATH_N = 40, HIT_GLOW = 0.28;
const LABEL_STYLE = { position: 'absolute', left: '0', top: '0', padding: '1px 6px', borderRadius: '6px', border: '2px solid', background: 'rgba(8,16,23,0.85)', color: 'var(--text, #DCE8EE)', font: '600 12px var(--font-mono, monospace)', whiteSpace: 'nowrap', pointerEvents: 'none' };
const hexCss = (n) => `#${(n >>> 0).toString(16).padStart(6, '0').slice(-6)}`;

/** 檢查並補齊球場參數。 */
export function courtOf(court) {
  if (!court || !(court.halfLen > 0) || !(court.halfW > 0)) throw new Error('需要球場參數：court = { halfLen, halfW, netCenter, netPost, lines }');
  return { netCenter: 0.9, netPost: 0.95, netDepth: 0.76, lines: [], fills: [], ...court };
}
const needFns = (opts) => { if (typeof opts.sample !== 'function' || typeof opts.ballOn !== 'function') throw new Error('需要 opts.sample(replay, t) 與 opts.ballOn(shot, t)'); };

/**
 * host：放畫面的元素（要有大小，position 不是 static）。opts：見檔頭；另外 onPreset(name)。
 * 回傳 { setReplay, setTime, setPreset, setShowAll, resize, render, dispose, info, snapshot, kind:'3d' }；沒有 WebGL 時回傳 null。
 */
export function createCourtViewer(host, opts = {}) {
  const C = courtOf(opts.court);
  needFns(opts);
  const sampleReplay = opts.sample, ballOnSegment = opts.ballOn;
  const courtLines = () => C.lines;
  const PLAYER_HEX = opts.colors || {};
  const PLAYER_COLOR = Object.fromEntries(Object.entries(PLAYER_HEX).map(([k, v]) => [k, typeof v === 'number' ? hexCss(v) : v]));
  let renderer;
  try {
    const test = document.createElement('canvas');
    if (!(test.getContext('webgl2') || test.getContext('webgl'))) return null;
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  } catch { return null; }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x070d13, 1);
  const dom = renderer.domElement;
  dom.className = 'cv3d-canvas'; dom.style.touchAction = 'none'; dom.style.display = 'block'; dom.style.width = '100%'; dom.style.height = '100%';
  dom.setAttribute('role', 'img'); dom.setAttribute('aria-label', '3D 重播：拖曳旋轉、兩指或滾輪縮放');
  host.prepend(dom);
  const labels = h('div', { class: 'cv3d-labels', 'aria-hidden': 'true', style: { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden' } });
  host.append(labels);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
  scene.add(new THREE.HemisphereLight(0xdce8ee, 0x0b1620, 1.15));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3); sun.position.set(-5, 12, 6); scene.add(sun);
  const owned = [];
  const own = (x) => { owned.push(x); return x; };
  const flat = (color, opacity = 1) => own(new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity >= 1 }));
  const plane = (w, l, mat, x, y, z = 0) => { const m = new THREE.Mesh(own(new THREE.PlaneGeometry(w, l)), mat); m.rotation.x = -Math.PI / 2; m.position.copy(T(x, y, z)); scene.add(m); return m; };

  // ---------- 球場 ----------
  const L = C.halfLen, WD = 2 * C.halfW;
  plane(WD + 6, 2 * L + 6, flat(0x0b1a24), 0, 0, -0.003);
  plane(WD, L, flat(0x1d3b33), 0, -L / 2, 0);      // 我方半場
  plane(WD, L, flat(0x1a3540), 0, L / 2, 0);       // 對方半場
  for (const f of C.fills) plane(Math.abs(f.x1 - f.x0), Math.abs(f.y1 - f.y0), flat(f.color ?? 0x2a4a60, f.opacity ?? 0.6), (f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, 0.001);
  const lineOn = flat(0xeef4f6), lineOff = flat(0x6f8793, 0.55);
  const lineMeshes = [];
  for (const [x0, y0, x1, y1, k] of courtLines()) {
    const len = Math.hypot(x1 - x0, y1 - y0), lw = 0.04;
    const m = plane(x0 === x1 ? lw : len, x0 === x1 ? len : lw, lineOn, (x0 + x1) / 2, (y0 + y1) / 2, 0.002 + (k === 's' ? 0.001 : 0));
    lineMeshes.push({ m, k });
  }
  // 球網：網頂 netCenter（中央）～netPost（柱邊），網深 netDepth
  const ND = Math.min(C.netDepth, C.netCenter);
  const net = new THREE.Mesh(own(new THREE.PlaneGeometry(WD, ND)), flat(0xa9bcc6, 0.22));
  net.position.copy(T(0, 0, C.netCenter - ND / 2)); scene.add(net);
  const tape = new THREE.Mesh(own(new THREE.BoxGeometry(WD, 0.04, 0.02)), own(new THREE.MeshBasicMaterial({ color: 0xffffff })));
  tape.position.copy(T(0, 0, C.netCenter - 0.02)); scene.add(tape);
  const postMat = own(new THREE.MeshLambertMaterial({ color: 0x9fb2bd }));
  for (const x of [-WD / 2, WD / 2]) { const p = new THREE.Mesh(own(new THREE.CylinderGeometry(0.03, 0.03, C.netPost, 10)), postMat); p.position.copy(T(x, 0, C.netPost / 2)); scene.add(p); }

  // ---------- 球員 ----------
  const geo = {
    body: own(new THREE.CylinderGeometry(0.2, 0.17, 0.8, 14)), legs: own(new THREE.CylinderGeometry(0.14, 0.1, 0.78, 12)),
    head: own(new THREE.SphereGeometry(0.12, 14, 10)), ring: own(new THREE.RingGeometry(0.38, 0.5, 32)),
  };
  const legMat = own(new THREE.MeshLambertMaterial({ color: 0x2a3d4c })), skinMat = own(new THREE.MeshLambertMaterial({ color: 0xc9b8a8 }));
  const ringMat = own(new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.95 }));
  const playersGroup = new THREE.Group(); scene.add(playersGroup);
  let figs = [];

  // ---------- 羽球、尾跡、落點、整個回合的球路 ----------
  const shuttle = new THREE.Group();
  const cork = new THREE.Mesh(own(new THREE.SphereGeometry(0.07, 12, 10)), own(new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x555555 })));
  const skirt = new THREE.Mesh(own(new THREE.ConeGeometry(0.1, 0.16, 14, 1, true)), own(new THREE.MeshLambertMaterial({ color: 0xf3f3ea, emissive: 0x333333, side: THREE.DoubleSide })));
  skirt.position.y = 0.1; shuttle.add(cork, skirt);
  const shadow = new THREE.Mesh(own(new THREE.CircleGeometry(0.1, 18)), flat(0x000000, 0.45)); shadow.rotation.x = -Math.PI / 2;
  scene.add(shuttle, shadow);
  const trailPos = new Float32Array(TRAIL_N * 3);
  const trailGeo = own(new THREE.BufferGeometry()); trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
  const trail = new THREE.Line(trailGeo, own(new THREE.LineBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.85 }))); trail.frustumCulled = false; scene.add(trail);
  const dataGroup = new THREE.Group(); scene.add(dataGroup);
  let dataOwned = [], paths = [], marks = [];
  const pathMat = own(new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.28 }));
  const markIn = flat(0x7be0a8, 0.95), markOut = flat(0xff4d6d, 0.95);

  let rp = null, tNow = 0, preset = 'us', showAll = false, frames = 0;

  function clearData() {
    for (const f of figs) { playersGroup.remove(f.g); f.label.remove(); }
    for (const o of [...dataGroup.children]) dataGroup.remove(o);
    for (const d of dataOwned) d.dispose();
    figs = []; paths = []; marks = []; dataOwned = [];
  }
  function setReplay(replay) {
    clearData();
    rp = replay;
    const singles = !!replay?.court?.singles;
    for (const { m, k } of lineMeshes) m.material = (k === 'b' || (k === 'd') !== singles) ? lineOn : lineOff;
    if (!replay?.ok) { render(); return; }
    for (const p of replay.players) {
      const g = new THREE.Group();
      const mat = new THREE.MeshLambertMaterial({ color: PLAYER_HEX[p.id] ?? 0xcccccc, emissive: 0x000000 }); dataOwned.push(mat);
      const legs = new THREE.Mesh(geo.legs, legMat); legs.position.y = 0.39;
      const body = new THREE.Mesh(geo.body, mat); body.position.y = 1.18;
      const head = new THREE.Mesh(geo.head, skinMat); head.position.y = 1.7;
      const ring = new THREE.Mesh(geo.ring, ringMat); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.012; ring.visible = false;
      g.add(legs, body, head, ring); playersGroup.add(g);
      const label = h('span', { class: `cv3d-label ${p.team === 'Us' ? 'us' : 'opp'}`, style: { ...LABEL_STYLE, borderColor: PLAYER_COLOR[p.id] || '#ccc' } }, opts.names?.[p.id] || p.id);
      labels.append(label);
      figs.push({ p, g, mat, ring, label });
    }
    for (const s of replay.shots) {
      const pos = new Float32Array((PATH_N + 1) * 3);
      for (let j = 0; j <= PATH_N; j++) { const b = ballOnSegment(s, s.t0 + (s.t1 - s.t0) * j / PATH_N), v = T(b.x, b.y, b.z); pos[j * 3] = v.x; pos[j * 3 + 1] = v.y; pos[j * 3 + 2] = v.z; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); dataOwned.push(g);
      const line = new THREE.Line(g, pathMat); line.frustumCulled = false; line.visible = showAll; dataGroup.add(line); paths.push(line);
      if (s.end === 'in' || s.end === 'out') {
        const ringG = new THREE.RingGeometry(0.16, 0.26, 28); dataOwned.push(ringG);
        const mk = new THREE.Mesh(ringG, s.end === 'in' ? markIn : markOut); mk.rotation.x = -Math.PI / 2; mk.position.copy(T(s.to.x, s.to.y, 0.01)); mk.visible = false;
        dataGroup.add(mk); marks.push({ s, mk });
      }
    }
    setTime(0);
  }

  // ---------- 視角 ----------
  const orbit = { az: -Math.PI / 2, el: 0.5, dist: 17, target: new THREE.Vector3(0, 0.8, 0) };
  function applyOrbit() {
    const { az, el, dist, target } = orbit;
    camera.up.set(0, 1, 0);
    camera.position.set(target.x + dist * Math.cos(el) * Math.cos(az), target.y + dist * Math.sin(el), target.z + dist * Math.cos(el) * Math.sin(az));
    camera.lookAt(target);
  }
  // 要放進畫面的點：球場四角（地面與 1.8 m 高，含一點外圍）、網柱頂
  const FIT_PTS = [];
  for (const x of [-WD / 2 - 0.3, WD / 2 + 0.3]) for (const y of [-L - 0.4, L + 0.4]) for (const z of [0, 1.8]) FIT_PTS.push(T(x, y, z));
  /**
   * 依畫布比例擺鏡頭：從 target 沿著水平方向 dir（核心座標）、仰角 elev 度往後退，
   * 找最小的距離使所有 FIT_PTS 都落在畫面內（留 4% 邊），球場就會撐滿受限的那一邊（直式畫面是寬度）。
   */
  const ndc = new THREE.Vector3();
  function fitCamera(dir, elev, target, fov) {
    const e = elev * Math.PI / 180, n = Math.hypot(dir.x, dir.y);
    const off = T(dir.x / n * Math.cos(e), dir.y / n * Math.cos(e), Math.sin(e));
    camera.fov = fov; camera.updateProjectionMatrix();
    const fits = (d) => {
      camera.position.copy(target).addScaledVector(off, d); camera.lookAt(target); camera.updateMatrixWorld();
      return FIT_PTS.every(p => { ndc.copy(p).project(camera); return ndc.z < 1 && Math.abs(ndc.x) <= 0.96 && Math.abs(ndc.y) <= 0.96; });
    };
    let lo = 2, hi = 120;
    for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (fits(m)) hi = m; else lo = m; }
    fits(hi);
    // 回傳球場（四個角）在畫面上佔的寬度比例
    const xs = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => ndc.copy(T(a * WD / 2, b * L, 0)).project(camera).x);
    return (Math.max(...xs) - Math.min(...xs)) / 2;
  }
  /** 從偏好的仰角往下試（最低 12°），取第一個讓球場寬度佔畫面 72% 以上的；寬螢幕從底線後方看時仰角要低一點才撐得滿。 */
  function fitWide(dir, elevMax, target, fov) {
    for (let e = elevMax; e > 12; e -= 2) if (fitCamera(dir, e, target, fov) >= 0.72) return;
    fitCamera(dir, 12, target, fov);
  }
  function applyPreset() {
    const w = host.clientWidth || 1, hh = host.clientHeight || 1, aspect = w / hh;
    camera.aspect = aspect; camera.up.set(0, 1, 0);
    const narrow = aspect < 0.9;
    if (preset === 'orbit') { camera.fov = 42; applyOrbit(); }
    else if (preset === 'us' || preset === 'opp') {
      // 從底線後方看：方位角固定，距離依畫布比例算到球場剛好放滿（直式畫面鏡頭仰角高一點，球場才不會只剩一條）
      const s = preset === 'us' ? -1 : 1;
      fitWide({ x: 0, y: s }, narrow ? 40 : 26, T(0, 0, 0.3), narrow ? 50 : 42);
    } else if (preset === 'side') {
      fitWide({ x: -1, y: 0 }, narrow ? 42 : 30, T(0, 0, 0.3), 42);
    } else if (preset === 'top') {
      // 直式畫面：我方在下方（和標記用的球場圖一致）；橫式畫面：轉 90 度，我方在左、對方在右，長邊撐滿寬度
      const land = aspect >= 1;
      if (land) camera.up.set(-1, 0, 0); else camera.up.set(0, 0, -1);
      const fov = 40, spanV = land ? WD + 0.8 : 2 * L + 0.6, spanU = land ? 2 * L + 0.6 : WD + 0.8;
      const d = Math.max(spanV / 2, spanU / 2 / aspect) / Math.tan(fov * Math.PI / 360);
      camera.position.set(0, d, 0.0001); camera.lookAt(0, 0, 0); camera.fov = fov;
    }
    camera.updateProjectionMatrix();
  }
  function setPreset(p) { preset = PRESETS[p] || p === 'orbit' ? p : 'us'; applyPreset(); render(); opts.onPreset?.(preset); }
  function toOrbit() {
    const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
    const pos = camera.position.clone();
    let target = new THREE.Vector3(0, 0.8, 0);
    if (dir.y < -0.05) { const s = (0.8 - pos.y) / dir.y; if (s > 0 && s < 80) target = pos.clone().addScaledVector(dir, s); }
    const off = pos.clone().sub(target), dist = off.length();
    orbit.target.copy(target); orbit.dist = Math.max(3, Math.min(45, dist));
    orbit.el = Math.asin(Math.max(-0.2, Math.min(1.55, off.y / dist))); orbit.az = Math.atan2(off.z, off.x);
    preset = 'orbit'; opts.onPreset?.(preset);
  }

  // ---------- 每一格 ----------
  function setTime(t) {
    tNow = t;
    if (!rp?.ok) { shuttle.visible = shadow.visible = trail.visible = false; render(); return; }
    const s = sampleReplay(rp, t);
    const pos = Object.fromEntries(s.players.map(p => [p.id, p]));
    const cur = rp.shots.find(x => x.no === s.shotNo);
    for (const f of figs) {
      const q = pos[f.p.id]; if (!q) continue;
      f.g.position.copy(T(q.x, q.y, 0));
      // 擊球的那一位：擊球瞬間前後亮起來，腳下有白圈
      const glow = cur && cur.hitter === f.p.id && Math.abs(s.t - cur.t0) < HIT_GLOW;
      f.ring.visible = !!(cur && cur.hitter === f.p.id && s.t <= cur.t1);
      f.mat.emissive.setHex(glow ? 0x664422 : 0x000000);
    }
    const b = s.ball;
    shuttle.visible = shadow.visible = !!b;
    if (b) {
      shuttle.position.copy(T(b.x, b.y, b.z));
      // 羽球頭朝飛行方向（看下一小段時間的位置）
      const b2 = sampleReplay(rp, Math.min(rp.duration, t + 0.03)).ball;
      if (b2) { const d = T(b2.x, b2.y, b2.z).sub(shuttle.position); if (d.lengthSq() > 1e-8) shuttle.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), d.normalize()); }
      shadow.position.copy(T(b.x, b.y, 0.006));
    }
    // 尾跡：同一拍內、最近 TRAIL_SEC 秒
    if (cur && b && s.t <= cur.t1) {
      const t0 = Math.max(cur.t0, s.t - TRAIL_SEC);
      for (let j = 0; j < TRAIL_N; j++) { const q = ballOnSegment(cur, t0 + (s.t - t0) * j / (TRAIL_N - 1)), v = T(q.x, q.y, q.z); trailPos[j * 3] = v.x; trailPos[j * 3 + 1] = v.y; trailPos[j * 3 + 2] = v.z; }
      trailGeo.attributes.position.needsUpdate = true; trail.visible = true;
    } else trail.visible = false;
    for (const m of marks) m.mk.visible = s.t >= m.s.t1 - 1e-6;
    render();
  }
  function setShowAll(v) { showAll = !!v; for (const p of paths) p.visible = showAll; render(); }

  // ---------- 名稱標籤 ----------
  const v3 = new THREE.Vector3();
  function layoutLabels() {
    const w = host.clientWidth, hh = host.clientHeight;
    for (const f of figs) {
      v3.copy(f.g.position); v3.y += 2.0; v3.project(camera);
      const hide = v3.z > 1 || Math.abs(v3.x) > 1.05 || Math.abs(v3.y) > 1.05;
      f.label.hidden = hide;
      if (!hide) f.label.style.transform = `translate(${((v3.x + 1) / 2 * w).toFixed(1)}px, ${((1 - v3.y) / 2 * hh).toFixed(1)}px) translate(-50%, -100%)`;
    }
  }
  function render() { renderer.render(scene, camera); frames++; layoutLabels(); }
  function resize() { const w = host.clientWidth, hh = host.clientHeight; if (!w || !hh) return; renderer.setSize(w, hh, false); applyPreset(); render(); }

  // ---------- 拖曳旋轉、縮放 ----------
  const pts = new Map(); let pinch = 0;
  dom.addEventListener('pointerdown', (e) => { dom.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); });
  dom.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId), dx = e.clientX - p[0], dy = e.clientY - p[1];
    if (Math.abs(dx) + Math.abs(dy) < 1) return;
    if (preset !== 'orbit') toOrbit();
    if (pts.size === 1) { orbit.az += dx * 0.008; orbit.el = Math.max(0.05, Math.min(1.53, orbit.el + dy * 0.006)); }
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) orbit.dist = Math.max(3, Math.min(45, orbit.dist * pinch / d)); pinch = d; }
    applyPreset(); render();
  });
  const up = (e) => { pts.delete(e.pointerId); pinch = 0; };
  dom.addEventListener('pointerup', up); dom.addEventListener('pointercancel', up);
  dom.addEventListener('wheel', (e) => { e.preventDefault(); if (preset !== 'orbit') toOrbit(); orbit.dist = Math.max(3, Math.min(45, orbit.dist * (1 + e.deltaY * 0.001))); applyPreset(); render(); }, { passive: false });
  const ro = new ResizeObserver(resize); ro.observe(host);
  resize();

  return {
    kind: '3d', setReplay, setTime, setPreset, setShowAll, resize, render,
    get preset() { return preset; },
    info() { return { kind: '3d', frames, preset, players: figs.length, paths: paths.length, pathsVisible: paths.filter(p => p.visible).length, ball: shuttle.visible, t: tNow }; },
    /** 測試用：重畫並讀出畫面（不需要 preserveDrawingBuffer）。 */
    snapshot() { render(); return dom.toDataURL('image/png'); },
    /** 測試用：核心座標的點投影到畫布像素。 */
    projectToCanvas(x, y, z) { const p = T(x, y, z).project(camera); return [(p.x + 1) / 2 * host.clientWidth, (1 - p.y) / 2 * host.clientHeight]; },
    dispose() {
      ro.disconnect(); clearData();
      for (const o of owned) o.dispose?.();
      renderer.dispose(); renderer.forceContextLoss?.();
      dom.remove(); labels.remove();
    },
  };
}

/**
 * 沒有 WebGL 時的後備：俯視的 2D 球場動畫（我方在下），用同一份 opts.sample。介面和 createCourtViewer 相同。
 */
export function createCourt2d(host, opts = {}) {
  const C = courtOf(opts.court);
  needFns(opts);
  const sampleReplay = opts.sample, ballOnSegment = opts.ballOn;
  const courtLines = () => C.lines;
  const PLAYER_COLOR = Object.fromEntries(Object.entries(opts.colors || {}).map(([k, v]) => [k, typeof v === 'number' ? hexCss(v) : v]));
  const cv = h('canvas', { class: 'cv3d-canvas cv3d-2d', role: 'img', 'aria-label': '俯視的 2D 重播', style: { display: 'block', width: '100%', height: '100%' } });
  host.prepend(cv);
  const g = cv.getContext('2d');
  let rp = null, tNow = 0, showAll = false, frames = 0, W = 0, H = 0, k = 1, ox = 0, oy = 0;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  // 核心座標 → 畫布：我方（y < 0）在下
  const P = (x, y) => [ox + x * k, oy - y * k];
  function resize() {
    const r = host.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px';
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    k = Math.min((W - 24) / (2 * C.halfW + 1.5), (H - 24) / (2 * C.halfLen + 1.5)); ox = W / 2; oy = H / 2;
    draw();
  }
  function line(x0, y0, x1, y1) { const a = P(x0, y0), b = P(x1, y1); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
  function draw() {
    frames++;
    g.fillStyle = '#070d13'; g.fillRect(0, 0, W, H);
    const L = C.halfLen, wd = C.halfW;
    let a = P(-wd, -L), b = P(wd, 0); g.fillStyle = '#1d3b33'; g.fillRect(a[0], b[1], b[0] - a[0], a[1] - b[1]);
    a = P(-wd, 0); b = P(wd, L); g.fillStyle = '#1a3540'; g.fillRect(a[0], b[1], b[0] - a[0], a[1] - b[1]);
    for (const f of C.fills) { const p0 = P(Math.min(f.x0, f.x1), Math.max(f.y0, f.y1)), p1 = P(Math.max(f.x0, f.x1), Math.min(f.y0, f.y1)); g.globalAlpha = f.opacity ?? 0.6; g.fillStyle = typeof f.color === 'number' ? hexCss(f.color) : (f.color || '#2a4a60'); g.fillRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]); g.globalAlpha = 1; }
    const singles = !!rp?.court?.singles;
    for (const [x0, y0, x1, y1, kk] of courtLines()) { g.strokeStyle = kk === 'b' || (kk === 'd') !== singles ? '#eef4f6' : 'rgba(111,135,147,0.6)'; g.lineWidth = 1.5; line(x0, y0, x1, y1); }
    g.strokeStyle = '#ffffff'; g.lineWidth = 3; line(-wd - 0.2, 0, wd + 0.2, 0);
    if (!rp?.ok) return;
    const s = sampleReplay(rp, tNow);
    if (showAll) {
      g.strokeStyle = 'rgba(255,209,102,0.35)'; g.lineWidth = 1.5;
      for (const seg of rp.shots) { g.beginPath(); for (let j = 0; j <= PATH_N; j++) { const q = ballOnSegment(seg, seg.t0 + (seg.t1 - seg.t0) * j / PATH_N), p = P(q.x, q.y); j ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); } g.stroke(); }
    }
    for (const seg of rp.shots) if ((seg.end === 'in' || seg.end === 'out') && s.t >= seg.t1 - 1e-6) { const p = P(seg.to.x, seg.to.y); g.strokeStyle = seg.end === 'in' ? '#7be0a8' : '#ff4d6d'; g.lineWidth = 3; g.beginPath(); g.arc(p[0], p[1], 0.22 * k, 0, Math.PI * 2); g.stroke(); }
    const cur = rp.shots.find(x => x.no === s.shotNo);
    for (const p of s.players) {
      const q = P(p.x, p.y), hit = cur && cur.hitter === p.id && s.t <= cur.t1;
      g.fillStyle = PLAYER_COLOR[p.id] || '#ccc'; g.beginPath(); g.arc(q[0], q[1], 0.28 * k, 0, Math.PI * 2); g.fill();
      if (hit) { g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(q[0], q[1], 0.42 * k, 0, Math.PI * 2); g.stroke(); }
      g.fillStyle = '#081017'; g.font = `600 ${Math.max(10, 0.3 * k)}px ${css('--font-mono') || 'monospace'}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(p.id.split('_')[1], q[0], q[1]);
    }
    if (cur && s.ball && s.t <= cur.t1) {
      g.strokeStyle = 'rgba(255,224,138,0.85)'; g.lineWidth = 2; g.beginPath();
      const t0 = Math.max(cur.t0, s.t - TRAIL_SEC);
      for (let j = 0; j < TRAIL_N; j++) { const q = ballOnSegment(cur, t0 + (s.t - t0) * j / (TRAIL_N - 1)), p = P(q.x, q.y); j ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); }
      g.stroke();
    }
    if (s.ball) {
      const q = P(s.ball.x, s.ball.y);
      g.fillStyle = 'rgba(0,0,0,0.5)'; g.beginPath(); g.arc(q[0], q[1], 0.1 * k, 0, Math.PI * 2); g.fill();
      // 高度用大小表示（俯視看不到高度）
      const r = (0.1 + Math.min(1, s.ball.z / 6) * 0.12) * k;
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(q[0], q[1] - s.ball.z * 0.06 * k, r, 0, Math.PI * 2); g.fill();
    }
  }
  const ro = new ResizeObserver(resize); ro.observe(host);
  resize();
  return {
    kind: '2d',
    setReplay(r) { rp = r; tNow = 0; draw(); },
    setTime(t) { tNow = t; draw(); },
    setPreset() { opts.onPreset?.('top'); draw(); },
    setShowAll(v) { showAll = !!v; draw(); },
    resize, render: draw, get preset() { return 'top'; },
    info() { return { kind: '2d', frames, preset: 'top', players: rp?.players?.length || 0, paths: rp?.shots?.length || 0, pathsVisible: showAll ? rp?.shots?.length || 0 : 0, ball: !!(rp?.ok && sampleReplay(rp, tNow).ball), t: tNow }; },
    snapshot() { draw(); return cv.toDataURL('image/png'); },
    dispose() { ro.disconnect(); cv.remove(); },
  };
}
