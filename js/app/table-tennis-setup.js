// 桌球：比賽設定（規格 3.1）。賽別、計分（2.4 各項）、隊名與球員、第 1 局（或影片第一球）誰發誰接、標記模式、
// 影片開始時的比分、精華剪輯。新比賽與「改設定」共用；改到會影響推導的設定時提醒「比分會重算」。DOM 一律用 h()。
import { h } from './shared/dom.js';
import { DISCIPLINES, isDoubles, playersOf, defaultScoring, scoringErrors, BEST_OF_CHOICES, other } from '../sports/table-tennis/vocab.js';
import { startScoreErrors } from '../sports/table-tennis/rules.js';
import { createMatch, normStartScore, rebaseMatch, validateMatch } from '../sports/table-tennis/model.js';

/** append 的安全版：略過 null／false（DOM 的 append 會把 null 變成文字「null」）。 */
const put = (el, ...kids) => { el.append(...kids.flat(Infinity).filter(x => x != null && x !== false)); return el; };


const opt = (v, text, sel) => h('option', { value: String(v), selected: sel ? true : null }, text);
const num = (name, value, attrs = {}) => h('input', { name, type: 'number', inputmode: 'numeric', value: String(value ?? ''), ...attrs });

/**
 * 在 host 畫設定表單。o：{ match（改設定時給現有的比賽）, video（{ name, duration }，新比賽）, mode（預設的標記模式）, title, onDone(match), onCancel() }
 */
