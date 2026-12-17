// 示範資料：用固定亂數種子產生一場模擬女雙比賽（每回合都有逐拍）。
// 比分與發球完全交給 rules.js 推進（每一回合開始前都向 matchState 問發球方），所以不會產生不合法的比分或發球順序。
// 發球合法：從發球者所在的發球區發到對方同名的發球區（對角）；發短落前排、發偷後場落後排，接發者就在那一格擊球。
// 每一拍的球種依「上一拍是什麼球」來接（挑高之後多半下壓、被殺之後多半擋網或挑），回合在殺球、封網、失誤時結束，
// 所以統計出來的主導態勢、重殺得分率、助攻率都像一場普通的比賽。這只是模擬，不代表任何真實比賽；meta.demo＝true。
import { createMatch, addRally, syncMatch } from './model.js';
import { matchState } from './rules.js';
import { other, playersOf, partnerOf, isDoubles } from './vocab.js';

export const DEMO_SEED = 5;   // 兩局 21-16、21-19，77 回合；四種主導態勢都有、重殺直接得分率約 29%；球路直線約五成、斜線約三成、中路約兩成

/** 可重現的亂數（mulberry32）。 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 依權重抽一個：table＝[[值, 權重]…]。 */
const weighted = (R, table) => {
  const sum = table.reduce((a, [, w]) => a + w, 0);
  let x = R() * sum;
  for (const [v, w] of table) { x -= w; if (x < 0) return v; }
  return table.at(-1)[0];
};

// 上一拍（對方打的）是什麼球 → 這一拍常見的回法
const REPLY = {
  lift: [['重殺', 40], ['點殺', 25], ['劈吊', 15], ['滑板', 5], ['高遠球', 15]],          // 對方挑高 → 多半下壓
  smash: [['接殺擋網', 45], ['防守挑球', 35], ['平擋', 20]],                              // 被殺 → 擋網或挑
  drop: [['網前放網', 30], ['防守挑球', 50], ['勾對角', 20]],                             // 被吊 → 放網或挑
  net: [['封網撲球', 20], ['網前放網', 25], ['防守挑球', 35], ['勾對角', 20]],            // 網前 → 撲、放、挑
  drive: [['平抽', 35], ['平擋', 20], ['彈後場', 15], ['封網撲球', 15], ['點殺', 15]],     // 平抽擋 → 繼續平抽或搶攻
  kill: [['接殺擋網', 50], ['平擋', 30], ['防守挑球', 20]],                               // 被封網 → 擋或挑
};
const KIND = {
  防守挑球: 'lift', 高遠球: 'lift', 接發挑: 'lift', 彈後場: 'lift',
  重殺: 'smash', 點殺: 'smash', 接發撲: 'kill', 封網撲球: 'kill',
  劈吊: 'drop', 滑板: 'drop',
  接殺擋網: 'net', 網前放網: 'net', 勾對角: 'net', 接發放: 'net',
  平抽: 'drive', 平擋: 'drive', 接發推: 'drive',
};
/**
 * 落點的排（接球方視角）依球種：挑高、高遠、彈後場、偷後場落後排；網前、吊、發短、擋網落前排；
 * 殺、抽擋、封網、推多半落中排（偶爾前後）。下一拍的擊球者就在這一格擊球（起點＝上一拍的落點），
 * 所以球員的站位和球路是連貫的，接球的球種（REPLY）也和落點的排相符（挑高之後在後排殺球、被吊之後在前排放網）。
 */
const LAND_ROW = {
  高遠球: 2, 防守挑球: 2, 彈後場: 2, 發偷後場: 2, 接發挑: 2,
  網前放網: 0, 勾對角: 0, 接發放: 0, 劈吊: 0, 滑板: 0, 發短: 0, 接殺擋網: 0,
};
/**
 * 一拍的落點：排依球種；欄依球路方向。實際雙打直線比斜線多：從邊路擊球時約 72% 直線、11% 斜線、17% 中路；
 * 從中路擊球時（只可能是中路或斜線）約 30% 中路、70% 斜線。整場加上一定是斜線的發球，大約直線 45–55%、斜線 25–35%、中路 15–25%。
 * 兩隊面對面：擊球者的左（欄 0）對著接球方的右（欄 2），所以直線＝落在 2 − 起點欄。
 */
