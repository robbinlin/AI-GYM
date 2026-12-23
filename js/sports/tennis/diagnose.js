// 診斷：同一個問題至少出現在 2 拍才列為主要問題；只出現 1 拍的列為參考。
import { METRIC, applies, fmtValue, excess } from './metrics.js';
import { TYPE_NAME } from './strokes.js';

// 依「對球的影響」排的先後順序。
// 每個問題預設看同名的指標（metric＝key）、用指標本身的超標條件（METRIC[metric].bad）；
// 也可以指定 metric（幾個問題共用一個指標）、bad（自己的判定條件）、use（哪些拍子計入，例如只算信心高的）、worse（排序：越前面越嚴重）。
export const ISSUES = [
  { key: 'turn', title: '引拍時沒有轉身', part: 'torso',
    why: '肩膀沒有轉開，揮拍只能靠手臂出力，球速和穩定度都會受限，也比較容易來不及。',
    fix: '看到球往正拍來，第一個動作先把肩膀轉開，讓非持拍側的肩膀指向來球。轉好了再跑位。',
    drill: '原地分腿墊步後轉肩引拍，停 1 秒檢查胸口是否朝向側邊，做 15 次；再請同伴餵球做 2 組 10 球。' },
  { key: 'knee', title: '引拍時腿太直', part: 'legs',
    why: '腿沒有彎，身體就沒有往上蹬的力量，球容易打平、打下網，也不容易打出上旋。',
    fix: '引拍的同時膝蓋微彎坐下去，像準備要跳起來的姿勢；揮拍時腳往地面蹬，把力量從腿送上去。',
    drill: '不拿球，做「轉肩＋坐下去」的空揮拍，每一下低點停 1 秒，做 2 組 10 下。' },
  { key: 'lean', title: '擊球時彎腰去撈球', part: 'torso',
    why: '上半身往前倒，擊球點會跟著掉，拍面角度不穩，球的深度忽長忽短。',
    fix: '球低的時候用膝蓋降下去，不是彎腰。擊球時想著胸口保持挺起、頭在骨盆正上方。',
    drill: '請同伴餵低球，每一球都用「蹲」去接，頭頂像頂著一本書，做 2 組 8 球。' },
  { key: 'finish', title: '收拍太低', part: 'hitArm',
    why: '拍子沒有往上帶完，球的上旋不夠，容易出界或被迫放慢揮拍速度。',
    fix: '擊球後讓拍子繼續往前往上走，收到另一側肩膀上方，手肘指向前方。',
    drill: '空揮拍 20 下，每一下收拍時用拍框碰一下非持拍側的肩膀再放下。' },
  { key: 'offImpact', title: '擊球時非持拍手甩到身後', part: 'offArm',
    why: '另一隻手甩開會讓身體轉過頭，擊球瞬間不穩，也拖慢回位的速度。',
    fix: '擊球時非持拍手收在胸前，像要接住揮過來的拍子，幫身體煞車。',
    drill: '空揮拍時，非持拍手在收拍位置接住拍喉，做 2 組 10 下後再上場打。' },
  { key: 'offPrep', title: '引拍時非持拍手垂著', part: 'offArm',
    why: '非持拍手沒有抬起來，肩膀不容易轉到位，也少了一個判斷擊球點距離的參考。',
    fix: '引拍時把非持拍手抬到胸口高度，往前指向來球，等到要揮拍才收回來。',
    drill: '餵球練習時，每一球先用非持拍手指球，再揮拍，做 2 組 10 球。' },
];
const ISSUE = Object.fromEntries(ISSUES.map(i => [i.key, i]));
const fmt = (mk, v) => { const m = METRIC[mk]; return m.digits ? fmtValue(mk, v) : `${Math.round(v)}${m.unit === '°' ? '°' : ' ' + m.unit}`; };
const GOOD_TEXT = {
  turn: '引拍有轉開肩膀', knee: '引拍時有彎膝蓄力', lean: '擊球時上身保持直立', finish: '收拍有帶到肩膀以上',
  offImpact: '擊球時非持拍手收在胸前', offPrep: '引拍時非持拍手有抬起來指球',
};