export function renderSetup(host, o = {}) {
  const cur = o.match || null;
  const m0 = cur?.meta;
  const sc0 = m0?.scoring || defaultScoring(11);
  const disc0 = m0?.discipline || 'MS';
  // 影片開始那一局的開局安排（不一定是 games[0]；第 2 輪審查第 5 項）
  const g0 = cur ? (cur.games.find(g => g.no === (m0.startScore?.game ?? 1)) || cur.games[0]) : null;
  host.textContent = '';
  const err = h('p', { class: 'err', id: 'table-tennis-setup-err', role: 'alert', hidden: true });
  const warn = h('p', { class: 'notice', hidden: true, text: '改到計分、賽別、先發或開始比分：比分與發球會依新的設定重算。' });
  const pointsSel = h('select', { name: 'points' }, opt(11, '11 分', sc0.points === 11), opt(21, '21 分（舊制，練習賽用）', sc0.points === 21), opt('custom', '自訂', ![11, 21].includes(sc0.points)));
  const customPts = num('customPoints', sc0.points, { min: 3, max: 99, hidden: [11, 21].includes(sc0.points) ? true : null, 'aria-label': '自訂每局分數' });
  const f = h('form', { class: 'table-tennis-setup', id: 'table-tennis-setup-form', novalidate: true },
    h('div', { class: 'fields' },
      h('label', { class: 'field' }, h('span', { text: '標題（可空）' }), h('input', { name: 'title', maxlength: 120, value: m0?.title ?? o.title ?? '' })),
      h('label', { class: 'field' }, h('span', { text: '日期' }), h('input', { name: 'date', type: 'date', value: m0?.date ?? new Date().toISOString().slice(0, 10) })),
      h('label', { class: 'field' }, h('span', { text: '賽事（可空）' }), h('input', { name: 'event', maxlength: 120, value: m0?.event ?? '' })),
      h('label', { class: 'field' }, h('span', { text: '賽別' }), h('select', { name: 'discipline', id: 'table-tennis-discipline' }, DISCIPLINES.map(d => opt(d.id, d.name, d.id === disc0)))),
      h('label', { class: 'field' }, h('span', { text: '標記模式' }), h('select', { name: 'mode' }, opt('shot', '逐拍（每一拍都記）', (m0?.mode ?? o.mode ?? 'shot') === 'shot'), opt('rally', '只記回合（起訖、拍數、得分方）', (m0?.mode ?? o.mode) === 'rally'))),
    ),
    h('fieldset', { class: 'table-tennis-fs' }, h('legend', { text: '計分（全部可調；不代表任何一份規則書的條文）' }),
      h('div', { class: 'fields' },
        h('label', { class: 'field' }, h('span', { text: '每局分數' }), pointsSel, customPts),
        h('label', { class: 'field' }, h('span', { text: '幾局幾勝' }), h('select', { name: 'bestOf' }, BEST_OF_CHOICES.map(b => opt(b, `${b} 局${Math.ceil(b / 2)}勝`, b === sc0.bestOf)))),
        h('label', { class: 'field' }, h('span', { text: '每人連發幾球' }), num('serveEvery', sc0.serveEvery, { min: 1, max: 10 })),
        h('label', { class: 'field' }, h('span', { text: '關鍵分門檻（任一方 ≥ 這個分數）' }), num('keyPointFrom', sc0.keyPointFrom, { min: 0, max: 99 })),
        h('label', { class: 'field' }, h('span', { text: '決勝局換邊分數' }), num('decidingSwitchAt', sc0.decidingSwitchAt, { min: 1, max: 98 })),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'expedite', checked: sc0.expedite ? true : null }), '使用輪換發球法（按「從這一球起輪換發球」才開始）'),
      ),
      h('p', { class: 'fine', text: '雙方都到「每局分數−1」後每人發 1 球、領先 2 分才贏，沒有封頂。自訂時 2×(每局分數−1) 要是每人連發球數的倍數。' })),
    h('fieldset', { class: 'table-tennis-fs' }, h('legend', { text: '隊伍與球員' }), h('div', { class: 'table-tennis-teams', id: 'table-tennis-teams' })),
    h('fieldset', { class: 'table-tennis-fs' }, h('legend', { text: '發球' }), h('div', { class: 'fields', id: 'table-tennis-first' })),
    h('details', { class: 'table-tennis-more', open: m0?.startScore || m0?.edited ? true : null },
      h('summary', { text: '影片不是從比賽開始（中途開始、精華剪輯）' }),
      h('div', { class: 'fields' },
        h('label', { class: 'field' }, h('span', { text: '影片開始時是第幾局' }), num('ssGame', m0?.startScore?.game ?? 1, { min: 1, max: 7 })),
        h('label', { class: 'field' }, h('span', { text: '之前我方贏幾局' }), num('ssGamesUs', m0?.startScore?.games?.us ?? 0, { min: 0, max: 3 })),
        h('label', { class: 'field' }, h('span', { text: '之前對方贏幾局' }), num('ssGamesOpp', m0?.startScore?.games?.opp ?? 0, { min: 0, max: 3 })),
        h('label', { class: 'field' }, h('span', { text: '這一局的比分（我方）' }), num('ssPtsUs', m0?.startScore?.points?.us ?? 0, { min: 0, max: 99 })),
        h('label', { class: 'field' }, h('span', { text: '這一局的比分（對方）' }), num('ssPtsOpp', m0?.startScore?.points?.opp ?? 0, { min: 0, max: 99 })),
        h('label', { class: 'field' }, h('span', { text: '影片開始時我方在畫面哪一邊（可空）' }), h('select', { name: 'usEnd' }, opt('', '不記', !m0?.usEndAtStart), opt('left', '左邊', m0?.usEndAtStart === 'left'), opt('right', '右邊', m0?.usEndAtStart === 'right'))),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'edited', checked: m0?.edited ? true : null }), '這段影片是精華剪輯（回合不連續，比分不推導）'),
      ),
      h('p', { class: 'fine', text: '中途開始時，上面「誰發球」指的是影片第一球的發球者與接發者；第幾球由比分推。' })),
    warn, err,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'btn primary', id: 'table-tennis-setup-ok' }, cur ? '儲存設定' : '開始標記'),
      h('button', { type: 'button', class: 'btn ghost', onclick: () => o.onCancel?.() }, '取消')),
  );
  put(host, f);
  const els = f.elements;
  pointsSel.addEventListener('change', () => {
    customPts.hidden = pointsSel.value !== 'custom';
    const p = pointsSel.value === 'custom' ? Number(customPts.value) || 11 : Number(pointsSel.value);
    const d = defaultScoring(p);
    els.serveEvery.value = d.serveEvery; els.keyPointFrom.value = d.keyPointFrom; els.decidingSwitchAt.value = d.decidingSwitchAt;
  });
  const players = (team, disc) => {
    const prev = team === 'Us' ? m0?.us : m0?.opp;
    return h('div', { class: 'table-tennis-team' },
      h('label', { class: 'field' }, h('span', { text: team === 'Us' ? '我方隊名' : '對方隊名' }), h('input', { name: `${team}Name`, maxlength: 60, value: prev?.name ?? '' })),
      playersOf(team, disc).map((id, k) => {
        const p = prev?.players?.find(x => x.id === id);
        return h('div', { class: 'table-tennis-player' },
          h('label', { class: 'field' }, h('span', { text: `${team === 'Us' ? '我方' : '對方'}球員 ${id}` }), h('input', { name: `${team}P${k}Name`, maxlength: 60, value: p?.name ?? '' })),
          h('label', { class: 'field' }, h('span', { text: '持拍手' }), h('select', { name: `${team}P${k}Hand` }, opt('R', '右手', p?.hand !== 'L'), opt('L', '左手', p?.hand === 'L'))));
      }));
  };
  const personSel = (name, teamFilter, disc, sel) => h('select', { name },
    ['Us', 'Opp'].filter(t => !teamFilter || t === teamFilter).flatMap(t => playersOf(t, disc).map(p => opt(`${t}_${p}`, `${t === 'Us' ? '我方' : '對方'} ${p}`, sel === `${t}_${p}`))));
  function drawPeople() {
    const disc = els.discipline.value;
    const teams = f.querySelector('#table-tennis-teams');
    teams.textContent = '';
    put(teams, players('Us', disc), players('Opp', disc));
    const first = f.querySelector('#table-tennis-first');
    first.textContent = '';
    const fsCode = g0 ? `${g0.firstServer.team}_${g0.firstServer.player}` : 'Us_A';
    const fs = personSel('firstServer', null, disc, fsCode);
    put(first, h('label', { class: 'field' }, h('span', { text: '第 1 局（或影片第一球）誰發球' }), fs));
    if (isDoubles(disc)) {
      const drawRecv = () => {
        const sTeam = fs.value.split('_')[0];
        const old = f.querySelector('[name=firstReceiver]');
        const keep = old?.value || (g0?.firstReceiver ? `${g0.firstReceiver.team}_${g0.firstReceiver.player}` : null);
        const sel = personSel('firstReceiver', other(sTeam), disc, keep);
        if (old) old.replaceWith(sel); else put(first, h('label', { class: 'field' }, h('span', { text: '誰先接發球' }), sel));
      };
      drawRecv();
      fs.addEventListener('change', drawRecv);
      put(first, h('p', { class: 'fine', text: '雙打：第 2 局以後的先發隊伍照規則交替，先發球員在局開始時選；先接發者由規則推。' }));
    }
  }
  drawPeople();
  els.discipline.addEventListener('change', drawPeople);
  if (cur) f.addEventListener('input', () => { warn.hidden = false; });

  f.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const disc = els.discipline.value;
    const points = pointsSel.value === 'custom' ? Math.round(Number(customPts.value)) : Number(pointsSel.value);
    const scoring = {
      points, bestOf: Number(els.bestOf.value), serveEvery: Math.round(Number(els.serveEvery.value)), keyPointFrom: Math.round(Number(els.keyPointFrom.value)),
      decidingSwitchAt: Math.round(Number(els.decidingSwitchAt.value)), expedite: !!els.expedite.checked,
    };
    const errs = scoringErrors(scoring);
    const ss = normStartScore({ game: Number(els.ssGame.value), games: { us: Number(els.ssGamesUs.value), opp: Number(els.ssGamesOpp.value) }, points: { us: Number(els.ssPtsUs.value), opp: Number(els.ssPtsOpp.value) } });
    if (!errs.length && ss) errs.push(...startScoreErrors(ss, scoring));
    if (errs.length) { err.textContent = errs.join('；'); err.hidden = false; return; }
    err.hidden = true;
    const person = (code) => { const [team, player] = String(code).split('_'); return { team, player }; };
    const pl = (team) => playersOf(team, disc).map((_, k) => ({ name: els[`${team}P${k}Name`].value.trim(), hand: els[`${team}P${k}Hand`].value }));
    const fs = person(els.firstServer.value);
    const fr = isDoubles(disc) ? person(els.firstReceiver.value) : null;
    const base = createMatch({
      discipline: disc, scoring, title: els.title.value.trim(), date: els.date.value, event: els.event.value.trim(),
      usName: els.UsName.value.trim(), oppName: els.OppName.value.trim(), usPlayers: pl('Us'), oppPlayers: pl('Opp'),
      mode: els.mode.value, video: cur ? m0.video : (o.video || null), firstServer: fs, firstReceiver: fr, startScore: ss,
      edited: !!els.edited.checked, usEndAtStart: els.usEnd.value || null, ...(cur ? { id: cur.id, now: cur.createdAt } : {}),
    });
    let out = base;
    const info = {};
    if (cur) out = rebaseMatch(cur, base, undefined, info);
    const dropped = [info.overrides ? `${info.overrides} 個手動指定的發球者` : '', info.hitters ? `${info.hitters} 個手動指定的擊球者` : '', info.games ? `${info.games} 局的先發安排` : ''].filter(Boolean);
    const note = dropped.length ? `改了設定：清掉了${dropped.join('、')}（新的設定用不到），這些改照規則推。` : '';
    // 存不進去的設定不要交出去：當場說明原因（第 1 輪審查第 3 項）
    const v = validateMatch(JSON.parse(JSON.stringify(out)));
    if (!v.ok) { err.textContent = `這個設定存不起來：${v.errors.slice(0, 3).join('；')}`; err.hidden = false; return; }
    o.onDone?.(out, note);
  });
  return f;
}
