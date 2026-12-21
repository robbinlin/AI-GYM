// 比賽設定（規格 7.2）：賽別、計分制、關鍵分門檻、隊名與球員名稱、第一局誰先發誰先接、標記模式。
// 新比賽用 createMatch；改既有比賽用 updateMeta／setGameStart。改到會影響推導的設定（發球順序、計分制）時，
// 先提醒「比分會重算」再存。雙打與單打的球員代碼不同，已經有回合時不允許在兩者之間切換（否則逐拍的擊球者會失效）。
import { DISCIPLINES, SCORING, isDoubles, playersOf, MODES } from '../sports/badminton/vocab.js';
import { createMatch, updateMeta, setGameStart, normStartScore } from '../sports/badminton/model.js';
import { startScoreErrors, scoringOf } from '../sports/badminton/rules.js';
import { $, h } from './badminton-dom.js';

/**
 * opts：{ match（既有比賽，新比賽為 null）, video（{name,duration}｜null）, onDone(match), onCancel(), auto（自動分析用：一定逐拍、按鈕改成「開始分析」）}
 */
export function renderSetup(opts) {
  const host = $('#bm-setup-host');
  host.textContent = '';
  const m = opts.match;
  const meta = m?.meta;
  const ss0 = meta?.startScore || null;   // 影片開始時的比分（沒有＝第 1 局 0-0）
  const g1 = m?.games.find(g => g.no === (ss0?.game ?? 1));
  const hasRallies = !!m?.rallies.length;
  $('#bm-setup-title').textContent = m ? '比賽設定' : '新比賽';
  const f = h('form', { class: 'bm-setup', autocomplete: 'off', onsubmit: (e) => { e.preventDefault(); save(); } });
  const field = (label, input, note) => h('label', { class: 'field' }, h('span', {}, label), input, note ? h('small', {}, note) : null);
  const text = (name, value, ph) => h('input', { type: 'text', name, value: value ?? '', placeholder: ph || '', maxlength: '60' });
  const select = (name, options, value) => h('select', { name }, ...options.map(([v, l, dis]) => h('option', { value: v, selected: String(value) === String(v) ? true : null, disabled: dis ? true : null }, l)));

  const curDbl = meta ? isDoubles(meta.discipline) : true;
  const discSel = select('discipline', DISCIPLINES.map(d => [d.id, d.name, hasRallies && d.doubles !== curDbl]), meta?.discipline ?? 'WD');
  const ptsSel = select('points', Object.values(SCORING).map(s => [s.points, s.name]), meta?.scoring.points ?? 21);
  const kpIn = h('input', { type: 'number', name: 'keyPointFrom', inputmode: 'numeric', min: '0', max: '29', value: meta?.scoring.keyPointFrom ?? 15 });
  ptsSel.addEventListener('change', () => { kpIn.value = SCORING[ptsSel.value].keyPointFrom; });

  const us = meta?.us, opp = meta?.opp;
  const pname = (t, id) => t?.players.find(p => p.id === id)?.name ?? '';
  const serverSel = h('select', { name: 'firstServer' }), recvSel = h('select', { name: 'firstReceiver' });
  // 影片開始時的比分：影片不是從比賽一開始拍（或只剪了一段）時填，比分、發球站位與 Set_Score 從這裡接著算
  const num = (name, value, label) => h('input', { type: 'number', name, inputmode: 'numeric', min: '0', max: '30', step: '1', value: String(value ?? 0), 'aria-label': label });
  const ssGame = select('ssGame', [[1, '第 1 局'], [2, '第 2 局'], [3, '第 3 局']], ss0?.game ?? 1);
  const ssPrev = select('ssPrev', [['Us', '我方'], ['Opp', '對方']], ss0?.games?.opp > ss0?.games?.us ? 'Opp' : 'Us');
  const ssPrevField = field('第 1 局的贏方', ssPrev);
  const ssUs = num('ssUs', ss0?.points.us, '我方分數'), ssOpp = num('ssOpp', ss0?.points.opp, '對方分數');
  // 精華剪輯（回合之間不連續）：得分方不能從下一回合的發球方推，比分也不能累計
  const editedIn = h('input', { type: 'checkbox', name: 'edited', id: 'bm-setup-edited', checked: meta?.edited === true ? true : null });
  const editedBox = h('label', { class: 'check bm-edited' }, editedIn, '這段影片是精華剪輯（回合之間不連續）');
  const startHead = h('h3', {}, '第一局開局');
  const serverNote = h('small', {}, '從右發球區發球。'), recvNote = h('small', {}, '站在對方的右發球區。之後各局預設由上一局的贏方先發。');
  const modeBox = h('div', { class: 'bm-choices', role: 'radiogroup', 'aria-label': '標記模式' },
    ...Object.entries(MODES).map(([k, l]) => h('label', { class: 'bm-radio' }, h('input', { type: 'radio', name: 'mode', value: k, checked: (meta?.mode ?? 'shot') === k ? true : null }), l)));

  f.append(
    h('div', { class: 'fields' },
      field('比賽名稱', text('title', meta?.title, '例如：校際盃 女雙 八強')),
      field('日期', h('input', { type: 'date', name: 'date', value: meta?.date || new Date().toISOString().slice(0, 10) })),
      field('賽事／備註', text('event', meta?.event)),
      field('賽別', discSel, hasRallies ? '已經有回合，只能在雙打之間或單打之間切換。' : null),
      field('計分制', ptsSel),
      field('關鍵分門檻', kpIn, '任一方分數到這個分數以上的回合算關鍵分。')),
    h('h3', {}, '我方'),
    h('div', { class: 'fields' },
      field('隊名', text('usName', us?.name, '我方')),
      field('球員 A', text('usA', pname(us, 'A'), '名稱（可不填）')),
      h('div', { 'data-dbl': '' }, field('球員 B', text('usB', pname(us, 'B'), '名稱（可不填）')))),
    h('h3', {}, '對方'),
    h('div', { class: 'fields' },
      field('隊名', text('oppName', opp?.name, '對方')),
      field('球員 1', text('opp1', pname(opp, '1'), '名稱（可不填）')),
      h('div', { 'data-dbl': '' }, field('球員 2', text('opp2', pname(opp, '2'), '名稱（可不填）')))),
    h('h3', {}, '影片開始時的比分'),
    h('div', { class: 'fields bm-startscore', id: 'bm-startscore' },
      field('局數', ssGame),
      ssPrevField,
      h('label', { class: 'field' }, h('span', {}, '這一局的比分（我方：對方）'), h('span', { class: 'bm-ss-pts' }, ssUs, h('b', {}, '：'), ssOpp))),
    h('p', { class: 'fine' }, '影片從比賽中途開始（例如只剪了一段）時填這裡；從頭拍的比賽維持第 1 局 0：0。之後的比分、發球站位、統計與匯出的 Set_Score 都從這個比分接著算。'),
    editedBox,
    h('p', { class: 'fine', id: 'bm-setup-edited-note' }, '精彩片段、集錦這類影片，前後兩個回合在比賽裡不一定相連（比分會跳）。勾選後不會從下一回合推得分方、不累計比分（顯示「比分未記錄」），每一回合的發球方以畫面為準；得分方請自己填。'),
    startHead,
    h('div', { class: 'fields' },
      h('label', { class: 'field' }, h('span', {}, '先發球'), serverSel, serverNote),
      h('label', { class: 'field' }, h('span', {}, '先接發'), recvSel, recvNote)),
    ...(opts.auto ? [h('p', { class: 'fine', id: 'bm-setup-auto-note' }, '自動分析會逐拍產生紀錄。賽別決定要找 2 位還是 4 位球員；第一局的發球安排只用來核對，實際的發球方以影片裡判斷的為準。')]
      : [h('h3', {}, '標記方式'), modeBox, h('p', { class: 'fine' }, '逐拍：每一拍記球種與落點，可以看完整的戰術統計與 3D 重播。只記回合：每一分只記得分方、結局與拍數，比較快。之後都可以回來改。')]),
  );
  const warn = h('div', { class: 'notice', id: 'bm-setup-warn', hidden: true });
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  f.append(warn, err, h('div', { class: 'actions' },
    h('button', { type: 'submit', class: 'btn primary', id: 'bm-setup-save' }, opts.auto ? '開始分析' : m ? '儲存設定' : '開始記錄'),
    h('button', { type: 'button', class: 'btn ghost', onclick: () => opts.onCancel() }, '取消')));
  host.append(f);

  /** 開始比分的欄位：第 2 局才問第 1 局的贏方；不是 0-0 開始時，「開局」改成「影片第一球」。 */
  function refreshStart() {
    const g = +ssGame.value;
    ssPrevField.hidden = g !== 2;
    const def = g === 1 && !(+ssUs.value) && !(+ssOpp.value);
    startHead.textContent = def ? '第一局開局' : '影片第一球';
    serverNote.textContent = def ? '從右發球區發球。' : '依發球方目前分數的奇偶，站右（偶數）或左（奇數）發球區。';
    recvNote.textContent = def ? '站在對方的右發球區。之後各局預設由上一局的贏方先發。' : '站在和發球者同名的那一區（斜對角）。';
  }
  function refreshPlayers() {
    const disc = discSel.value, dbl = isDoubles(disc);
    for (const e of f.querySelectorAll('[data-dbl]')) e.hidden = !dbl;
    const nm = (team, id) => { const v = f.elements[team === 'Us' ? `us${id}` : `opp${id}`]?.value?.trim(); return `${team === 'Us' ? '我方' : '對方'} ${id}${v ? `（${v}）` : ''}`; };
    const all = ['Us', 'Opp'].flatMap(t => playersOf(t, disc).map(p => [`${t}:${p}`, nm(t, p)]));
    const prevS = serverSel.value || (g1 ? `${g1.firstServer.team}:${g1.firstServer.player}` : 'Us:A');
    serverSel.textContent = '';
    for (const [v, l] of all) serverSel.append(h('option', { value: v, selected: v === prevS ? true : null }, l));
    if (!serverSel.value) serverSel.value = all[0][0];
    const sTeam = serverSel.value.split(':')[0];
    const prevR = recvSel.value || (g1 ? `${g1.firstReceiver.team}:${g1.firstReceiver.player}` : '');
    recvSel.textContent = '';
    for (const [v, l] of all.filter(([v]) => !v.startsWith(sTeam + ':'))) recvSel.append(h('option', { value: v, selected: v === prevR ? true : null }, l));
    refreshWarn();
  }
  function read() {
    const v = (k) => f.elements[k]?.value?.trim() ?? '';
    const [st, sp] = serverSel.value.split(':'), [rt, rp] = recvSel.value.split(':');
    const kp = parseInt(v('keyPointFrom'), 10);
    return {
      title: v('title'), date: v('date'), event: v('event'), discipline: discSel.value, points: +ptsSel.value,
      keyPointFrom: Number.isFinite(kp) && kp >= 0 ? kp : SCORING[+ptsSel.value].keyPointFrom,
      usName: v('usName'), oppName: v('oppName'), usPlayers: [v('usA'), v('usB')], oppPlayers: [v('opp1'), v('opp2')],
      firstServer: { team: st, player: sp }, firstReceiver: { team: rt, player: rp },
      mode: !opts.auto && f.querySelector('input[name="mode"]:checked')?.value === 'rally' ? 'rally' : 'shot',
      startScore: readStart(),
      edited: editedIn.checked,
    };
  }
  function readStart() {
    const g = +ssGame.value;
    const games = g === 1 ? { us: 0, opp: 0 } : g === 3 ? { us: 1, opp: 1 } : ssPrev.value === 'Us' ? { us: 1, opp: 0 } : { us: 0, opp: 1 };
    const int = (el) => (el.value.trim() === '' ? 0 : Number(el.value));
    return normStartScore({ game: g, games, points: { us: int(ssUs), opp: int(ssOpp) } });
  }
  /** 會不會讓比分或發球重算。 */
  function affects(o) {
    if (!m || !hasRallies) return false;
    return o.points !== meta.scoring.points || o.edited !== (meta.edited === true) || JSON.stringify(o.startScore) !== JSON.stringify(normStartScore(meta.startScore)) || o.keyPointFrom !== meta.scoring.keyPointFrom
      || o.firstServer.team !== g1.firstServer.team || o.firstServer.player !== g1.firstServer.player
      || o.firstReceiver.team !== g1.firstReceiver.team || o.firstReceiver.player !== g1.firstReceiver.player;
  }
  function refreshWarn() {
    const o = read();
    warn.hidden = !affects(o);
    warn.textContent = '';
    if (!warn.hidden) warn.append(h('b', {}, '比分與發球會重算'), `你改了計分制、關鍵分門檻、開始比分、精華剪輯或開局的發球安排。已記的 ${m.rallies.length} 個回合會用新設定重新推算比分、發球與統計（回合本身不會被刪掉，可以再改回來）。`);
  }
  f.addEventListener('input', (e) => { if (['usA', 'usB', 'opp1', 'opp2'].includes(e.target?.name)) refreshPlayers(); else { refreshStart(); refreshWarn(); } err.hidden = true; });
  f.addEventListener('change', (e) => { if (e.target === discSel || e.target === serverSel) refreshPlayers(); else { refreshStart(); refreshWarn(); } });
  refreshPlayers(); refreshStart();

  function save() {
    const o = read();
    err.hidden = true;
    if (o.firstServer.team === o.firstReceiver.team) { err.textContent = '先發球和先接發要是不同隊。'; err.hidden = false; return; }
    if (o.startScore) {
      const es = startScoreErrors(o.startScore, scoringOf({ meta: { scoring: { points: o.points } } }));
      if (es.length) { err.textContent = es.join('；'); err.hidden = false; return; }
    }
    if (!m) {
      opts.onDone(createMatch({ ...o, video: opts.video || null }));
      return;
    }
    if (affects(o) && !window.confirm('已記的回合會用新設定重新推算比分與發球，確定嗎？')) return;
    const players = (team, names) => playersOf(team, o.discipline).map((id, k) => ({ id, name: names[k] || '' }));
    let next = updateMeta(m, {
      title: o.title, date: o.date, event: o.event, discipline: o.discipline, mode: o.mode,
      scoring: { points: o.points, keyPointFrom: o.keyPointFrom },
      us: { name: o.usName, players: players('Us', o.usPlayers) }, opp: { name: o.oppName, players: players('Opp', o.oppPlayers) },
      startScore: o.startScore, edited: o.edited,
    });
    next = setGameStart(next, o.startScore?.game ?? 1, o.firstServer, o.firstReceiver);
    opts.onDone(next);
  }
  return { read };
}
