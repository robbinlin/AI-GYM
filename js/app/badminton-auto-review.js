// 自動分析的檢查畫面（規格 11.7 第 6 項）：回合列表（時間、拍數、得分方、信心顏色、問題）、點回合跳影片並列出各拍；
// 影片上疊球場線、每位球員的腳點與代號、目前這一拍的擊球者；分析摘要（有沒有用到聲音、聲音與畫面的時間差、速度）。
// 「接受」之後由流程（badminton-auto.js）交給標記畫面。
import { projectCourtLines } from '../sports/badminton/auto/court.js';
import { $, h, clock, num, playerShort, teamName, PLAYER_COLOR } from './badminton-dom.js';
import { createPlaybackOverlay, drawPlayerMarkers } from './badminton-share.js';
import { createDetailCard } from './badminton-auto-detail.js';
import { inMainView } from '../sports/badminton/share.js';
import { exportButtonState, openExportDialog } from './badminton-share-export.js';
import { GAMES_TO_WIN } from '../sports/badminton/vocab.js';
import { addSideChange, removeSideChange, setSideChangeGame, snapSideChangeTime } from '../sports/badminton/auto/sides.js';

const LINE_COLOR = { line: 'rgba(95,227,240,0.85)', singles: 'rgba(155,217,227,0.6)', net: 'rgba(255,200,87,0.9)', post: 'rgba(220,232,238,0.8)' };

/** 信心 → 顏色等級：≥ 0.7 好、≥ 0.4 普通、其餘低。 */
export const confLevel = (c) => (!Number.isFinite(c) ? 'none' : c >= 0.7 ? 'good' : c >= 0.4 ? 'warn' : 'bad');
/** 這一回合有沒有看到發球（轉播常在發球之後才切回主鏡頭）。report.rallies[i].served 或 issues 裡的說明。 */
export const noServeSeen = (r, rep, i) => rep?.rallies?.[i]?.served === false || !!r.auto?.issues?.some(x => x.startsWith('沒看到發球'));
export const NO_SERVE_NOTE = '轉播常在發球後才切回主鏡頭；這些回合的發球者與前一回合的得分方會留空，請在標記畫面補上。';
const CONF_TEXT = { good: '信心高', warn: '信心中', bad: '信心低', none: '—' };

/** 一條軌跡在時間 t 的位置（線性內插；離最近的樣本超過 gap 秒回傳 null）。samples：[[t,x,y]…] 依時間排序。 */
export function trackAt(samples, t, gap = 0.5) {
  if (!samples?.length) return null;
  let lo = 0, hi = samples.length - 1;
  if (t < samples[0][0] - gap || t > samples[hi][0] + gap) return null;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (samples[mid][0] <= t) lo = mid; else hi = mid; }
  const a = samples[lo], b = samples[hi];
  if (t <= a[0]) return { x: a[1], y: a[2] };
  if (t >= b[0]) return t - b[0] <= gap ? { x: b[1], y: b[2] } : null;
  if (b[0] - a[0] > 2 * gap) return null;
  const u = (t - a[0]) / (b[0] - a[0]);
  return { x: a[1] + (b[1] - a[1]) * u, y: a[2] + (b[2] - a[2]) * u };
}

/** 時間 t 的擊球者（回合內、t 之前最近的一拍、0.6 秒內）。回傳 { rally, shot, code } 或 null。 */
export function hitterAt(match, t) {
  for (const r of match?.rallies || []) {
    const t0 = r.tStart ?? r.shots[0]?.t, t1 = r.tEnd ?? r.shots.at(-1)?.t;
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t < t0 - 0.5 || t > t1 + 0.5) continue;
    let best = null;
    for (const s of r.shots) if (Number.isFinite(s.t) && s.t <= t + 0.04 && t - s.t < 0.6) best = s;
    if (best && best.player) return { rally: r, shot: best, code: `${best.team}_${best.player}` };
  }
  return null;
}

