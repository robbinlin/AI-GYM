// 把自動分析的結果轉成比賽紀錄（規格 11.5 第 5 項、11.6 球種建議）。純函式。
// 身分：同一位球員跨切鏡頭時看不出是誰（同隊兩人通常穿一樣的衣服），所以在每一回合的發球時刻，
// 用計分規則接回：「發球方得分 → 發球方兩人左右互換；接發方得分 → 都不換位」。這條規則和比分無關，
// 所以只要知道每一回合誰發球（＝上一回合的得分方），就知道每一隊站右發球區的是誰。
import { createMatch, validateMatch, teamPlayerMismatches } from '../model.js';

const MISMATCH_ISSUE = '有擊球的隊伍和球員對不上，已清掉球員代碼，請確認';
export const EDITED_ISSUE = '精華剪輯：得分方要手動填';
import { scoreTimeline, sideFor } from '../rules.js';
import { isDoubles, playersOf, partnerOf, other, shotTypes, hitterCode } from '../vocab.js';
import { slotAt } from './track.js';
import { key } from './rally.js';
import { toMatchFrame, zoneAt } from './court.js';

const r2 = (v) => Math.round(v * 100) / 100;

/** 比賽座標的位置在這一隊的右區還是左區（各自面向球網）。我方面向 +y，右手邊是 x > 0；對方相反。 */
export const courtSide = (team, x) => ((team === 'Us' ? x > 0 : x < 0) ? '右' : '左');

/** 單打用的球種名稱（11.6 的表以雙打寫；單打沒有的換成單打對應的）。 */
const SINGLES_NAME = { 發偷後場: '發高遠', 接發撲: '接發殺', 封網撲球: '撲球', 防守挑球: '挑球', 網前放網: '放網' };

/**
 * 球種建議（11.6 的規則表，由上而下第一個符合的）。f：{ no（第幾拍）, overhead, low, row（擊球者所在排 0–2）,
 *   nextRow（下一位擊球者所在排，沒有下一拍為 null）, flight（到下一拍的秒數，沒有為 null）, prevType（上一拍的建議球種）}。
 * 回傳球種或 null（不給建議）。
 */
export function suggestShotType(f, discipline = 'MD') {
  const dbl = isDoubles(discipline);
  const name = (t) => { if (!t) return null; const n = dbl ? t : (SINGLES_NAME[t] || t); return shotTypes(discipline).includes(n) ? n : null; };
  const { no, overhead, low, row, nextRow, flight, prevType } = f;
  const chest = !overhead && !low;
  const hasF = Number.isFinite(flight);
  const prevSmash = ['重殺', '點殺', '封網撲球', '撲球', '接發撲', '接發殺'].includes(prevType);
  if (no === 1) return name(nextRow === 2 ? '發偷後場' : '發短');
  if (no === 2) {
    if (row === 0 && overhead && hasF && flight < 0.5) return name('接發撲');
    if (row === 0 && low && nextRow === 0) return name('接發放');
    if (nextRow === 2) return name('接發挑');
    if (nextRow != null) return name('接發推');
    return null;
  }
  if (overhead && (row === 1 || row === 2) && hasF && flight < 0.55) return name('重殺');
  if (overhead && hasF && flight >= 0.55 && flight < 0.9 && nextRow === 1) return name('點殺');
  if (overhead && nextRow === 0 && hasF && flight >= 0.7) return name('劈吊');
  if (overhead && nextRow === 2 && hasF && flight >= 1.0) return name('高遠球');
  if (row === 0 && overhead && hasF && flight < 0.45) return name('封網撲球');
  if (low && nextRow === 2) return dbl ? '防守挑球' : name(prevSmash ? '接殺挑' : '挑球');
  if (low && nextRow === 0 && prevSmash) return name('接殺擋網');
  if ((low || chest) && row === 0 && nextRow === 0) return name('網前放網');
  if (chest && row === 1 && hasF && flight < 0.6) return name('平抽');
  return null;
}

/**
 * 決定每一回合的身分對應（軌跡 → 球員代碼）與得分方。rallies：rally.js 的結果（依時間排序）。
 * 回傳 { maps:[{ key→player }…], winners:[…], winnerFrom:[…], games, override0, serveInfo:[{ server, serveSide }|null] }。
 */
