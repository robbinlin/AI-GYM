// 匹克球自動分析的結果畫面（docs/SPORTS_SCIENCE_SPEC.md C.2）：影片和 3D 重播左右並排同步、四位球員的數字、搭檔間距、
// 回合工作／休息、併入標記；另外是標記分析頁上的「自動分析（位置）」一區（到網前兩種版本並列）。
// 每個數字都經過閘門表（auto-gates.js）與 estimate-view.js 的 estEl（「估計」標籤、±、公式）。**不畫球**：3D 裡只有人工標了落點的拍
// 才有「示意」弧線（預設關掉）。只描述位置：不判斷是否截擊、誰擊球、球種。樣式是行內樣式（css/pickleball.css 這一輪不能改，見 calib）。
import { h } from './shared/dom.js';
import { estEl } from './shared/estimate-view.js';
import { createCourtViewer, createCourt2d, PRESETS } from './shared/court-viewer3d.js';
import { viewerCourt } from '../sports/pickleball/court.js';
import { autoMetrics, LOAD_ZONES, WIDE_GAP } from '../sports/pickleball/auto-metrics.js';
import { buildReplay, sampleAt, arcAt, kitchenCompare, taggedRallies } from '../sports/pickleball/auto-merge.js';
import { PLAYER_CODES, PLAYER_NAME } from '../sports/pickleball/auto-analyze.js';

