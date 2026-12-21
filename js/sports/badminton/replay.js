// 3D 重播的資料（規格 6.5）：把一個回合的逐拍標記重建成可以播放的場景資料。純函式，不碰 DOM／WebGL。
// 這是「依標記重建的示意重播」：球員位置取區域代表點、球的弧線依球種推估，不是量測到的軌跡。
// 座標：原點在球場中心的地面；x 橫向，我方面向球網時的右手邊為正；y 縱向，往對方底線為正（我方半場 y < 0）；
// z 向上。單位公尺。左右的對應和 zones.js 共用（zoneLateral），2D 球場圖與 3D 不會左右相反。
import { isDoubles, other, playersOf, partnerOf, hitterCode } from './vocab.js';
import { isZone, zoneRow, zoneLateral } from './zones.js';
import { scoreTimeline } from './rules.js';
import { deriveRally } from './derive.js';

/** 球場尺寸（公尺）。 */
export const COURT = {
  length: 13.40, halfLength: 6.70,
  widthDoubles: 6.10, widthSingles: 5.18,
  shortServiceLine: 1.98,          // 前發球線距網
  doublesLongServiceFromBack: 0.76, // 雙打後發球線距底線
  netPost: 1.55, netCenter: 1.524,
};
/** 過網時要比網頂（取柱邊 1.55，比中央高，保守）再高這麼多。 */
const NET_CLEAR = 0.08;
/** 掛網時球停在網上的高度、之後落地花的時間與落點離網的距離。 */
const NET_HIT_Z = 1.2, NET_FALL_SEC = 0.4, NET_FALL_DIST = 0.3;
const OUT_MARGIN = 0.4;            // 出界落點在線外多遠
const TAIL_SEC = 0.6;              // 最後一拍落地後停多久
const OFF_COURT = 1.0;             // 球員最多離開球場線多遠

/** 每一排的中心離網多遠：前排＝網到前發球線；中排與後排平分前發球線到底線。 */
export const ROW_DEPTH = (() => {
  const s = COURT.shortServiceLine, rest = COURT.halfLength - s;
  return [s / 2, s + rest / 4, s + rest * 3 / 4];
})();

/** 區域代表點 { x, y }（地面）。team 是那個半場的主人；單打用單打寬。 */
export function zonePoint(team, zone, singles = false) {
  if (!isZone(zone)) return null;
  const w = singles ? COURT.widthSingles : COURT.widthDoubles;
  const side = team === 'Us' ? -1 : 1;
  return { x: zoneLateral(team, zone) * w / 3, y: side * ROW_DEPTH[zoneRow(zone)] };
}

/**
 * 區域代表點的反向：位置（比賽座標）→ 那個半場主人視角的九宮格區域。排的界線：前排＝網到前發球線，
 * 中排與後排平分前發球線到底線（和 ROW_DEPTH 的中心一致）；欄三等分。站在界外（例如底線後面）時歸到最近的格；
 * 位置在另一隊的半場（離網超過 0.3 m）或離球場線超過 margin 公尺時回傳 null。自動分析（量到的位置）與移動統計共用。
 */
export function zoneAtPoint(team, x, y, singles = false, margin = 2.5) {
  const w = singles ? COURT.widthSingles : COURT.widthDoubles;
  const depth = team === 'Us' ? -y : y;      // 離網的距離（自己半場為正）
  if (!(depth > -0.3) || depth > COURT.halfLength + margin || Math.abs(x) > w / 2 + margin) return null;
  const row = depth < COURT.shortServiceLine ? 0 : depth < (ROW_DEPTH[1] + ROW_DEPTH[2]) / 2 ? 1 : 2;
  const lat = x < -w / 6 ? -1 : x > w / 6 ? 1 : 0;   // 世界座標的左右（zoneLateral 的反向）
  return row * 3 + (team === 'Us' ? lat + 1 : 1 - lat) + 1;
}

/**
 * 球種的類別，決定：預設飛行時間、擊球高度、弧線最高點、出界方向。
 * smash 殺球類（下壓直線）、drive 平抽擋（平飛）、net 網前、drop 吊球、lift 高遠與挑球、
 * clear2 平高球、serveShort 發短、serveLong 發高遠與偷後場、serveFlat 發平快、other 其他或沒填。
 */