/**
 * strokes：[{ type, metrics, flags }]
 * 回傳 { main:[issue], minor:[issue], good:[{key,text}], best, worst, counts }
 * issue：{ key, title, part, severity, strokes:[index], n, values:[{i, v}], demo（示範球的 index）, text, why, fix, drill }
 */
export function diagnose(strokes) {
  const main = [], minor = [], good = [];
  for (const def of ISSUES) {
    const mk = def.metric || def.key, m = METRIC[mk];
    const isBad = def.bad || m.bad;
    const rows = strokes.map((s, i) => ({ i, v: s.metrics[mk], on: applies(mk, s.type) && s.metrics[mk] != null && (!def.use || def.use(s)) })).filter(r => r.on);
    if (!rows.length) continue;
    const hit = rows.filter(r => isBad(r.v));
    if (!hit.length) { if (GOOD_TEXT[def.key] && (rows.length >= 2 || strokes.length === 1)) good.push({ key: def.key, text: GOOD_TEXT[def.key], n: rows.length }); continue; }
    // 示範球：超標最多的那一拍
    const worse = def.worse || ((a, b) => (m.dir === 'min' ? a - b : m.dir === 'range' ? excess(mk, b) - excess(mk, a) : b - a));
    const worstRow = hit.slice().sort((a, b) => worse(a.v, b.v))[0];
    const list = hit.map(r => `第 ${r.i + 1} 拍 ${fmt(mk, r.v)}`).join('、');
    const issue = {
      ...def, metric: mk, severity: hit.length >= 2 ? 'main' : 'minor', strokes: hit.map(r => r.i), n: rows.length,
      values: rows.map(r => ({ i: r.i, v: r.v, bad: isBad(r.v) })), demo: worstRow.i,
      text: `${hit.length}／${rows.length} 拍出現：${list}。目標 ${m.target}。`,
    };
    (hit.length >= 2 ? main : minor).push(issue);
  }
  main.sort((a, b) => b.strokes.length / b.n - a.strokes.length / a.n);
  const top = main.slice(0, 4);
  minor.push(...main.slice(4).map(x => ({ ...x, severity: 'minor' })));
  // 最標準的一拍、最亂的一拍：看超標的項目數，同分時看離目標多遠
  const score = (s) => s.flags.length * 100 + s.flags.reduce((a, k) => a + excess(k, s.metrics[k]), 0);
  let best = -1, worst = -1;
  strokes.forEach((s, i) => { if (best < 0 || score(s) < score(strokes[best])) best = i; if (worst < 0 || score(s) > score(strokes[worst])) worst = i; });
  if (strokes.length < 2 || (worst >= 0 && !strokes[worst].flags.length)) worst = -1;
  return { main: top, minor, good: good.slice(0, 3), best, worst };
}

/** 開頭的一段摘要文字。 */
export function summaryLines(strokes, diag) {
  const n = strokes.length;
  if (!n) return ['這段影片沒有找到揮拍動作。'];
  const kinds = {};
  for (const s of strokes) kinds[s.type] = (kinds[s.type] || 0) + 1;
  const kindText = Object.entries(kinds).map(([k, c]) => `${TYPE_NAME[k]} ${c} 拍`).join('、');
  const out = [`找到 ${n} 拍：${kindText}。`];
  if (diag.best >= 0 && n >= 2) out.push(`最標準的是第 ${diag.best + 1} 拍${diag.worst >= 0 && diag.worst !== diag.best ? `，最需要調整的是第 ${diag.worst + 1} 拍` : ''}。`);
  if (diag.main.length) out.push(`主要問題：${diag.main.map(i => i.title).join('、')}。`);
  else if (diag.minor.length) out.push('沒有重複出現的問題，只有個別幾拍需要留意。');
  else out.push('量得到的項目都在建議範圍內。');
  return out;
}
export { ISSUE };