export function createAutoReview(cb) {
  const R = { data: null, sel: null, raf: 0, lines: [], ro: null };
  const video = $('#bma-rv-video'), canvas = $('#bma-rv-overlay'), stage = $('#bma-rv-stage');
  const g = canvas.getContext('2d');

  $('#bma-rv-accept').addEventListener('click', () => cb.accept());
  $('#bma-rv-recalib').addEventListener('click', () => cb.recalib());
  $('#bma-rv-cancel').addEventListener('click', () => { if (typeof window.confirm !== 'function' || window.confirm('要放棄這次自動分析的結果嗎？')) cb.cancel(); });
  $('#bma-rv-play').addEventListener('click', () => (video.paused ? video.play().catch(() => {}) : video.pause()));
  $('#bma-rv-seek').addEventListener('input', (e) => { video.currentTime = +e.target.value; draw(); });
  $('#bma-rv-ov').addEventListener('change', () => draw());
  $('#bma-rv-side-add').addEventListener('click', () => addSideChangeHere());
  video.addEventListener('play', () => { $('#bma-rv-play').textContent = '暫停'; loop(); });
  video.addEventListener('pause', () => { $('#bma-rv-play').textContent = '播放'; });
  video.addEventListener('timeupdate', () => upd());
  video.addEventListener('seeked', () => { upd(); draw(); });
  video.addEventListener('loadedmetadata', () => { stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`; $('#bma-rv-seek').max = video.duration || 1; fit(); upd(); });
  function upd() { $('#bma-rv-clock').textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`; $('#bma-rv-seek').value = video.currentTime; }
  function loop() { cancelAnimationFrame(R.raf); const f = () => { draw(); if (!video.paused && R.data) R.raf = requestAnimationFrame(f); }; R.raf = requestAnimationFrame(f); }

  function fit() {
    const r = stage.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
    draw();
  }

  /** 疊圖：球場線、每位球員的腳點與代號、目前的擊球者。時間用影片的 currentTime（沒有影片時用 seek 的值）。 */
  function draw() {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    R.share?.draw();
    const D = R.data; if (!D) return;
    const t = video.readyState >= 1 ? video.currentTime : +$('#bma-rv-seek').value;
    const hit = hitterAt(D.result.match, t);
    $('#bma-rv-hitter').textContent = hit ? `第 ${hit.shot.no} 拍・擊球：${playerShort(D.result.match, hit.shot.team, hit.shot.player)}（${hit.code.replace('_', ' ')}）` : '';
    if (!$('#bma-rv-ov').checked || !D.result.cam) return;
    // 轉播切到特寫、重播的畫面：球場線與球員都不畫（校正只對主鏡頭有效）
    R.inView = inMainView(D.result.match, t);
    if (!R.inView) return;
    const cam = D.result.cam, W = cam.width || video.videoWidth || 1280, H = cam.height || video.videoHeight || 720;
    const k = canvas.width / W;
    g.setTransform(k, 0, 0, canvas.height / H, 0, 0);
    const lw = 1.5 / k;
    for (const L of R.lines) { g.beginPath(); g.moveTo(L.a[0], L.a[1]); g.lineTo(L.b[0], L.b[1]); g.lineWidth = lw; g.strokeStyle = LINE_COLOR[L.kind] || LINE_COLOR.line; g.stroke(); }
    // 球員的腳點與代號（和播放時的標註、匯出影片共用同一個畫法）
    g.setTransform(1, 0, 0, 1, 0, 0);
    drawPlayerMarkers(g, { match: D.result.match, t, view: { x: 0, y: 0, w: canvas.width, h: canvas.height, cam, nearTeam: D.nearTeam }, hit: hit?.code, scale: 13 });
  }

  function legend(match) {
    const box = $('#bma-rv-legend'); box.textContent = '';
    const ORDER = ['Us_A', 'Us_B', 'Opp_1', 'Opp_2'];
    for (const code of Object.keys(match.track?.players || {}).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))) {
      const [team, id] = code.split('_');
      const nm = playerShort(match, team, id);
      box.append(h('span', { class: 'lg' }, h('i', { style: { background: PLAYER_COLOR[code] } }), nm !== id ? `${id}・${nm}` : `${team === 'Us' ? '我方' : '對方'} ${id}`));
    }
  }

  function renderReport() {
    const D = R.data, r = D.result, m = r.match, rep = r.report || {};
    const box = $('#bma-rv-report'); box.textContent = '';
    const nShots = m.rallies.reduce((a, x) => a + x.shots.length, 0);
    $('#bma-rv-report-sub').textContent = `${clock(D.segment.t0)}–${clock(D.segment.t1)}`;
    $('#bma-rv-eyebrow').textContent = [D.file?.name, r.simulated ? '模擬資料' : null].filter(Boolean).join('・');
    const kv = h('dl', { class: 'kv' });
    const row = (k, v, id) => kv.append(h('dt', {}, k), h('dd', { id }, v));
    row('回合', `${m.rallies.length} 個`, 'bma-rv-nrallies');
    row('擊球', `${nShots} 拍`, 'bma-rv-nshots');
    const lowConf = m.rallies.filter(x => confLevel(x.auto?.conf) === 'bad').length;
    if (m.rallies.length) row('要特別檢查', lowConf ? `${lowConf} 個回合信心低（紅色）` : '沒有信心低的回合');
    // 聲音
    const au = rep.audio || {};
    row('擊球聲', !r.audioUsed ? '沒有聲音' : au.used ? `有用到聲音找擊球時刻（${au.onsets} 個聲音尖峰）` : '有聲音，但找不到擊球聲，只用動作判斷', 'bma-rv-audio');
    if (au.used && Number.isFinite(au.offset) && au.offsetPairs > 0) row('聲音與畫面的時間差', `${au.offset >= 0 ? '聲音晚' : '聲音早'} ${num(Math.abs(au.offset) * 1000, 0)} 毫秒${au.offsetApplied ? '（已自動修正）' : '（很小，沒有修正）'}`, 'bma-rv-offset');
    const tmg = r.observeMeta?.timing;
    if (tmg) row('分析速度', `每 1 秒影片 ${num(tmg.msPerVideoSec / 1000, 1)} 秒（偵測 ${num(tmg.detMsPerVideoSec / 1000, 1)}、姿勢 ${num(tmg.poseMsPerVideoSec / 1000, 1)}）`, 'bma-rv-speed');
    if (r.observeMeta?.counts) { const c = r.observeMeta.counts; row('畫面', `${c.frames} 格，其中 ${c.lowView} 格不是主鏡頭（特寫、重播）已略過`); }
    box.append(kv);
    const notes = [];
    if (!r.audioUsed) notes.push(D.noAudioMsg + (r.audioReason === 'long' ? '（影片超過 20 分鐘，為了避免瀏覽器記憶體不足，沒有讀聲音；可以先把比賽剪成較短的檔案。）' : r.audioReason === 'silent' ? '（這段的聲音幾乎是靜音。）' : ''));
    if (r.aborted) notes.push(`分析中途停止：只用了 ${clock(D.segment.t0)} 到 ${clock(r.frames.at(-1)?.t ?? D.segment.t0)} 的部分。`);
    // 換邊與精華剪輯有自己的區塊（下面），這裡不重複
    for (const w of rep.warnings || []) if (!w.includes('精華剪輯') && !w.includes('換邊')) notes.push(w);
    // 很多回合沒看到發球（轉播的常態）：一行總說明，回合列表的拍數改成「至少 N 拍」
    const nNoServe = m.rallies.filter((x, i) => noServeSeen(x, rep, i)).length;
    if (nNoServe >= 2 && nNoServe >= 0.25 * m.rallies.length) notes.push(`${m.rallies.length} 個回合裡有 ${nNoServe} 個沒看到發球。${NO_SERVE_NOTE}拍數是看到的部分，實際至少這麼多拍。`);
    if (!m.rallies.length) {
      const anyone = r.frames.some(f => f.persons?.length);
      const main = r.frames.some(f => f.view >= 0.5);
      notes.unshift(!main ? '這一段找不到和校正畫面一樣的主鏡頭畫面，所以沒有分析。請確認校正用的是拍到整個球場的那個鏡頭。'
        : !anyone ? '這一段在球場上找不到球員，沒有產生回合。請確認影片拍到整個球場、球員看得清楚，或重新校正。'
          : '找到了球員，但判斷不出完整的回合（發球與輪流擊球），所以沒有產生回合。可以換一段有完整回合的影片再試。');
    }
    for (const n of notes) box.append(h('p', { class: `notice warn bma-note${n.includes(NO_SERVE_NOTE) ? ' bma-noserve' : ''}` }, n));
    // 精華剪輯：看起來像（建議勾選，不擋接受）；或已經勾了（說明得分方留空）
    const ed = rep.edited || {};
    if (ed.suggest && cb.reanalyze) {
      box.append(h('div', { class: 'notice warn bma-edited-suggest', id: 'bma-rv-edited-suggest' },
        h('b', {}, '這段影片可能是精華剪輯（回合不連續）'),
        h('span', {}, `有 ${ed.conflicts} 個回合的發球站位和「上一回合的得分方」推出來的比分對不上（比對了 ${ed.checks} 次）。精彩片段、集錦裡前後兩個回合在比賽裡不一定相連，得分方就不能從下一回合的發球方推。建議勾選「這段影片是精華剪輯（回合之間不連續）」：得分方會留空讓你填，比分不累計。這只是建議，不勾也可以接受。`),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', id: 'bma-rv-edited-apply', onclick: () => reanalyze({ edited: true }) }, '改成精華剪輯並重新分析'))));
    } else if (m.meta.edited === true) {
      box.append(h('div', { class: 'notice bma-edited-on', id: 'bma-rv-edited-on' },
        h('b', {}, '精華剪輯'), h('span', {}, '：回合之間不連續，所以得分方都留空（在標記畫面手動填），比分不累計（顯示「比分未記錄」），每一回合的發球方以畫面為準。'),
        cb.reanalyze ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small ghost', id: 'bma-rv-edited-off', onclick: () => reanalyze({ edited: false }) }, '不是精華剪輯，重新分析')) : null));
    }
    box.append(h('p', { class: 'fine' }, '顏色：綠＝信心高、黃＝信心中、紅＝信心低。接受後，在標記畫面上自動帶出的欄位標「自動」、球種標「建議」，改過的就變成你的值。'));
    $('#bma-rv-accept').disabled = !m.rallies.length;
  }

  function renderRallies() {
    const D = R.data, m = D.result.match;
    const host = $('#bma-rv-rallies'); host.textContent = '';
    if (!m.rallies.length) { host.append(h('p', { class: 'fine', id: 'bma-rv-empty' }, '沒有回合。')); return; }
    const ul = h('ol', { class: 'bma-rallies' });
    m.rallies.forEach((r, i) => {
      const lv = confLevel(r.auto?.conf), on = R.sel === i;
      const t0 = r.tStart ?? r.shots[0]?.t, t1 = r.tEnd ?? r.shots.at(-1)?.t;
      const li = h('li', { class: `bma-rally ${lv}${on ? ' on' : ''}`, 'data-i': String(i) },
        h('button', { type: 'button', class: 'bma-rally-main', 'aria-expanded': on ? 'true' : 'false', onclick: () => select(i) },
          h('i', { class: `bma-dot ${lv}`, title: CONF_TEXT[lv], 'aria-label': CONF_TEXT[lv] }),
          h('b', { class: 'mono' }, r.id),
          h('span', { class: 'mono' }, `${clock(t0)}–${clock(t1)}`),
          h('span', { class: 'bma-nshots' }, noServeSeen(r, D.result.report, i) && r.shots.length ? `至少 ${r.shots.length} 拍` : `${r.shots.length} 拍`),
          r.winner ? h('span', { class: `bm-win ${r.winner === 'Us' ? 'us' : 'opp'}` }, `${teamName(m, r.winner)}得分`) : h('span', { class: 'dim' }, '得分方未知'),
          ...(r.auto?.issues || []).map(x => h('span', { class: 'bm-badge bma-issue' }, x))));
      if (on) li.append(shotTable(m, r));
      ul.append(li);
    });
    host.append(ul);
  }
  function shotTable(m, r) {
    if (!r.shots.length) return h('p', { class: 'fine bma-noshots' }, '這一回合沒有可靠的擊球，只保留回合時間。');
    const rows = r.shots.map((s, k) => {
      const lv = confLevel(s.auto?.conf);
      return h('tr', { class: lv, 'data-k': String(k) },
        h('td', {}, h('button', { type: 'button', class: 'btn small ghost', onclick: () => { if (Number.isFinite(s.t)) seek(s.t); } }, String(s.no ?? k + 1))),
        h('td', { class: 'mono' }, clock(s.t)),
        h('td', {}, s.player ? playerShort(m, s.team, s.player) : teamName(m, s.team)),
        h('td', {}, s.startZone ?? '—'),
        h('td', {}, s.type ? h('span', {}, s.type, ' ', h('span', { class: 'bm-src suggest' }, '建議')) : '—'),
        h('td', {}, h('i', { class: `bma-dot ${lv}` }), ' ', CONF_TEXT[lv]));
    });
    return h('div', { class: 'table-wrap' }, h('table', { class: 'bm-table bma-shots' },
      h('thead', {}, h('tr', {}, ...['拍', '時間', '擊球者', '起點', '球種', '信心'].map(x => h('th', {}, x)))), h('tbody', {}, ...rows)));
  }
  function seek(t) { if (video.readyState >= 1) { video.pause(); video.currentTime = Math.max(0, t); } else { $('#bma-rv-seek').value = t; } draw(); }
  function select(i) {
    R.sel = R.sel === i ? null : i;
    const r = R.data.result.match.rallies[i];
    const t = r?.tStart ?? r?.shots[0]?.t;
    if (R.sel != null && Number.isFinite(t)) seek(t);
    renderRallies();
  }

  // ---------- 換邊（哪一隊靠近鏡頭）----------
  const pctText = (c) => `${Math.round(c * 100)}%`;
  /** 目前套用的換邊（核心這次實際用的）。 */
  const appliedSides = () => (R.data?.result.report?.sides?.applied || []).map(c => ({ t: c.t, nearTeam: c.nearTeam, game: c.game ?? null }));
  /** 換邊編輯的共同設定：影片開始時的近端與局數（局數依時間重新編號用，見 auto/sides.js 的 addSideChange 等）。 */
  const sideOpts = () => ({ initialNear: R.data?.nearTeam === 'Opp' ? 'Opp' : 'Us', startGame: R.data?.result.match.meta.startScore?.game || 1 });
  function reanalyze(o) {
    if (!cb.reanalyze) return;
    $('#bma-rv-sides-status').textContent = '重新分析中…';
    Promise.resolve().then(() => cb.reanalyze(o)).catch(e => { console.error(e); $('#bma-rv-sides-status').textContent = `重新分析失敗：${e?.message || e}`; });
  }
  const setSides = (list) => reanalyze({ sideChanges: list.map(c => ({ t: c.t, nearTeam: c.nearTeam, game: c.game ?? null })) });
  /**
   * 「從這裡開始兩隊換邊」：使用者通常在換邊之後才停下來，停的地方常常已經在下一個回合裡。換邊的時刻對齊到前面那次切鏡頭的空檔
   * （沒有切鏡頭時對齊到這一回合開始之前），追蹤才不會在回合中間被切開；已經在空檔裡就照用。
   */
  function addSideChangeHere() {
    if (!R.data) return;
    const t0 = video.readyState >= 1 ? video.currentTime : +$('#bma-rv-seek').value;
    const m = R.data.result.match;
    const snap = snapSideChangeTime(t0, { segments: m.track?.segments || [], rallies: m.rallies || [] });
    const t = snap.t;
    const cur = appliedSides();
    if (cur.some(c => Math.abs(c.t - t) < 1)) { $('#bma-rv-sides-status').textContent = `${clock(t)} 已經有一個換邊。`; return; }
    setSides(addSideChange(cur, { t }, sideOpts()));
    if (snap.how === 'cut' || snap.how === 'rally') {
      R.snapNote = `換邊放在 ${clock(t)}（${snap.how === 'cut' ? '前面那次切鏡頭的空檔' : '這一回合開始之前'}），不會把回合切開。`;
    }
  }
  function renderSides() {
    const D = R.data, m = D.result.match, rep = D.result.report || {};
    const host = $('#bma-rv-sides'); host.textContent = '';
    $('#bma-rv-sides-status').textContent = R.snapNote || '';
    R.snapNote = null;
    $('#bma-rv-side-add').disabled = !cb.reanalyze;
    const sides = rep.sides || { applied: [], detected: [] };
    const applied = sides.applied || [], sugg = (sides.detected || []).filter(d => !d.applied);
    host.append(h('p', { class: 'fine', id: 'bma-rv-sides-start' }, `影片開始時靠近鏡頭的是 ${teamName(m, D.nearTeam === 'Opp' ? 'Opp' : 'Us')}（校正時選的）。`));
    if (!applied.length && !sugg.length) { host.append(h('p', { class: 'fine', id: 'bma-rv-sides-none' }, '沒有換邊：整段都是同一隊靠近鏡頭。')); return; }
    const ul = h('ol', { class: 'bma-sides' });
    // 換邊的原因：開新局（局數依時間自動編：前面每一個開新局的換邊各算一局）或第 3 局中場。增刪改任何一個都會重新編號
    const maxGame = 2 * GAMES_TO_WIN - 1;
    const gameSel = (c, k) => {
      const prevGame = applied.slice(0, k).reduce((g, x) => (x.game != null ? x.game : g), sideOpts().startGame);
      const nextGame = c.game ?? prevGame + 1;
      const opts = [[String(nextGame), `第 ${nextGame} 局開始`, nextGame > maxGame], ['', `第 ${maxGame} 局中場（11 分）`, false]];
      const sel = h('select', { 'aria-label': '換邊的原因', class: 'bma-side-game' }, ...opts.map(([v, l, dis]) => h('option', { value: v, selected: String(c.game ?? '') === v ? true : null, disabled: dis ? true : null }, l)));
      sel.addEventListener('change', () => setSides(setSideChangeGame(appliedSides(), k, sel.value !== '', sideOpts())));
      return sel;
    };
    applied.forEach((c, k) => {
      const d = (sides.detected || []).find(x => x.applied && Math.abs(x.t - c.t) < 2);
      ul.append(h('li', { class: 'bma-side applied', 'data-t': String(c.t) },
        h('button', { type: 'button', class: 'btn small ghost mono', onclick: () => seek(c.t + 0.5) }, clock(c.t)),
        h('span', {}, '之後靠近鏡頭：', h('b', { class: c.nearTeam === 'Us' ? 'us' : 'opp' }, teamName(m, c.nearTeam))),
        gameSel(c, k),
        h('span', { class: `bm-badge${d ? '' : ' bm-src'}` }, d ? `自動找到・信心 ${pctText(d.conf)}` : sides.auto ? '自動找到' : '你設定的'),
        h('button', { type: 'button', class: 'btn small ghost bma-side-remove', onclick: () => setSides(removeSideChange(appliedSides(), k, sideOpts())) }, '移除')));
    });
    for (const d of sugg) {
      ul.append(h('li', { class: 'bma-side suggest', 'data-t': String(d.t) },
        h('button', { type: 'button', class: 'btn small ghost mono', onclick: () => seek(d.t + 0.5) }, clock(d.t)),
        h('span', {}, `可能在這裡換邊（兩隊的上衣顏色在切鏡頭前後對調，信心 ${pctText(d.conf)}），還沒有套用`),
        h('button', { type: 'button', class: 'btn small bma-side-apply', onclick: () => setSides(addSideChange(appliedSides(), { t: d.t, nearTeam: d.nearTeam, game: d.game === null ? null : undefined }, sideOpts())) }, '套用')));
    }
    host.append(ul);
  }

  // ---------- 觀看與分享：播放時的標註、即時數據、匯出標註影片 ----------
  $('#bma-rv-export').addEventListener('click', () => {
    const D = R.data; if (!D?.url) return;
    openExportDialog({ match: D.result.match, videoUrl: D.url, cam: D.result.cam, nearTeam: D.nearTeam, segment: D.segment, rallyIndex: R.sel, getDownloads: cb.getDownloads });
  });
  function shareSetup(data) {
    R.share ??= createPlaybackOverlay({
      stage, video, getMatch: () => R.data?.result.match, getView: () => ({ cam: R.data?.result.cam, nearTeam: R.data?.nearTeam }),
      toggle: $('#bma-rv-share-ov'), panelHost: $('#bma-live-host'), details: $('#bma-live'),
      markers: () => !$('#bma-rv-ov').checked,   // 「疊上球場線與球員」勾選時球員代號已經畫在下面那一層
      timeOf: () => +$('#bma-rv-seek').value,
      seekTo: (t) => seek(t),
    });
    const m = data.result.match;
    const b = exportButtonState({ hasVideo: !!data.url, hasTimes: m.rallies.some(r => r.shots.some(x => Number.isFinite(x.t))) });
    const btn = $('#bma-rv-export'), note = $('#bma-rv-share-note');
    btn.disabled = b.disabled;
    note.hidden = !b.note; note.textContent = !data.url && b.note ? '這次的結果沒有對應的影片（模擬資料），不能匯出標註影片。' : b.note;
    R.share.refresh();
  }

  return {
    open(data) {
      R.data = data; R.sel = null;
      R.lines = data.result.cam ? projectCourtLines(data.result.cam) : [];
      if (data.url) { if (video.src !== data.url) video.src = data.url; }
      else { video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ } const W = data.result.cam?.width || 1280, H = data.result.cam?.height || 720; stage.style.aspectRatio = `${W} / ${H}`; $('#bma-rv-seek').max = Math.max(1, data.result.frames.at(-1)?.t || 1); }
      R.ro?.disconnect(); R.ro = new ResizeObserver(() => fit()); R.ro.observe(stage);
      renderReport(); renderSides(); renderRallies(); legend(data.result.match);
      shareSetup(data);
      // 運科細看（SCIENCE_SPEC A.6）：結果寫回 data.result.match，「接受」時一起帶走
      R.detail ??= createDetailCard({ h, host: $('#bma-detail'), video, onApplied: () => { R.share?.refresh(); } });
      R.detail.open(data);
      requestAnimationFrame(fit);
    },
    close() {
      cancelAnimationFrame(R.raf); R.ro?.disconnect(); R.ro = null;
      video.pause(); video.removeAttribute('src'); try { video.load(); } catch { /* 忽略 */ }
      R.data = null; R.sel = null;
      R.share?.draw();
    },
    select, draw, addSideChangeHere, get state() { return R; },
  };
}