const CATEGORY = {
  重殺: 'smash', 點殺: 'smash', 封網撲球: 'smash', 撲球: 'smash', 接發撲: 'smash', 接發殺: 'smash',
  劈吊: 'drop', 滑板: 'drop', 吊球: 'drop',
  平抽: 'drive', 平擋: 'drive', 彈後場: 'drive', 接發推: 'drive', 推球: 'drive',
  網前放網: 'net', 放網: 'net', 搓球: 'net', 勾對角: 'net', 接發放: 'net', 接殺擋網: 'net',
  高遠球: 'lift', 防守挑球: 'lift', 挑球: 'lift', 接發挑: 'lift', 接殺挑: 'lift',
  平高球: 'clear2',
  發短: 'serveShort', 發高遠: 'serveLong', 發偷後場: 'serveLong', 發平快: 'serveFlat',
};
export const categoryOf = (type) => CATEGORY[type] || 'other';

/** 預設飛行時間（秒）：缺擊球時刻時用。 */
export const FLIGHT_SEC = { smash: 0.35, drive: 0.45, net: 0.7, drop: 0.9, lift: 1.3, clear2: 1.1, serveShort: 0.8, serveLong: 1.2, serveFlat: 0.9, other: 0.6 };
/** 弧線最高點（公尺）；null＝不刻意拱起（平飛、下壓），只在需要時抬高到能過網。 */
const NET_TOP = COURT.netPost;
export const APEX_Z = { lift: 6, serveLong: 4.5, clear2: 4.5, drop: 3, net: NET_TOP + 0.3, serveShort: NET_TOP + 0.3, serveFlat: 2.6, drive: null, smash: null, other: 2.5 };

/** 擊球高度（公尺）：頭頂 2.6、平抽擋 1.5、網前 1.0、低手挑與接殺 0.5、發球 1.1。 */
const LOW_TYPES = ['防守挑球', '挑球', '接發挑', '接殺挑', '接殺擋網'];
export function hitHeight(type) {
  if (LOW_TYPES.includes(type)) return 0.5;
  const c = categoryOf(type);
  if (c === 'smash' || c === 'drop' || c === 'lift' || c === 'clear2') return ['撲球', '封網撲球', '接發撲'].includes(type) ? 2.2 : 2.6;
  if (c === 'drive') return 1.5;
  if (c === 'net') return 1.0;
  if (c.startsWith('serve')) return 1.1;
  return 1.5;
}
/** 長球類（出界時出底線），其餘出邊線。 */
const LONG_CATS = ['lift', 'serveLong', 'clear2', 'serveFlat'];
/** 缺起點也沒有上一拍落點時，該球種常見的擊球區域（擊球者自己的半場）。 */
const TYPICAL_ZONE = { smash: 8, drop: 8, lift: 5, clear2: 8, drive: 5, net: 2, other: 5 };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (u) => u * u * (3 - 2 * u);

/** 發球與接發的站位（各自的左右發球區、靠前發球線一點）。side：'右'｜'左'。 */
function servePoint(team, side, singles, receiving) {
  const w = singles ? COURT.widthSingles : COURT.widthDoubles;
  // 我方的右是 x > 0；對方面向我方，對方的右是 x < 0
  const lat = (side === '右' ? 1 : -1) * (team === 'Us' ? 1 : -1);
  const depth = COURT.shortServiceLine + (receiving ? 1.0 : 0.5);
  return { x: lat * w / 4, y: (team === 'Us' ? -1 : 1) * depth };
}

/** 讓位置不超出球場線外 OFF_COURT，也不越過球網（離網至少 0.2）。 */
function clampPos(p, team, singles) {
  const w = (singles ? COURT.widthSingles : COURT.widthDoubles) / 2 + OFF_COURT;
  const L = COURT.halfLength + OFF_COURT;
  const y = team === 'Us' ? clamp(p.y, -L, -0.2) : clamp(p.y, 0.2, L);
  return { x: clamp(p.x, -w, w), y };
}

/**
 * 一段球路的高度曲線：z(s) = z0 + (z1 − z0)·s + 4h·s(1 − s)，s 是水平進度 0–1。
 * h 由最高點（apex）決定；不刻意拱起的球種 h = 0。不管哪一種，過網（y = 0）那一刻都要高於網頂（掛網除外）。
 */