export const COLORS = { Us0: 0xEE6C4D, Us1: 0xF2A65A, Opp0: 0x2FAFC0, Opp1: 0x7BD389 };
const css = (n) => `#${n.toString(16).padStart(6, '0')}`;
const NOTICE = '自動結果是估計，可能有誤。只量球員腳點的位置：不畫球，也不判斷誰擊球、球種或是否截擊。';
const clock = (t) => { if (!Number.isFinite(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
const card = (title, ...kids) => h('section', { class: 'card', 'data-auto-sec': title, style: { display: 'grid', gap: '8px' } }, h('h3', {}, title), ...kids);
const table = (head, rows, id) => h('div', { style: { overflowX: 'auto', maxWidth: '100%' } }, h('table', { id, style: { borderCollapse: 'collapse', width: '100%', fontSize: '14px' } },
  h('thead', {}, h('tr', {}, head.map(x => h('th', { style: { textAlign: 'left', padding: '4px 6px', borderBottom: '1px solid var(--line, #345)', whiteSpace: 'nowrap' } }, x)))),
  h('tbody', {}, rows.map(r => h('tr', {}, r.map(x => h('td', { style: { padding: '4px 6px', borderBottom: '1px solid var(--line, #234)', verticalAlign: 'top' } }, x)))))));
const dot = (code) => h('span', { 'aria-hidden': 'true', style: { display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%', background: css(COLORS[code]), marginRight: '6px' } });
/** 閘門表裡隱藏的項目：estEl 回傳 null → 這一格空著（不顯示「0」）。 */
const cell = (e, o) => estEl(e, o) ?? '';

/**
 * 結果畫面。o：{ result（autoMetrics 吃的形狀）, record, match（併入的標記紀錄，可以是 null）, url（影片，可以是 null）,
 *   videoName, simulated, matches:[{ id, title, date }]（裝置上的標記紀錄）, onMerge(targetId|null), onClose() }。
 * 回傳 { dispose, viewer, setTime }。
 */
export function renderResults(host, o) {
  const res = o.result;
  const am = autoMetrics(res);
  host.textContent = '';
  const wrap = h('div', { class: 'pickleball-auto-results', id: 'pickleball-auto-results', style: { display: 'grid', gap: '12px', maxWidth: '100%' } });
  host.append(wrap);
  wrap.append(h('h2', {}, `自動分析：${o.videoName || '（沒有影片名稱）'}`, o.simulated ? h('span', { class: 'fine', style: { marginLeft: '8px', padding: '1px 6px', border: '1px solid var(--amber, #e0a93b)', borderRadius: '6px' } }, '模擬資料') : null),
    h('p', { id: 'pickleball-auto-notice', role: 'note', style: { margin: 0, padding: '6px 10px', borderLeft: '3px solid var(--amber, #e0a93b)', background: 'var(--panel, rgba(255,255,255,0.03))' } }, NOTICE),
    ...(res.warnings?.length || am.notes.length ? [h('ul', { class: 'fine', id: 'pickleball-auto-warnings' }, [...am.notes, ...res.warnings].map(w => h('li', {}, w)))] : []));

  // ---------- 影片與 3D 重播 ----------
  let replay = buildReplay(res, o.match);   // 落點圈（end）預設不畫：和示意弧線一起由勾選打開
  const vid = o.url ? h('video', { src: o.url, controls: true, muted: true, playsinline: true, preload: 'auto', id: 'pickleball-auto-video', style: { width: '100%', display: 'block', borderRadius: '8px', background: '#000' } }) : null;
  const v3 = h('div', { id: 'pickleball-auto-3d', style: { position: 'relative', width: '100%', height: '320px', borderRadius: '8px', overflow: 'hidden', background: 'var(--bg, #070d13)' } });
  const panes = h('div', { style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))' } },
    vid || h('div', { class: 'fine', style: { display: 'grid', placeItems: 'center', minHeight: '120px', border: '1px dashed var(--line, #345)', borderRadius: '8px' } }, '模擬資料沒有影片，只有 3D 重播。'), v3);
  const t0 = replay.t0, t1 = Math.max(t0 + 0.1, replay.duration);
  const slider = h('input', { type: 'range', min: String(t0), max: String(t1), step: '0.04', value: String(t0), id: 'pickleball-auto-time', 'aria-label': '重播時間', style: { flex: '1 1 160px' } });
  const tLabel = h('span', { class: 'clock', id: 'pickleball-auto-clock' }, clock(t0));
  const playBtn = h('button', { type: 'button', class: 'btn small', id: 'pickleball-auto-play' }, '播放');
  const presetRow = h('div', { class: 'transport wrap', role: 'group', 'aria-label': '視角' }, Object.entries(PRESETS).map(([k, label]) => h('button', { type: 'button', class: 'btn small ghost', 'data-preset': k, onclick: () => viewer?.setPreset(k) }, label)));
  const legend = h('div', { class: 'fine', id: 'pickleball-auto-legend', style: { display: 'flex', flexWrap: 'wrap', gap: '10px' } }, PLAYER_CODES.map(c => h('span', {}, dot(c), PLAYER_NAME[c])));
  const arcsBox = replay.shots.length ? h('label', { class: 'check', id: 'pickleball-auto-arcs-label' }, h('input', { type: 'checkbox', id: 'pickleball-auto-arcs', onchange: (e) => { const on = e.target.checked; replay = buildReplay(res, o.match, { marks: on }); viewer?.setReplay(replay); viewer?.setShowAll(on); setTime(tNow); } }),
    `顯示人工標記落點的示意弧線與落點圈（${replay.shots.length} 拍）：示意，依你標的落點格（格子中心）畫的，不是偵測到的球路或落點`) : h('p', { class: 'fine' }, '球沒有被偵測，所以重播裡沒有球；併入標記紀錄、標了落點之後，可以顯示人工標記落點的示意弧線。');
  wrap.append(card('影片與 3D 重播', panes, h('div', { class: 'transport wrap', style: { alignItems: 'center' } }, playBtn, slider, tLabel), presetRow, legend, arcsBox,
    h('p', { class: 'fine' }, '3D 裡的人是追蹤到的腳點位置（估計），身高與姿勢是固定的示意。')));
  let viewer = null;
  const vopts = { court: viewerCourt(), sample: sampleAt, ballOn: arcAt, colors: COLORS, names: PLAYER_NAME };
  try { viewer = createCourtViewer(v3, vopts) || createCourt2d(v3, vopts); } catch (e) { console.error(e); viewer = createCourt2d(v3, vopts); }
  viewer?.setReplay(replay);
  let tNow = t0, raf = 0, playing = false, last = 0;
  const setTime = (t) => { tNow = Math.max(t0, Math.min(t1, t)); slider.value = String(tNow); tLabel.textContent = clock(tNow); viewer?.setTime(tNow); };
  setTime(t0);
  // 有影片：3D 跟著影片的時間；沒有影片：自己的時鐘
  if (vid) {
    const follow = () => { setTime(vid.currentTime); if (!vid.paused) raf = requestAnimationFrame(follow); };
    // 影片從分析片段的起點開始（3D 和影片在同一個時刻）
    vid.addEventListener('loadedmetadata', () => { if (vid.currentTime < t0) vid.currentTime = t0; }, { once: true });
    vid.addEventListener('play', () => { playBtn.textContent = '暫停'; cancelAnimationFrame(raf); raf = requestAnimationFrame(follow); });
    vid.addEventListener('pause', () => { playBtn.textContent = '播放'; setTime(vid.currentTime); });
    vid.addEventListener('seeked', () => setTime(vid.currentTime));
    slider.addEventListener('input', () => { vid.currentTime = +slider.value; setTime(+slider.value); });
    playBtn.addEventListener('click', () => (vid.paused ? vid.play().catch(() => {}) : vid.pause()));
  } else {
    const tick = (now) => { if (!playing) return; const dt = last ? (now - last) / 1000 : 0; last = now; setTime(tNow + dt); if (tNow >= t1) { playing = false; playBtn.textContent = '播放'; return; } raf = requestAnimationFrame(tick); };
    slider.addEventListener('input', () => setTime(+slider.value));
    playBtn.addEventListener('click', () => { playing = !playing; playBtn.textContent = playing ? '暫停' : '播放'; last = 0; if (playing) { if (tNow >= t1) setTime(t0); raf = requestAnimationFrame(tick); } });
  }

  // ---------- 四位球員 ----------
  const pp = am.perPlayer;
  const posCell = (p) => (p.position.level === 'hidden' ? '' : p.position.show ? h('span', { class: 'est est-estimate', 'data-level': 'estimate', title: p.position.note }, `約 ± ${p.position.value.toFixed(2)} m`, h('span', { class: 'est-tag' }, '估計')) : h('span', { class: 'est est-na' }, p.position.reason));
  const kv = (label, value) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', padding: '3px 0', borderBottom: '1px solid var(--line, #234)' } }, h('span', { class: 'fine' }, label), h('span', { style: { textAlign: 'right', maxWidth: '100%' } }, value));
  const pcard = (c) => h('div', { 'data-player': c, style: { border: '1px solid var(--line, #345)', borderRadius: '8px', padding: '8px 10px', minWidth: 0 } },
    h('div', { style: { fontWeight: '600' } }, dot(c), pp[c].name), pp[c].lowConf ? h('div', { class: 'fine', style: { color: 'var(--amber, #e0a93b)' } }, `信心低：${pp[c].why.join('；')}`) : null,
    kv('位置不確定度（只含像素雜訊）', posCell(pp[c])),
    ...(pp[c].kitchen.swapHidden ? [h('p', { class: 'fine', 'data-totals-only': '1', style: { margin: '4px 0 0' } }, '進入非截擊區、停留、到網前、移動距離：只看兩人合計（上面）。')] : [
      kv('進入非截擊區', cell(pp[c].kitchen, { digits: 0, errDigits: 1, unit: '次', name: `${pp[c].name}進入非截擊區` })),
      kv('每次停留', cell(pp[c].dwell, { digits: 1, unit: '秒', name: `${pp[c].name}每次停留` })),
      kv('到網前（中位數）', cell(pp[c].toNet, { digits: 1, unit: '秒', name: `${pp[c].name}到網前` })),
      kv('移動距離', cell(pp[c].dist, { digits: 0, errDigits: 1, unit: 'm', name: `${pp[c].name}移動距離` }))]));
  const tm = am.teams;
  const teamCard = (team) => { const t = tm[team]; if (!t) return null; return h('div', { 'data-team-total': team, style: { border: '1px solid var(--line, #345)', borderRadius: '8px', padding: '8px 10px', minWidth: 0 } },
    h('div', { style: { fontWeight: '600' } }, `${team === 'Us' ? '我方' : '對方'}兩人合計`), t.far ? h('div', { class: 'fine', style: { color: 'var(--amber, #e0a93b)' } }, '信心低：在遠端半場（位置誤差大，距離常偏高）') : null,
    kv('進入非截擊區', cell(t.kitchen, { digits: 0, errDigits: 1, unit: '次' })), kv('移動距離', cell(t.dist, { digits: 0, errDigits: 1, unit: 'm' })),
    h('p', { class: 'fine', style: { margin: '4px 0 0' } }, `追蹤可能把同隊兩人對調${t.risk ? `（這段影片裡兩人靠得很近 ${t.risk} 次）` : ''}，而且身分還沒有在真實影片上驗證過，所以只看兩人合計。`)); };
  wrap.append(card('兩隊合計',
    h('div', { id: 'pickleball-auto-teams', style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))' } }, teamCard('Us'), teamCard('Opp'))));
  wrap.append(card('四位球員',
    h('p', { class: 'fine', id: 'pickleball-auto-identity' }, '「甲」是分析片段開始時站在那一隊左邊（從那一隊自己的半場看）的人，「乙」是另一位。程式不知道誰是誰，而且同隊兩人靠近或交叉跑位時，兩條軌跡可能對調，所以「甲」的數字可能一部分是另一個人的。'),
    h('div', { id: 'pickleball-auto-players', style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))' } }, PLAYER_CODES.map(pcard)),
    h('p', { class: 'fine' }, `進入非截擊區：腳點離網小於 1.83 m 才算進去、大於 2.43 m 才算出來（非截擊區線 2.13 m ± 0.3 m 的遲滯，在線上來回不會重複算）；只在回合裡算。這裡只描述腳點的位置，是不是截擊、腳有沒有踩線，單一鏡頭判斷不了，不做判斷。到網前：回合開始後第一次到非截擊區線前 0.5 m 以內。`),
    h('p', { class: 'fine' }, '遠端半場的球員離鏡頭遠，位置誤差大、移動距離常偏高，標「信心低」。距離的 ± 含合成測試校正的模型誤差（近端約 11 %、遠端約 16 %），真實影片上還沒有驗證。')));
  wrap.append(card('速度區間（秒，兩人合計，暫定的門檻）',
    table(['隊（兩人合計）', ...pp.Us0.zones.map(z => (z.to === Infinity ? `≥ ${z.from} m/s` : `${z.from}–${z.to} m/s`))], ['Us', 'Opp'].filter(t => tm[t]).map(t => [`${t === 'Us' ? '我方' : '對方'}${tm[t].far ? '（信心低）' : ''}`, ...tm[t].zones.map(z => cell(z.time, { digits: 0, errDigits: 1, unit: '秒' }))]), 'pickleball-auto-zones'),
    h('p', { class: 'fine' }, `門檻 ${LOAD_ZONES.join('、')} m/s 沿用羽球外部負荷的暫定值（沒有匹克球的共識）；含回合之間的走動。加減速與高速衝刺的次數沒有驗證，不顯示。`)));

  // ---------- 搭檔間距 ----------
  const tcard = (team) => { const p = am.partners[team]; return h('div', { 'data-team': team, style: { border: '1px solid var(--line, #345)', borderRadius: '8px', padding: '8px 10px', minWidth: 0 } }, h('div', { style: { fontWeight: '600' } }, team === 'Us' ? '我方' : '對方'),
    ...(p ? [kv('橫向間距（中位數）', cell(p.lateral, { digits: 1, unit: 'm' })), kv('縱向落差（中位數）', cell(p.depth, { digits: 1, unit: 'm' })), kv(`兩人直線距離 > ${WIDE_GAP} m 的時間`, cell(p.wide, { digits: 0, unit: '%' })), kv('兩人都在非截擊區線後 1 m 內', cell(p.together, { digits: 0, unit: '%' }))] : [h('p', { class: 'fine' }, '兩人同時有位置的時刻太少。')])); };
  wrap.append(card('搭檔間距（回合裡）',
    h('div', { id: 'pickleball-auto-partners', style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))' } }, tcard('Us'), tcard('Opp')),
    h('p', { class: 'fine' }, `間距 ${WIDE_GAP} m 是暫定的參考，不是好壞的門檻。點「公式」可以看第 10–90 百分位與算法。`)));

  // ---------- 回合 ----------
  const wr = am.workRest;
  const rallyList = res.rallies.length ? h('ol', { class: 'fine', id: 'pickleball-auto-rallies' }, res.rallies.map(r => h('li', {}, h('button', { type: 'button', class: 'btn small ghost', 'data-t': String(r.tStart), onclick: () => { if (vid) vid.currentTime = r.tStart; setTime(r.tStart); } },
    `${clock(r.tStart)}–${clock(r.tEnd)}（${(r.tEnd - r.tStart).toFixed(1)} 秒${r.hits ? `、約 ${r.hits} 拍` : ''}）`), h('span', { style: { marginLeft: '6px' } }, '建議')))) : h('p', { class: 'fine' }, '沒有找到回合。');
  wrap.append(card('回合（自動切分，建議）', rallyList,
    wr.meanRally ? table(['平均回合時間', '平均休息', '工作／休息比', '有效比賽時間', '回合密度'], [[cell(wr.meanRally, { digits: 1, unit: '秒' }), cell(wr.meanRest, { digits: 1, unit: '秒' }), cell(wr.ratio, { digits: 2 }), cell(wr.effective, { digits: 0, unit: '%' }), cell(wr.density, { digits: 1, unit: '回合／分' })]], 'pickleball-auto-workrest') : h('p', { class: 'fine' }, '回合少於 2 個，回合工作／休息不顯示。'),
    h('p', { class: 'fine' }, '回合切分沿用羽球自動分析的做法（換成匹克球的發球站位），在真實的匹克球影片上還沒有驗證；每個邊界約 ± 0.5 秒。')));

  // ---------- 併入標記 ----------
  if (o.onMerge) {
    const sel = h('select', { id: 'pickleball-auto-merge-target' }, h('option', { value: '' }, '新的標記紀錄'), (o.matches || []).map(m => h('option', { value: m.id, selected: o.record?.matchId === m.id ? true : null }, `${m.title || '（沒有標題）'}${m.date ? `　${m.date}` : ''}`)));
    wrap.append(card('併入標記紀錄',
      h('p', { class: 'fine' }, '把自動切分的回合邊界併到標記紀錄：沒有對應的回合會新增一個「沒有得分方」的回合（請自己填得分方）；已經有的回合只補缺的時間，你填的東西都不會改。球員的位置另外存在這台裝置上，標記的分析頁會多一區「自動分析（位置）」。'),
      h('div', { class: 'transport wrap' }, h('label', { class: 'field inline' }, h('span', {}, '併到'), sel),
        h('button', { type: 'button', class: 'btn primary', id: 'pickleball-auto-merge', onclick: () => o.onMerge(sel.value || null) }, '併入並打開標記'))));
  }
  wrap.append(h('div', { class: 'transport' }, h('button', { type: 'button', class: 'btn', id: 'pickleball-auto-close', onclick: () => o.onClose?.() }, '回首頁')));

  return {
    viewer, setTime, metrics: am, get replay() { return replay; },
    dispose() { cancelAnimationFrame(raf); playing = false; try { viewer?.dispose(); } catch { /* 忽略 */ } if (vid) { vid.pause(); vid.removeAttribute('src'); try { vid.load(); } catch { /* 忽略 */ } } host.textContent = ''; },
  };
}

/**
 * 標記分析頁上的「自動分析（位置）」一區：用人工標記的回合時間（工作／休息是量測）、每位球員的非截擊區與到網前、搭檔間距、
 * 到網前兩種版本並列（不一致時提示）。H：標記介面的小元件（section、table…）；onOpen()：打開完整的結果畫面。
 */
export function taggedSection(m, result, H, onOpen, nRecords = 1) {
  const { h: hh } = H;
  // 每個回合邊界帶不確定度：人工標的 0；併入時由自動切分補上的 0.5 秒（之後就是估計，不是量測）
  const rallies = taggedRallies(m, result.merged);
  const nAuto = rallies.filter(r => r.auto).length;
  const am = autoMetrics(result, { rallies, tagged: true });
  const kc = kitchenCompare(m, result);
  const team = (t) => (t === 'Us' ? H.teamName('Us') : t === 'Opp' ? H.teamName('Opp') : '沒有');
  const dis = kc.rows.filter(r => r.comparable && !r.agree);
  return H.section('自動分析（位置）',
    hh('p', { class: 'fine', id: 'pickleball-auto-tagged-note' }, `${NOTICE} 回合的時間用這場紀錄裡的時間（${rallies.length} 個有時間的回合${nAuto ? `；其中 ${nAuto} 個的開始或結束是自動切分補上的，所以下面回合時間的數字是估計（± 0.5 秒）；在標記畫面重新記過開始、結束的時間後才算人工標的` : '，都是人工標的'}）。`),
    H.table(['隊（兩人合計）', '進入非截擊區（次）', '移動距離（m）'], ['Us', 'Opp'].filter(t => am.teams[t]).map(t => [`${team(t)}${am.teams[t].far ? '（信心低）' : ''}`, cell(am.teams[t].kitchen, { digits: 0, errDigits: 1, unit: '次' }), cell(am.teams[t].dist, { digits: 0, errDigits: 1, unit: 'm' })])),
    hh('p', { class: 'fine' }, '追蹤可能把同隊兩人對調，身分還沒有在真實影片上驗證過，所以只看兩人合計。'),
    nRecords > 1 ? hh('p', { class: 'fine', id: 'pickleball-auto-multi' }, `這場比賽併過 ${nRecords} 份自動分析：回合時間全部都算，位置與次數只用最新的一份。`) : null,
    H.table(['隊', '橫向間距', '縱向落差', '一起上網'], ['Us', 'Opp'].map(t => { const p = am.partners[t]; return [team(t), p ? cell(p.lateral, { digits: 1, unit: 'm' }) : '—', p ? cell(p.depth, { digits: 1, unit: 'm' }) : '—', p ? cell(p.together, { digits: 0, unit: '%' }) : '—']; })),
    am.workRest.meanRally ? H.table([am.workRest.humanOnly ? '平均回合時間（人工標記）' : '平均回合時間（含自動切分）', '平均休息', '工作／休息比'], [[cell(am.workRest.meanRally, { digits: 1, unit: '秒' }), cell(am.workRest.meanRest, { digits: 1, unit: '秒' }), cell(am.workRest.ratio, { digits: 2 })]]) : null,
    hh('h4', {}, '到網前：標記的與位置的'),
    hh('p', { class: 'fine' }, '標記的＝這一回合第一次有人在第 1 排擊球的是哪一隊（起點格沒填的回合不比）；位置的＝哪一隊先有人走到非截擊區線前 0.5 m 內。兩者定義不同，不一致只是提醒你檢查那一回合。'),
    H.table(['回合', '標記的（拍序）', '位置的（秒）', ''], kc.rows.filter(r => r.comparable).map(r => [r.id, r.tagged.team ? `${team(r.tagged.team)}（第 ${r.tagged.shot} 拍）` : '都沒有', r.position.team ? `${team(r.position.team)}（${r.position.t.toFixed(1)} 秒）` : '都沒有', r.agree ? '一致' : hh('b', { class: 'pickleball-auto-disagree' }, '不一致，請檢查')])),
    hh('p', { class: 'fine', id: 'pickleball-auto-compare-sum' }, kc.comparable ? `可以比的回合 ${kc.comparable} 個，一致 ${kc.agree} 個${dis.length ? `；不一致：${dis.map(r => r.id).join('、')}` : ''}。` : '還沒有可以比的回合（要在逐拍標記裡填起點格）。'),
    hh('div', { class: 'transport' }, hh('button', { type: 'button', class: 'btn small', id: 'pickleball-auto-open', onclick: onOpen }, '看 3D 重播與完整數字')));
}