function landing(R, type, startZone) {
  const row = LAND_ROW[type] ?? (R() < 0.8 ? 1 : R() < 0.5 ? 0 : 2);
  const s = (startZone - 1) % 3;
  const x = R();
  const col = s === 1 ? (x < 0.3 ? 1 : x < 0.65 ? 0 : 2) : (x < 0.17 ? 1 : x < 0.89 ? 2 - s : s);
  return row * 3 + col + 1;
}
/** 打出這一拍之後，這一拍直接得分、或逼出對方受迫失誤的機率。其餘球種只會偶爾失誤。 */
const FINISH = { 重殺: [0.16, 0.08], 點殺: [0.08, 0.06], 劈吊: [0.05, 0.05], 滑板: [0.05, 0.05], 封網撲球: [0.45, 0.10], 接發撲: [0.25, 0.10] };
const ERR_RATE = 0.055;   // 其他球種的非受迫失誤率（每拍）

/**
 * 產生示範比賽。opts：{ seed（預設 DEMO_SEED）, now（固定的建立時間，讓結果可重現） }
 * 回傳和使用者自己記的紀錄同一種格式（可直接匯出、匯入、統計、重播）。
 */
export function makeDemoMatch(opts = {}) {
  const R = rng(opts.seed ?? DEMO_SEED);
  const pick = (a) => a[Math.floor(R() * a.length)];
  const disc = 'WD';
  let m = createMatch({
    discipline: disc, points: 21, title: '示範：模擬女雙比賽', date: '', event: '模擬資料',
    usName: '我方', oppName: '對方', usPlayers: ['球員甲', '球員乙'], oppPlayers: ['對手一', '對手二'],
    id: `demo-${opts.seed ?? DEMO_SEED}`, now: opts.now || '2026-01-01T00:00:00.000Z',
  });
  m.meta.demo = true;
  let clock = 5;
  for (let guard = 0; guard < 200; guard++) {
    const st = matchState(m);
    if (st.timeline.at(-1)?.matchOver) break;
    const nx = st.next;
    const serveTeam = nx.serveTeam;
    const col = nx.serveSide === '右' ? 2 : 0;   // 發球區所在的欄（各自視角；同名發球區互為對角）
    const shots = [];
    const last = { [serveTeam]: nx.server, [other(serveTeam)]: nx.receiver };   // 每隊上一拍的擊球者
    const tStart = clock;
    let t = clock + 1 + R() * 2;
    const push = (team, player, type, startZone, extra = {}) => {
      shots.push({ t: Math.round(t * 100) / 100, player, startZone, endZone: null, type, ...extra });
      last[team] = player;
      t += type === '高遠球' || type === '防守挑球' ? 1.0 + R() * 0.4 : 0.5 + R() * 0.5;
    };
    let end = null;
    // 第 1 拍：發球。發短落對方同名發球區前排；發偷後場落後排
    const flick = R() < 0.12;
    push(serveTeam, nx.server, flick ? '發偷後場' : '發短', col + 1);
    const recvZone = (flick ? 7 : 1) + col;
    // 第 2 拍：接發
    const rTeam = other(serveTeam);
    const rType = flick ? weighted(R, [['重殺', 40], ['點殺', 30], ['劈吊', 15], ['高遠球', 15]]) : weighted(R, [['接發推', 35], ['接發放', 25], ['接發撲', 15], ['接發挑', 25]]);
    let at = recvZone;   // 下一拍的擊球位置（＝上一拍的落點）
    if (R() < 0.04) { push(rTeam, nx.receiver, rType, recvZone, { endZone: R() < 0.6 ? 'NET' : 'OUT' }); end = { winner: serveTeam, endType: '非受迫失誤', erred: rTeam }; }
    else { push(rTeam, nx.receiver, rType, recvZone); at = landing(R, rType, recvZone); }
    // 第 3 拍以後
    for (let k = 2; !end; k++) {
      const prev = shots.at(-1);
      const team = k % 2 === 0 ? serveTeam : other(serveTeam);
      const me = team === 'Us';
      // 前一拍若是自己這隊的「點殺／劈吊／滑板」，對方回網前時多半能封網（助攻）
      const setup = ['點殺', '劈吊', '滑板'].includes(shots[k - 2]?.type);
      const kind = KIND[prev.type] || 'drive';
      let table = REPLY[kind];
      if (setup && (kind === 'net' || kind === 'drive')) table = [['封網撲球', 55], ...table];
      const type = weighted(R, table);
      // 誰打：網前球多半是前場的人、殺球多半是後場的人；偶爾同一人被連續調動
      const player = R() < 0.5 ? last[team] : partnerOf(team, last[team], disc);
      const startZone = at;
      const [winP, forcedP] = FINISH[type] || [0, 0];
      const adj = me ? 1.1 : 0.95;   // 我方略佔優勢
      const tired = k > 24 ? 0.12 : 0;
      const x = R();
      if (x < winP * adj) {
        push(team, player, type, startZone, { endZone: landing(R, type, startZone) });
        end = { winner: team, endType: '主動得分' };
      } else if (x < (winP + forcedP) * adj) {
        // 逼出受迫失誤：沒接好的那一拍有時記、有時不記（兩種記法統計結果相同）
        if (R() < 0.6) {
          push(team, player, type, startZone);
          const ot = other(team);
          push(ot, R() < 0.5 ? last[ot] : partnerOf(ot, last[ot], disc), type === '封網撲球' ? '平擋' : '接殺擋網', landing(R, type, startZone), { endZone: R() < 0.7 ? 'NET' : 'OUT' });
        } else push(team, player, type, startZone, { endZone: landing(R, type, startZone) });
        end = { winner: team, endType: '受迫失誤', erred: other(team) };
      } else if (R() < (ERR_RATE + tired) / adj) {
        push(team, player, type, startZone, { endZone: R() < 0.55 ? 'NET' : 'OUT' });
        end = { winner: other(team), endType: '非受迫失誤', erred: team };
      } else { push(team, player, type, startZone); at = landing(R, type, startZone); }
    }
    const tEnd = Math.round((t + 0.3) * 100) / 100;
    const rally = { tStart: Math.round(tStart * 100) / 100, tEnd, shots, winner: end.winner, endType: end.endType };
    // 我方失誤時偶爾改成雙打特有的原因與責任人
    const lastShot = shots.at(-1);
    if (end.erred === 'Us' && lastShot && (lastShot.endZone === 'NET' || lastShot.endZone === 'OUT')) {
      if (shots.length > 2 && R() < 0.3) {
        rally.errorReason = pick(['輪轉空檔', '搶球/讓球', '體力下降']);
        rally.keyPlayer = rally.errorReason === '體力下降' ? lastShot.player : 'AB配合';
      } else rally.keyPlayer = lastShot.player;
    }
    m = addRally(m, rally, m.rallies.length, { now: m.updatedAt });
    clock = tEnd + 10 + R() * 15;
  }
  m.meta.video = null;
  return syncMatch(m, { now: m.createdAt });
}

/** 示範資料的簡短摘要（除錯與測試用）。 */
export function demoSummary(m) {
  const st = matchState(m);
  return {
    games: st.games.map(g => `${g.us}-${g.opp}`),
    rallies: m.rallies.length,
    shots: m.rallies.reduce((a, r) => a + r.shots.length, 0),
    doubles: isDoubles(m.meta.discipline),
    players: playersOf('Us', m.meta.discipline).length,
  };
}