function bumpFor(z0, z1, apex) {
  if (apex == null || apex <= Math.max(z0, z1)) return 0;
  const peak = (h) => { const s = clamp(0.5 + (z1 - z0) / (8 * h), 0, 1); return z0 + (z1 - z0) * s + 4 * h * s * (1 - s); };
  let lo = 0, hi = apex * 4 + 10;
  for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (peak(m) < apex) lo = m; else hi = m; }
  return hi;
}
const zAt = (seg, s) => seg.from.z + (seg.to.z - seg.from.z) * s + 4 * seg.h * s * (1 - s);
/** 水平進度 s 對應到的過網位置（沒有跨過 y = 0 時為 null）。 */
function netCrossS(from, to) {
  if (from.y === to.y || Math.sign(from.y) === Math.sign(to.y) || to.y === 0) return null;
  return from.y / (from.y - to.y);
}

/** 時間映射：u（時間進度 0–1）→ s（路徑進度 0–1），前快後慢、單調遞增。 */
const DECEL = 1.6;
export const easeFlight = (u) => (1 - Math.exp(-DECEL * clamp(u, 0, 1))) / (1 - Math.exp(-DECEL));

/**
 * 建立一個回合的重播資料。opts：目前沒有必要參數（保留給之後的可調項）。
 * 回傳 { ok, reason?, duration, court, players:[{id,team,keys:[{t,x,y}]}], shots:[…], timed, notes, rallyId }
 * shots 每段：{ no, hitter, team, type, t0, t1, from:{x,y,z}, to:{x,y,z}, apexZ, end:'in'|'out'|'net'|'next', label, h }
 */
