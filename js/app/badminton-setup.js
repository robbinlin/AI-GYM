// 比賽設定（規格 7.2）：賽別、計分制、關鍵分門檻、隊名與球員名稱、第一局誰先發誰先接、標記模式。
// 新比賽用 createMatch；改既有比賽用 updateMeta／setGameStart。改到會影響推導的設定（發球順序、計分制）時，
// 先提醒「比分會重算」再存。雙打與單打的球員代碼不同，已經有回合時不允許在兩者之間切換（否則逐拍的擊球者會失效）。
import { DISCIPLINES, SCORING, isDoubles, playersOf, MODES } from '../sports/badminton/vocab.js';
import { createMatch, updateMeta, setGameStart } from '../sports/badminton/model.js';
import { $, h } from './badminton-dom.js';

/**
 * opts：{ match（既有比賽，新比賽為 null）, video（{name,duration}｜null）, onDone(match), onCancel(), auto（自動分析用：一定逐拍、按鈕改成「開始分析」）}
 */
export function renderSetup(opts) {
  const host = $('#bm-setup-host');
  host.textContent = '';
  const m = opts.match;
  const meta = m?.meta;
  const g1 = m?.games.find(g => g.no === 1);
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
    h('h3', {}, '第一局開局'),
    h('div', { class: 'fields' },
      field('先發球', serverSel, '從右發球區發球。'),
      field('先接發', recvSel, '站在對方的右發球區。之後各局預設由上一局的贏方先發。')),
    ...(opts.auto ? [h('p', { class: 'fine', id: 'bm-setup-auto-note' }, '自動分析會逐拍產生紀錄。賽別決定要找 2 位還是 4 位球員；第一局的發球安排只用來核對，實際的發球方以影片裡判斷的為準。')]
      : [h('h3', {}, '標記方式'), modeBox, h('p', { class: 'fine' }, '逐拍：每一拍記球種與落點，可以看完整的戰術統計與 3D 重播。只記回合：每一分只記得分方、結局與拍數，比較快。之後都可以回來改。')]),
  );
  const warn = h('div', { class: 'notice', id: 'bm-setup-warn', hidden: true });
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  f.append(warn, err, h('div', { class: 'actions' },
    h('button', { type: 'submit', class: 'btn primary', id: 'bm-setup-save' }, opts.auto ? '開始分析' : m ? '儲存設定' : '開始記錄'),
    h('button', { type: 'button', class: 'btn ghost', onclick: () => opts.onCancel() }, '取消')));
  host.append(f);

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
    };
  }
  /** 會不會讓比分或發球重算。 */
  function affects(o) {
    if (!m || !hasRallies) return false;
    return o.points !== meta.scoring.points || o.keyPointFrom !== meta.scoring.keyPointFrom
      || o.firstServer.team !== g1.firstServer.team || o.firstServer.player !== g1.firstServer.player
      || o.firstReceiver.team !== g1.firstReceiver.team || o.firstReceiver.player !== g1.firstReceiver.player;
  }
  function refreshWarn() {
    const o = read();
    warn.hidden = !affects(o);
    warn.textContent = '';
    if (!warn.hidden) warn.append(h('b', {}, '比分與發球會重算'), `你改了計分制、關鍵分門檻或開局的發球安排。已記的 ${m.rallies.length} 個回合會用新設定重新推算比分、發球與統計（回合本身不會被刪掉，可以再改回來）。`);
  }
  f.addEventListener('input', (e) => { if (['usA', 'usB', 'opp1', 'opp2'].includes(e.target?.name)) refreshPlayers(); else refreshWarn(); });
  f.addEventListener('change', (e) => { if (e.target === discSel || e.target === serverSel) refreshPlayers(); else refreshWarn(); });
  refreshPlayers();

  function save() {
    const o = read();
    err.hidden = true;
    if (o.firstServer.team === o.firstReceiver.team) { err.textContent = '先發球和先接發要是不同隊。'; err.hidden = false; return; }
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
    });
    next = setGameStart(next, 1, o.firstServer, o.firstReceiver);
    opts.onDone(next);
  }
  return { read };
}