export function resolveIdentities(rallies, opts = {}) {
  const discipline = opts.discipline || 'MD';
  const dbl = isDoubles(discipline);
  const n = rallies.length;
  const edited = opts.edited === true;
  const serveTeam = rallies.map(r => r.hits[0]?.team ?? null);
  // 得分方：有下一回合（而且看到了下一回合的發球）時＝下一回合的發球方。精華剪輯的回合之間不連續，不推。
  const winners = rallies.map((r, i) => (!edited && i + 1 < n && rallies[i + 1].served && serveTeam[i + 1] ? serveTeam[i + 1] : null));
  const winnerFrom = winners.map(w => (w ? 'nextServe' : null));
  // 每一回合發球時的實際站位：各隊站右區的軌跡
  const phys = rallies.map(r => {
    if (!r.served || r.hits.length < 1) return null;
    const sv = r.hits[0];
    const ps = toMatchFrame(sv.pos, r.seg.nearTeam || r.nearTeam || 'Us');
    const side = courtSide(sv.team, ps.x);
    const res = { side, right: {}, server: sv.key };
    const slotsOf = (team) => r.seg.slots.filter(s => (s.side === sv.side) === (team === sv.team));
    const partnerKey = (team, k) => { const ks = slotsOf(team).map(key); return ks.find(x => x !== k) ?? k; };
    res.right[sv.team] = side === '右' ? sv.key : partnerKey(sv.team, sv.key);
    // 接發者：發球那一刻站在同名發球區（對角）的人（用位置判斷，比「第 2 拍是誰打的」可靠：
    // 第 2 拍判錯人會讓整個回合的代號反過來）；兩人都在同一邊時取比較靠網的；都量不到才用第 2 拍
    const rt = other(sv.team);
    const nt = r.seg.nearTeam || 'Us';
    const cands = slotsOf(rt).map(s => ({ k: key(s), p: slotAt(s, sv.t) })).filter(c => c.p);
    const same = cands.filter(c => courtSide(rt, toMatchFrame(c.p, nt).x) === side).sort((a, b) => Math.abs(a.p.y) - Math.abs(b.p.y));
    let rk = cands.length === 2 && same.length === 1 ? same[0].k : null;
    if (!rk && same.length === 2) rk = same[0].k;
    if (!rk) rk = r.hits[1] && !r.hits[1].placeholder ? r.hits[1].key : (same[0]?.k ?? cands[0]?.k ?? null);
    if (rk) res.right[rt] = side === '右' ? rk : partnerKey(rt, rk);
    res.receiver = rk;
    return res;
  });
  const firstId = (team) => playersOf(team, discipline)[0];
  // 第一個有發球的回合定義代號：各隊站右區的人是第一個代號（A／1）
  const i0 = phys.findIndex(Boolean);
  const games = [];
  let override0 = null;
  // 影片開始時的比分（opts.startScore，比賽設定填的；預設第 1 局 0-0）：第一個回合就看到發球時，用它的奇偶決定發球者應該站哪一區
  const ss = opts.startScore || null, gameNo = ss?.game || 1;
  const p0 = i0 === 0 && ss ? ss.points : { us: 0, opp: 0 };
  if (i0 >= 0) {
    const st = serveTeam[i0], rt = other(st);
    const exp = sideFor(st === 'Us' ? p0.us : p0.opp);
    // 代號：發球那一刻各隊站右區的人是 A／1。開局安排記「第一球的發球者與接發者」（站在依分數奇偶的那一區）
    const on = (team) => (exp === '右' ? firstId(team) : partnerOf(team, firstId(team), discipline));
    games.push({ no: gameNo, firstServer: { team: st, player: on(st) }, firstReceiver: { team: rt, player: on(rt) } });
    if (phys[i0].side !== exp) override0 = { index: i0, serveTeam: st, server: phys[i0].side === '右' ? firstId(st) : partnerOf(st, firstId(st), discipline), serveSide: phys[i0].side };
  }
  // 用計分規則推出每一回合開始時各隊站右區的代號（換邊帶來的新局也算進去：opts.sideChanges）
  const skel = { meta: { discipline, scoring: { points: opts.points || 21 }, ...(i0 === 0 && ss ? { startScore: ss } : { startScore: { game: gameNo, games: ss?.games || { us: 0, opp: 0 }, points: { us: 0, opp: 0 } } }), ...(opts.sideChanges?.length ? { sideChanges: opts.sideChanges } : {}) }, games, rallies: rallies.map((r, i) => ({ tStart: r.tStart, winner: winners[i], override: override0 && override0.index === i ? override0 : null })) };
  // i0 之前的回合沒有發球資訊：用 i0 的設定往前不推，直接沿用 i0 的對應。
  // 精華剪輯：回合之間沒有規則可以接，每一回合都用「站右區的是 A／1」當起點，再由身高特徵決定要不要對調。
  const tl = edited
    ? rallies.slice(Math.max(0, i0)).map((r, k) => ({ right: { Us: firstId('Us'), Opp: firstId('Opp') }, serveTeam: serveTeam[k + Math.max(0, i0)], serveSide: phys[k + Math.max(0, i0)]?.side ?? null }))
    : scoreTimeline({ ...skel, rallies: skel.rallies.slice(Math.max(0, i0)) });
  // 雙打：計分規則推出的「站右區的代號」可能因為前面某一回合的得分方判斷錯而整段反過來。
  // 每一隊用一個兩狀態的隱藏馬可夫鏈（0＝和規則一致、1＝和規則相反），轉移時有 flipProb 的機率翻轉，
  // 觀測是兩條軌跡的身高特徵（statureOf）；身高分不出來時等於只用規則。精華剪輯時每一回合各自決定（翻轉機率 0.5），
  // 一開始把比較高的人當 A／1。
  const flip = { Us: new Array(n).fill(0), Opp: new Array(n).fill(0) };
  const idOpts = edited ? { ...opts, identity: { ...(opts.identity || {}), flipProb: 0.5 }, initTaller: true } : opts;
  if (dbl && i0 >= 0) for (const team of ['Us', 'Opp']) flip[team] = statureViterbi(rallies, phys, tl, i0, team, discipline, idOpts);
  const maps = [];
  let lastMap = null;
  for (let i = 0; i < n; i++) {
    const r = rallies[i];
    let map = null;
    const e = i >= i0 && i0 >= 0 ? tl[i - i0] : null;
    if (phys[i] && e) {
      map = {};
      for (const team of ['Us', 'Opp']) {
        const rk = phys[i].right[team];
        const ks = r.seg.slots.filter(s => (s.side === r.hits[0].side) === (team === r.hits[0].team)).map(key);
        if (!dbl) { for (const k of ks) map[k] = firstId(team); continue; }
        if (!rk) { ks.forEach((k, j) => { map[k] = playersOf(team, discipline)[j] ?? firstId(team); }); continue; }
        const lab = flip[team][i] ? partnerOf(team, e.right[team], discipline) : e.right[team];
        map[rk] = lab;
        for (const k of ks) if (k !== rk) map[k] = partnerOf(team, lab, discipline);
      }
    } else if (lastMap && lastMap.seg === r.seg) map = lastMap.map;
    else {
      // 沒看到發球、也不在上一回合的區段裡：依軌跡順序給代號（之後由使用者確認）
      map = {};
      for (const s of r.seg.slots) { const team = r.hits[0] ? (s.side === r.hits[0].side ? r.hits[0].team : other(r.hits[0].team)) : 'Us'; map[key(s)] = playersOf(team, discipline)[s.slot] ?? firstId(team); }
    }
    maps.push(map);
    lastMap = { seg: r.seg, map };
  }
  // 沒看到發球的回合（不在有發球回合的區段裡）：雙打改用身高特徵對到有發球回合裡的代號
  if (dbl) {
    const model = {};
    rallies.forEach((r, i) => { if (!phys[i]) return; for (const sl of r.seg.slots) { const lab = maps[i][key(sl)], h = sl.stature?.median; if (lab && h != null) (model[lab] ||= []).push(h); } });
    const mu = Object.fromEntries(Object.entries(model).map(([k, a]) => [k, [...a].sort((x, y) => x - y)[a.length >> 1]]));
    rallies.forEach((r, i) => {
      if (phys[i] || rallies.some((q, j) => phys[j] && q.seg === r.seg)) return;
      for (const team of ['Us', 'Opp']) {
        const ks = r.seg.slots.filter(sl => (sl.side === r.hits[0].side) === (team === r.hits[0].team));
        const [a, b] = playersOf(team, discipline);
        if (ks.length !== 2 || mu[a] == null || mu[b] == null || ks.some(sl => sl.stature?.median == null)) continue;
        const h0 = ks[0].stature.median, h1 = ks[1].stature.median;
        const keep = (h0 - mu[a]) ** 2 + (h1 - mu[b]) ** 2 <= (h0 - mu[b]) ** 2 + (h1 - mu[a]) ** 2;
        maps[i][key(ks[0])] = keep ? a : b; maps[i][key(ks[1])] = keep ? b : a;
      }
    });
  }
  // 規則推出的發球站位和看到的不一樣 → 標示
  const mismatch = rallies.map((r, i) => {
    const e = i >= i0 && i0 >= 0 ? tl[i - i0] : null;
    if (edited || !phys[i] || !e) return false;
    return e.serveTeam !== serveTeam[i] || e.serveSide !== phys[i].side;
  });
  return { maps, winners, winnerFrom, games, override0, mismatch, phys, serveTeam };
}