export function buildReplay(match, rallyIndex, opts = {}) {
  const rally = match.rallies?.[rallyIndex];
  const disc = match.meta.discipline;
  const dbl = isDoubles(disc), singles = !dbl;
  const court = { length: COURT.length, width: singles ? COURT.widthSingles : COURT.widthDoubles, netHeight: COURT.netCenter, singles };
  if (!rally) return { ok: false, reason: '沒有這個回合', duration: 0, court, players: [], shots: [], timed: false, notes: [] };
  const tl0 = scoreTimeline(match)[rallyIndex];
  const d = deriveRally(match, rallyIndex, tl0, opts);
  const notes = [];
  // 精華剪輯沒看到發球時，發球者、接發者、站位是 null（不知道）：重播的開球站位用第 1、2 拍的擊球者（沒填就用第一位）、假設在右區
  const pick = (team, k) => { const p = d.shots[k]?.team === team ? d.shots[k].player : null; return playersOf(team, disc).includes(p) ? p : playersOf(team, disc)[0]; };
  const tl = { ...tl0, server: tl0.server ?? pick(tl0.serveTeam, 0), receiver: tl0.receiver ?? pick(tl0.receiverTeam, 1), serveSide: tl0.serveSide ?? '右' };
  if (tl0.server == null || tl0.serveSide == null) notes.push('沒看到發球（精華剪輯），開球的站位是假設的');
  const ids = ['Us', 'Opp'].flatMap(team => playersOf(team, disc).map(p => ({ id: hitterCode(team, p), team, player: p })));
  const players = ids.map(p => ({ ...p, keys: [] }));
  const P = Object.fromEntries(players.map(p => [p.id, p]));
  if (!d.shots.length) {
    return { ok: false, reason: '這個回合沒有逐拍資料，無法重播', duration: 0, court, players: players.map(({ player, ...p }) => p), shots: [], timed: false, notes: ['沒有逐拍資料'], rallyId: rally.id };
  }

  // ---------- 時間 ----------
  const shots = d.shots;
  const t0s = [0];
  const flights = [];
  const allTimed = shots.every(s => Number.isFinite(s.t));
  let missing = [];
  shots.forEach((s, k) => {
    const n = shots[k + 1];
    const dt = n && Number.isFinite(s.t) && Number.isFinite(n.t) ? n.t - s.t : null;
    let f;
    if (dt != null && dt > 0) f = dt;
    else {
      f = FLIGHT_SEC[categoryOf(s.type)];
      if (n) missing.push(s.no);
      if (dt != null && dt <= 0) notes.push(`第 ${s.no} 拍與下一拍的擊球時刻沒有遞增，改用預設飛行時間`);
    }
    flights.push(f);
    t0s.push(t0s[k] + f);
  });
  if (missing.length) notes.push(`第 ${missing.join('、')} 拍缺擊球時刻，用球種的預設飛行時間`);
  const timed = allTimed && !missing.length;

  // ---------- 球員位置（開球前） ----------
  const pos = {};   // 每位球員目前的位置
  const setKey = (id, t, p) => {
    const q = clampPos(p, P[id].team, singles);
    pos[id] = q;
    const keys = P[id].keys;
    if (keys.length && Math.abs(keys.at(-1).t - t) < 1e-9) keys[keys.length - 1] = { t, ...q };
    else keys.push({ t, ...q });
  };
  const sv = hitterCode(tl.serveTeam, tl.server), rv = hitterCode(tl.receiverTeam, tl.receiver);
  setKey(sv, 0, servePoint(tl.serveTeam, tl.serveSide, singles, false));
  setKey(rv, 0, servePoint(tl.receiverTeam, tl.serveSide, singles, true));
  if (dbl) {
    // 發球方搭檔站在後面中間；接發方搭檔站在另一個發球區的中後方
    const sp = hitterCode(tl.serveTeam, partnerOf(tl.serveTeam, tl.server, disc));
    const rp = hitterCode(tl.receiverTeam, partnerOf(tl.receiverTeam, tl.receiver, disc));
    const sgn = (team) => (team === 'Us' ? -1 : 1);
    setKey(sp, 0, { x: 0, y: sgn(tl.serveTeam) * 4.0 });
    const rx = servePoint(tl.receiverTeam, tl.serveSide === '右' ? '左' : '右', singles, true).x;
    setKey(rp, 0, { x: rx, y: sgn(tl.receiverTeam) * 3.6 });
  }

  // ---------- 每一拍的擊球者與位置 ----------
  const hitterIds = [];
  const fromPts = [];
  const fillNotes = { start: [], player: [] };
  shots.forEach((s, k) => {
    let id;
    if (s.player) id = hitterCode(s.team, s.player);
    else if (k === 0) id = sv;
    else if (k === 1) id = rv;
    else {
      // 雙打沒填是誰打的：取這一隊離擊球點最近的那位
      const cands = playersOf(s.team, disc).map(p => hitterCode(s.team, p));
      const target = isZone(s.startZone) ? zonePoint(s.team, s.startZone, singles) : null;
      id = target ? cands.sort((a, b) => Math.hypot(pos[a].x - target.x, pos[a].y - target.y) - Math.hypot(pos[b].x - target.x, pos[b].y - target.y))[0] : cands[0];
      fillNotes.player.push(s.no);
    }
    let p;
    if (isZone(s.startZone)) p = zonePoint(s.team, s.startZone, singles);
    else {
      const prevEnd = k > 0 ? shots[k - 1].endZone : null;
      if (isZone(prevEnd)) p = zonePoint(s.team, prevEnd, singles);
      else if (k === 0) p = servePoint(tl.serveTeam, tl.serveSide, singles, false);
      else if (k === 1) p = servePoint(tl.receiverTeam, tl.serveSide, singles, true);
      else p = zonePoint(s.team, TYPICAL_ZONE[categoryOf(s.type)] ?? 5, singles);
      fillNotes.start.push(s.no);
    }
    const t = t0s[k];
    setKey(id, t, p);
    hitterIds.push(id);
    fromPts.push({ ...pos[id] });
    // 雙打搭檔依這一拍的隊形
    if (dbl) {
      const mate = hitterCode(s.team, partnerOf(s.team, id.split('_')[1], disc));
      const row = Math.abs(pos[id].y) >= ROW_DEPTH[2] - 0.01 ? 2 : Math.abs(pos[id].y) <= ROW_DEPTH[0] + 0.01 ? 0 : 1;
      if (s.formation === '前後進攻' && row !== 1) setKey(mate, t, zonePoint(s.team, row === 2 ? 2 : 8, singles));
      else if (s.formation === '左右平行防守') {
        const lat = pos[id].x > 0.01 ? -1 : pos[id].x < -0.01 ? 1 : (pos[mate].x >= 0 ? 1 : -1);
        setKey(mate, t, { x: lat * court.width / 3, y: (s.team === 'Us' ? -1 : 1) * ROW_DEPTH[1] });
      }
    }
  });
  // ---------- 量到的球員位置（自動分析的 match.track）：有就用，擊球那一刻也以量到的為準 ----------
  let measured = false;
  if (match.track?.players && timed && Number.isFinite(shots[0].t)) {
    const base = shots[0].t;   // 回合內的時間 0＝第一拍的影片時刻
    const tEndLocal = t0s[t0s.length - 1] + TAIL_SEC;
    const at = (arr, tv) => trackAt(arr, tv);
    for (const pl of players) {
      const arr = match.track.players[pl.id];
      if (!arr || !arr.length) continue;
      const inWin = arr.filter(q => q[0] >= base - 0.5 && q[0] <= base + tEndLocal + 0.2);
      if (inWin.length < 3) continue;
      // 量到的樣本取代標記推出的關鍵點；中間沒量到的時段（超過 1 秒）保留原本推的關鍵點
      const keep = pl.keys.filter(k => !inWin.some(q => Math.abs(q[0] - base - k.t) < 1.0));
      pl.keys = keep.concat(inWin.map(q => ({ t: q[0] - base, ...clampPos({ x: q[1], y: q[2] }, pl.team, singles) }))).sort((a, b) => a.t - b.t);
      measured = true;
    }
    shots.forEach((s, k) => {
      const arr = match.track.players[hitterIds[k]];
      const q = arr ? at(arr, base + t0s[k]) : null;
      if (q) fromPts[k] = clampPos(q, P[hitterIds[k]].team, singles);
    });
    if (measured) notes.push('球員位置來自影片的自動量測（沒量到的時段才用標記推估）');
  }
  if (fillNotes.start.length && !measured) notes.push(`第 ${fillNotes.start.join('、')} 拍缺起點，用上一拍落點、發球站位或該球種常見的位置`);
  if (fillNotes.player.length) notes.push(`第 ${fillNotes.player.join('、')} 拍沒有填是哪一位打的，取離擊球點最近的那位`);

  // ---------- 球路 ----------
  const segs = shots.map((s, k) => {
    const cat = categoryOf(s.type);
    const from = { ...fromPts[k], z: hitHeight(s.type) };
    const n = shots[k + 1];
    let to, end;
    const recv = other(s.team), rs = recv === 'Us' ? -1 : 1;
    if (n) { to = { ...fromPts[k + 1], z: hitHeight(n.type) }; end = 'next'; }
    else if (s.endZone === 'NET') { to = { x: from.x * 0.6, y: 0, z: NET_HIT_Z }; end = 'net'; }
    else if (s.endZone === 'OUT') {
      const halfW = court.width / 2;
      if (LONG_CATS.includes(cat)) to = { x: clamp(from.x, -halfW + 0.3, halfW - 0.3), y: rs * (COURT.halfLength + OUT_MARGIN), z: 0 };
      else to = { x: (from.x < 0 ? -1 : 1) * (halfW + OUT_MARGIN), y: rs * ROW_DEPTH[1], z: 0 };
      end = 'out';
    } else if (isZone(s.endZone)) { to = { ...zonePoint(recv, s.endZone, singles), z: 0 }; end = 'in'; }
    else {
      to = { ...zonePoint(recv, 5, singles), z: 0 }; end = 'in';
      notes.push(`第 ${s.no} 拍（最後一拍）沒有落點，畫在對方中場`);
    }
    let h = end === 'net' ? 0 : bumpFor(from.z, to.z, APEX_Z[cat]);
    // 過網高度一定要高於網頂（掛網除外）
    const sn = netCrossS(from, to);
    if (end !== 'net' && sn != null) {
      const need = NET_TOP + NET_CLEAR;
      const zl = from.z + (to.z - from.z) * sn;
      const zc = zl + 4 * h * sn * (1 - sn);
      if (zc < need) h += (need - zc) / (4 * sn * (1 - sn));
    }
    const seg = { no: s.no, hitter: hitterIds[k], team: s.team, type: s.type, t0: t0s[k], t1: t0s[k + 1], from, to, end, h, label: `第 ${s.no} 拍　${s.type || '未填球種'}` };
    // 實際最高點
    let apexZ = Math.max(from.z, to.z);
    for (let i = 0; i <= 50; i++) apexZ = Math.max(apexZ, zAt(seg, i / 50));
    seg.apexZ = apexZ;
    return seg;
  });
  const last = segs.at(-1);
  const duration = last.t1 + TAIL_SEC;
  return {
    ok: true, rallyId: rally.id, duration, court, measured,
    players: players.map(({ player, ...p }) => p),
    shots: segs, timed, notes,
    illustrative: true,   // 依標記重建的示意重播
  };
}

/** match.track 的一位球員在影片時刻 tv 的位置（相鄰樣本線性內插；最近的樣本超過 maxGap 秒回傳 null）。 */
export function trackAt(arr, tv, maxGap = 0.5) {
  if (!arr?.length) return null;
  let lo = 0, hi = arr.length - 1;
  if (tv <= arr[0][0]) return arr[0][0] - tv <= maxGap ? { x: arr[0][1], y: arr[0][2] } : null;
  if (tv >= arr[hi][0]) return tv - arr[hi][0] <= maxGap ? { x: arr[hi][1], y: arr[hi][2] } : null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arr[m][0] <= tv) lo = m; else hi = m; }
  const a = arr[lo], b = arr[hi];
  if (b[0] - a[0] > 2 * maxGap) {
    const n = tv - a[0] < b[0] - tv ? a : b;
    return Math.abs(n[0] - tv) <= maxGap ? { x: n[1], y: n[2] } : null;
  }
  const u = (tv - a[0]) / (b[0] - a[0] || 1);
  return { x: lerp(a[1], b[1], u), y: lerp(a[2], b[2], u) };
}

/** 一段球路在時刻 t（t0 ≤ t ≤ t1）的位置。 */
export function ballOnSegment(seg, t) {
  const u = seg.t1 > seg.t0 ? (t - seg.t0) / (seg.t1 - seg.t0) : 1;
  const s = easeFlight(u);
  return { x: lerp(seg.from.x, seg.to.x, s), y: lerp(seg.from.y, seg.to.y, s), z: Math.max(0, zAt(seg, s)) };
}