export const IDENTITY_DEFAULTS = { flipProb: 0.08, statureSigma: 0.025, iterations: 4 };

/**
 * 一隊的身分翻轉序列（見 resolveIdentities）。回傳每一回合 0／1（1＝和規則推出的代號相反）。
 * 身高模型（兩個代號各自的鼻高中位數）從目前的指派估出來，反覆幾次。
 */
function statureViterbi(rallies, phys, tl, i0, team, discipline, opts = {}) {
  const P = { ...IDENTITY_DEFAULTS, ...(opts.identity || {}) };
  const n = rallies.length;
  const obs = rallies.map((r, i) => {
    const e = i >= i0 ? tl[i - i0] : null;
    const rk = phys[i]?.right[team];
    if (!e || !rk) return null;
    const ks = r.seg.slots.filter(s => (s.side === r.hits[0].side) === (team === r.hits[0].team));
    const sR = ks.find(s => key(s) === rk)?.stature?.median ?? null;
    const sL = ks.find(s => key(s) !== rk)?.stature?.median ?? null;
    return { exp: e.right[team], sR, sL };
  });
  const ids = playersOf(team, discipline);
  // 一開始的指派：全部和規則一致；initTaller 時讓比較高的人當第一個代號（精華剪輯用）
  let state = opts.initTaller ? obs.map(o => (o && o.sR != null && o.sL != null && (o.sR < o.sL) === (o.exp === ids[0]) ? 1 : 0)) : new Array(n).fill(0);
  const lf = Math.log(P.flipProb), ls = Math.log(1 - P.flipProb);
  for (let it = 0; it < P.iterations; it++) {
    // 身高模型
    const hs = { [ids[0]]: [], [ids[1]]: [] };
    obs.forEach((o, i) => {
      if (!o) return;
      const lab = state[i] ? partnerOf(team, o.exp, discipline) : o.exp;
      if (o.sR != null) hs[lab].push(o.sR);
      if (o.sL != null) hs[partnerOf(team, lab, discipline)].push(o.sL);
    });
    const med = (a) => { if (a.length < 2) return null; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
    const mu = { [ids[0]]: med(hs[ids[0]]), [ids[1]]: med(hs[ids[1]]) };
    const res = [];
    for (const lab of ids) if (mu[lab] != null) for (const h of hs[lab]) res.push(Math.abs(h - mu[lab]));
    res.sort((a, b) => a - b);
    const sig = Math.max(P.statureSigma, res.length ? 1.4826 * res[res.length >> 1] : P.statureSigma);
    const emit = (o, st) => {
      if (!o || mu[ids[0]] == null || mu[ids[1]] == null) return 0;
      const lab = st ? partnerOf(team, o.exp, discipline) : o.exp;
      let v = 0;
      if (o.sR != null) v -= (o.sR - mu[lab]) ** 2;
      if (o.sL != null) v -= (o.sL - mu[partnerOf(team, lab, discipline)]) ** 2;
      return v / (2 * sig * sig);
    };
    // Viterbi（只有兩個狀態；第一個有發球的回合定義代號，所以從狀態 0 開始）
    let V = [0, -Infinity];
    const back = [];
    for (let i = 0; i < n; i++) {
      if (i < i0) { back.push([0, 1]); continue; }
      const nv = [0, 0], bp = [0, 0];
      for (const st of [0, 1]) {
        const a = V[st] + ls, b = V[1 - st] + lf;
        nv[st] = (a >= b ? a : b) + emit(obs[i], st);
        bp[st] = a >= b ? st : 1 - st;
      }
      if (i === i0) { nv[0] = emit(obs[i], 0); nv[1] = -Infinity; }
      V = nv; back.push(bp);
    }
    const out = new Array(n).fill(0);
    let st = V[1] > V[0] ? 1 : 0;
    for (let i = n - 1; i >= Math.max(0, i0); i--) { out[i] = st; st = back[i][st]; }
    if (out.every((v, i) => v === state[i]) && it > 0) break;
    state = out;
  }
  return state;
}

/**
 * 產生比賽紀錄。analysis：{ rallies（rally.js）, tracks（track.js）, nearTeam, discipline }；meta：createMatch 的參數（discipline、名稱…）。
 * 回傳符合第 3 節的 match（已通過 validateMatch），每一拍有 shot.auto、每一回合有 rally.auto、整場有 match.track。
 */
export function buildAutoMatch(analysis, meta = {}) {
  const discipline = meta.discipline || analysis.discipline || 'MD';
  const nearTeam = analysis.nearTeam || meta.nearTeam || 'Us';
  const singles = !isDoubles(discipline);
  const rallies = analysis.rallies.filter(r => r.hits.length);
  for (const r of rallies) r.seg.nearTeam ||= nearTeam;   // 每個區段自己的近端（換邊之後不同；track.js 已經填好）
  const base = createMatch({ ...meta, discipline, mode: 'shot', id: meta.id, now: meta.now });
  const edited = base.meta.edited === true;
  const sideChanges = base.meta.sideChanges || [];
  const id = resolveIdentities(rallies, { discipline, identity: analysis.params?.identity, startScore: base.meta.startScore || null, points: base.meta.scoring.points, edited, sideChanges });
  analysis.identity = id;
  if (id.games.length) base.games = id.games;
  else if (rallies.length) {
    // 沒有一個回合看到發球：第一局的發球方取第一個回合的第一拍（代號任意）
    const st = rallies[0].hits[0].team;
    base.games = [{ no: base.meta.startScore?.game ?? 1, firstServer: { team: st, player: playersOf(st, discipline)[0] }, firstReceiver: { team: other(st), player: playersOf(other(st), discipline)[0] } }];
  }
  const out = [];
  rallies.forEach((r, i) => {
    const map = id.maps[i];
    const feats = r.hits.map(h => {
      const p = h.pos ? toMatchFrame(h.pos, r.seg.nearTeam) : null;
      const zone = p ? zoneAt(h.team, p.x, p.y, singles) : null;
      return { h, p, zone, row: zone ? Math.floor((zone - 1) / 3) : null };
    });
    let prevType = null;
    const shots = r.unreliable ? [] : feats.map((f, k) => {
      const n = feats[k + 1];
      // 沒看到發球的回合：第一拍不是發球、第二拍也不是接發，不給發球／接發類的建議
      const type = suggestShotType({ no: r.served ? k + 1 : k + 3, overhead: !!f.h.pose?.overhead, low: !!f.h.pose?.low, row: f.row, nextRow: n ? n.row : null, flight: n ? n.h.t - f.h.t : null, prevType }, discipline);
      prevType = type;
      const fields = ['t', 'team', 'player'];
      if (f.zone) fields.push('startZone');
      if (type) fields.push('type');
      return {
        t: r2(f.h.t), player: map[f.h.key] ?? playersOf(f.h.team, discipline)[0], startZone: f.zone, type,
        auto: { conf: f.h.conf, fields, typeSuggested: true },
      };
    });
    const issues = [...r.issues];
    if (edited) issues.push(EDITED_ISSUE);
    const confs = r.hits.map(h => h.conf);
    const rc = confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : 0;
    const rally = {
      tStart: r2(r.tStart), tEnd: r2(r.tEnd), shots,
      totalShots: r.unreliable ? null : null,
      winner: id.winners[i], endType: null, errorReason: null, keyPlayer: null, pattern: null,
      override: edited
        // 精華剪輯：每一回合的發球方就是畫面上看到的（沒看到發球時是第一個看到的擊球隊伍，擊球隊伍才會和畫面一致；發球者與站位留空）
        ? (r.hits[0] ? { serveTeam: r.hits[0].team, server: id.phys[i] && shots[0]?.player ? shots[0].player : null, serveSide: id.phys[i]?.side ?? null } : null)
        : id.override0 && id.override0.index === i ? { serveTeam: id.override0.serveTeam, server: id.override0.server, serveSide: id.override0.serveSide } : null,
      note: '',
      auto: { conf: +(r.unreliable ? Math.min(rc, 0.3) : rc).toFixed(3), winnerFrom: id.winnerFrom[i], issues },
    };
    out.push(rally);
  });
  // 擊球隊伍在紀錄裡是由「發球方＋輪流」推出來的（syncMatch），所以看到的發球方和計分規則推出來的不一樣時
  // （前面有回合沒找到、得分方判斷錯、片段不是從局首開始），在那一回合用 override 指定發球方，紀錄裡的隊伍才會和畫面一致。
  const obsTeam = rallies.map(r => r.hits[0]?.team ?? null);
  for (let guard = 0; guard <= out.length && !edited; guard++) {
    const tl = scoreTimeline({ ...base, rallies: out });
    const k = out.findIndex((r, j) => r.shots.length && obsTeam[j] && tl[j].serveTeam !== obsTeam[j]);
    if (k < 0) break;
    const ph = id.phys[k];
    out[k].override = { serveTeam: obsTeam[k], server: out[k].shots[0].player, serveSide: ph ? ph.side : null };
    out[k].auto.issues.push('看到的發球方和計分規則推算的不一樣（前面可能有回合沒找到或得分方判斷錯），已改用畫面上的發球方，請確認比分');
  }
  if (!edited) {
    const tl = scoreTimeline({ ...base, rallies: out });
    out.forEach((r, j) => {
      const ph = id.phys[j];
      if (!r.override && ph && r.shots.length && (tl[j].serveSide !== ph.side || tl[j].server !== r.shots[0].player)) {
        r.auto.issues.push('發球者或發球站位和比分推算不一致（片段可能不是從局首開始），請確認');
      }
    });
  }
  // 回合之間連不連續的證據（精華剪輯的建議用）
  analysis.continuity = edited ? null : serveContinuity(rallies.map((r, i) => ({ t: r.tStart, serveTeam: id.phys[i] ? obsTeam[i] : null, side: id.phys[i]?.side ?? null, winner: id.winners[i] })), sideChanges, base.meta.startScore ? base.meta.startScore.points : null);
  const m = { ...base, rallies: out, track: buildTrack(rallies, id.maps, nearTeam, discipline, analysis.trackHz || 5) };
  let v = validateMatch(m);
  if (!v.ok) throw new Error(`自動分析產生的紀錄不合法：${v.errors.join('；')}`);
  // 保險：擊球隊伍和球員代碼一定要一致（上面已經用 override 讓隊伍跟著畫面）；萬一還有不一致，清掉代碼並標示，不默默改成別人
  const bad = teamPlayerMismatches(v.match);
  if (bad.length) {
    const mm = JSON.parse(JSON.stringify(v.match));
    for (const b of bad) {
      const sh = mm.rallies[b.rally].shots[b.no - 1];
      sh.player = null;
      if (sh.auto) sh.auto.fields = sh.auto.fields.filter(f => f !== 'player');
      const iss = mm.rallies[b.rally].auto?.issues;
      if (iss && !iss.includes(MISMATCH_ISSUE)) iss.push(MISMATCH_ISSUE);
    }
    v = validateMatch(mm);
  }
  return v.match;
}

/**
 * 回合之間連不連續（精華剪輯的偵測）：發球站位只由發球方自己的分數奇偶決定，所以同一隊兩次發球之間，
 * 如果中間每一回合都知道得分方，這一隊得了幾分就決定兩次發球的站位是否相同（偶數分＝同一邊）。
 * 連續的比賽裡這一定對得上（除非站位看錯）；精華剪輯的回合不連續，推出來的得分方是錯的，大約一半會對不上。
 * list：依時間的 [{ t, serveTeam（看到發球時）, side（'右'|'左'，看到發球時）, winner（推出來的，可為 null）}]；
 * 中間有不知道得分方的回合時重新開始；換邊開了新局（sideChanges 有 game）時從 0-0 接著比（新局的第一球在右區發）；
 * startPoints（影片開始時的比分 { us, opp }，使用者填了才給）也一樣。
 * 回傳 { checks（比對了幾次）, conflicts（對不上幾次）, rallies:[對不上的回合索引] }。
 */
export function serveContinuity(list, sideChanges = [], startPoints = null) {
  const flipSide = (x) => (x === '右' ? '左' : '右');
  const newGames = (sideChanges || []).filter(c => c.game != null).map(c => c.t);
  // 比分確定的時候（使用者填了影片開始時的比分、換邊開了新的一局＝0-0）：兩隊都當成「上一次在分數奇偶那一邊發球、之後沒得分」
  const anchor = (p) => ({ Us: p.us % 2 === 0 ? '右' : '左', Opp: p.opp % 2 === 0 ? '右' : '左' });
  let last = startPoints ? anchor(startPoints) : {}, pts = { Us: 0, Opp: 0 };
  const res = { checks: 0, conflicts: 0, rallies: [] };
  list.forEach((r, i) => {
    if (i > 0 && newGames.some(t => t > list[i - 1].t && t <= r.t)) { last = anchor({ us: 0, opp: 0 }); pts = { Us: 0, Opp: 0 }; }
    if (r.serveTeam && r.side) {
      const T = r.serveTeam;
      if (last[T]) {
        const exp = pts[T] % 2 === 0 ? last[T] : flipSide(last[T]);
        res.checks++;
        if (exp !== r.side) { res.conflicts++; res.rallies.push(i); }
      }
      last[T] = r.side; pts[T] = 0;
    }
    if (r.winner === 'Us' || r.winner === 'Opp') pts[r.winner]++;
    else { last = {}; pts = { Us: 0, Opp: 0 }; }
  });
  return res;
}

/**
 * match.track：每位球員的位置（比賽座標），每秒 hz 筆。只放主機位、信心夠的樣本。
 * 身分用每一回合的對應；同一個區段在第一個回合之前的樣本用那個回合的對應。
 */
export function buildTrack(rallies, maps, nearTeam, discipline, hz = 5, minConf = 0.5) {
  const players = {};
  const bySeg = new Map();
  rallies.forEach((r, i) => { if (!bySeg.has(r.seg)) bySeg.set(r.seg, []); bySeg.get(r.seg).push({ r, map: maps[i] }); });
  const step = 1 / hz;
  for (const [seg, list] of bySeg) {
    for (const slot of seg.slots) {
      const k = key(slot);
      let next = -Infinity;
      for (const s of slot.samples) {
        if (s.x == null || s.conf < minConf || s.t < next - 1e-6) continue;
        // 這一刻用的對應：最後一個已經發球的回合；還沒有就用第一個
        let cur = list[0];
        for (const e of list) if (e.r.tStart <= s.t + 1e-6) cur = e;
        const pl = cur.map[k];
        if (!pl) continue;
        const near = seg.nearTeam || nearTeam;
        const team = (slot.side === 'N') === (near === 'Us') ? 'Us' : 'Opp';
        const code = hitterCode(team, pl);
        const p = toMatchFrame({ x: s.x, y: s.y }, near);
        (players[code] ||= []).push([r2(s.t), r2(p.x), r2(p.y)]);
        next = s.t + step;
      }
    }
  }
  for (const c of Object.keys(players)) players[c].sort((a, b) => a[0] - b[0]);
  void discipline;
  return { hz, players };
}