/** 球員在時刻 t 的位置：關鍵點之間平滑移動，第一個之前與最後一個之後停住。 */
function playerAt(keys, t) {
  if (!keys.length) return { x: 0, y: 0 };
  if (t <= keys[0].t) return { x: keys[0].x, y: keys[0].y };
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1], b = keys[i];
    if (t <= b.t) { const u = b.t > a.t ? smooth((t - a.t) / (b.t - a.t)) : 1; return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) }; }
  }
  const z = keys.at(-1);
  return { x: z.x, y: z.y };
}

/**
 * 重播在時刻 t 的狀態：{ t, players:[{id,team,x,y}], ball:{x,y,z}|null（沒有在飛時為 null）, shotNo（目前是第幾拍，0＝還沒開始）, hitter }
 * t 會被夾在 0 到 duration 之間。
 */
export function sampleReplay(replay, t) {
  const tt = clamp(Number.isFinite(t) ? t : 0, 0, replay.duration || 0);
  const players = replay.players.map(p => ({ id: p.id, team: p.team, ...playerAt(p.keys, tt) }));
  let ball = null, cur = null;
  for (const s of replay.shots) if (tt >= s.t0) cur = s;
  if (cur) {
    if (tt <= cur.t1) ball = ballOnSegment(cur, tt);
    else if (cur.end === 'net' && tt <= cur.t1 + NET_FALL_SEC) {
      // 掛網：從網上掉回擊球方這一側
      const u = (tt - cur.t1) / NET_FALL_SEC, side = cur.team === 'Us' ? -1 : 1;
      ball = { x: cur.to.x, y: side * NET_FALL_DIST * u, z: Math.max(0, cur.to.z * (1 - u * u)) };
    }
  }
  return { t: tt, players, ball, shotNo: cur ? cur.no : 0, hitter: cur ? cur.hitter : null };
}
