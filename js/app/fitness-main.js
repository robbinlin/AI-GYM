// 體能檢測的介面入口（規格 docs/fitness/SPEC.md；平台介面 docs/PLATFORM.md 5.1、13.3）。
// 流程：首頁選測驗與設定 → 選影片 → 確認要分析的人（起身行走：點兩個地面標記）→ 整支影片跑姿勢 →（引體向上：確認單槓高度）→ 結果頁。
// 影片只在裝置上分析，不上傳；紀錄只存數字。
import { runPosePass, resetPoseEngine } from './shared/pose-pass.js';
import { saveFile } from './shared/share.js';
import { createFitnessHistory, loadSettings, saveSettings } from './fitness-store.js';
import { renderHome } from './fitness-home.js';
import { createConfirmView } from './fitness-confirm.js';
import { createResultView } from './fitness-result.js';
import { createLiveView } from './fitness-live.js';
import { analyze, estimateBar } from '../sports/fitness/index.js';
import { synthSts, synthTug, synthSls, synthPushup, synthPullup } from '../sports/fitness/synth.js';
import { TEST_ORDER, defaultSettings, NO_MODEL } from '../sports/fitness/text.js';
import { visibleTests, GATES } from '../sports/fitness/gates.js';

const POSE_MSG = { missing: NO_MODEL, failed: '這個瀏覽器環境跑不動姿勢偵測（可能沒有 WebGL），體能檢測需要姿勢偵測。請換一個瀏覽器或裝置再試。' };

export function createSport(ctx) {
  const saved = loadSettings();
  const showAll = (() => { try { return new URLSearchParams(location.search).get('fitnessTests') === 'all'; } catch { return false; } })();
  const tests = visibleTests(TEST_ORDER, showAll);
  const per = { ...(saved.per || {}) };
  const settingsOf = (test) => ({ ...defaultSettings(test), ...(per[test] || {}) });
  const history = createFitnessHistory();
  let home = null, abort = null, raw = null, gen = 0, lastOpts = {};
  const state = {
    test: tests.includes(saved.test) ? saved.test : tests[0],
    settings: {},
    stage: 'home', demo: false,
    get result() { return result.state; },
    get live() { return live.state; },
    get historyCount() { return history.count(); },
  };
  state.settings = settingsOf(state.test);

  const confirm = createConfirmView(ctx);
  const result = createResultView(ctx, { history, onSaved: () => {}, reanalyze: (extra) => analyze(state.test, raw.frames, { ...lastOpts, ...extra }) });
  const live = createLiveView(ctx, {
    model: () => settingsOf(state.test).model,
    settings: (t) => settingsOf(t),
    analyzeOpts: (t) => optsFor(t, settingsOf(t)),
    onResult: ({ raw: r, auto, opts }) => { raw = r; lastOpts = opts; state.stage = 'result'; result.show({ test: state.test, raw: r, auto, settings: settingsOf(state.test), demo: false }); },
  });

  function persist() { saveSettings({ test: state.test, per }); }
  function rerenderHome() { if (home && ctx.currentSport() === 'fitness') renderHome(home, homeCtl); }
  const homeCtl = {
    state, history, tests, showAll, pendingDelete: null,
    poseModel: () => ctx.poseModel(),
    liveReady: true,
    onTest: (id) => { homeCtl.pendingDelete = null; state.test = id; state.settings = settingsOf(id); persist(); rerenderHome(); },
    onSetting: (name, v) => { per[state.test] = { ...(per[state.test] || {}), [name]: v }; state.settings = settingsOf(state.test); persist(); },
    onFile: (f) => startFromFile(f),
    onDemo: () => startDemo(),
    onLive: () => { const pm = ctx.poseModel(); if (pm.known && !pm.ready) { ctx.homeError(NO_MODEL); return; } ctx.homeError(''); release(); live.open(state.test); },
    // 刪除要按兩次：第一次只把那一列換成「確定刪除／取消」（審查第一輪 9）
    onDelete: (id) => { homeCtl.pendingDelete = id; rerenderHome(); },
    onDeleteConfirm: (id) => { homeCtl.pendingDelete = null; history.remove(id); rerenderHome(); },
    onDeleteCancel: () => { homeCtl.pendingDelete = null; rerenderHome(); },
    onExportCsv: async (test) => { await saveFile(ctx.getDownloads, `fitness-${test}-history.csv`, history.csv(test), 'text/csv', (m) => ctx.homeError(m)); },
  };

  /** 每個測驗的分析參數（由首頁設定換算）。 */
  function optsFor(test, s) {
    if (test === 'tug') return { L: Number(s.L) || 3 };
    if (test === 'sls') return { limit: Number(s.limit) || 60, handsRule: !!s.handsRule, eyes: s.eyes };
    if (test === 'pushup') return { knees: s.knees === 'yes', timed: s.timed === 'yes' };
    if (test === 'pullup') return { view: s.view || 'auto' };
    return {};
  }
  function release() {
    if (abort) { try { abort.abort(); } catch { /* 已中止 */ } abort = null; }
    result.destroy();
    if (raw?.url) { try { URL.revokeObjectURL(raw.url); } catch { /* 忽略 */ } }
    raw = null;
  }
  function backHome(msg) { state.stage = 'home'; ctx.show('home'); ctx.homeError(msg || ''); }

  async function startFromFile(file) {
    const pm = ctx.poseModel();
    if (pm.known && !pm.ready) { ctx.homeError(NO_MODEL); return; }
    release();
    const my = ++gen;
    const test = state.test, s = settingsOf(test);
    abort = new AbortController();
    const base = { model: s.model, slow: Number(s.slow) || 1, signal: abort.signal };
    state.demo = false; state.stage = 'prepare';
    ctx.homeError('');
    ctx.show('work'); ctx.setProgress(null); ctx.setStatus('讀取影片…');
    try {
      // 1. 先看第一格：確認要分析的人（起身行走另外點兩個地面標記）
      const prev = await runPosePass(file, { ...base, end: 0.35, onStatus: ctx.setStatus });
      URL.revokeObjectURL(prev.url);
      if (my !== gen) return;
      if (prev.poseUnavailable) { backHome(POSE_MSG[prev.poseUnavailable]); return; }
      state.stage = 'confirm';
      const lm = prev.frames.find(f => f.lm)?.lm || null;
      const { pick } = await confirm.person(prev.firstFrame, lm);
      let markers = null;
      if (test === 'tug') { state.stage = 'markers'; markers = await confirm.markers(prev.firstFrame, Number(s.L) || 3); }
      if (my !== gen) return;
      // 2. 整支影片
      state.stage = 'analyze';
      ctx.show('work'); ctx.setStatus('逐格分析姿勢…'); ctx.setProgress(0);
      const t0 = performance.now();
      raw = await runPosePass(file, { ...base, pick, onStatus: ctx.setStatus, onProgress: (p) => { ctx.setProgress(p); const el = (performance.now() - t0) / 1000; if (p > 0.05) ctx.setStatus(`逐格分析姿勢… 約還要 ${ctx.fmtEta(el / p - el)}`); } });
      if (my !== gen) return;
      ctx.setProgress(null);
      if (raw.poseUnavailable) { const m = POSE_MSG[raw.poseUnavailable]; release(); backHome(m); return; }
      const opts = { width: raw.width, height: raw.height, cam: raw.cam, ...optsFor(test, s), markers };
      // 3. 引體向上：確認單槓高度（只用在「下巴有沒有過槓」；只給次數時不問）
      if (test === 'pullup' && GATES.pullup?.level !== 'numbers') {
        state.stage = 'bar';
        const b = estimateBar(raw.frames, {});
        const r = await confirm.bar(raw.firstFrame, b.barY, raw.frames.find(f => f.lm)?.lm || null);
        if (my !== gen) return;
        if (r.adjusted || !b.ok) opts.barY = r.barY;
      }
      lastOpts = opts;
      const auto = analyze(test, raw.frames, opts);
      if (pick && raw.picked === false) auto.quality.warnings.push({ id: 'pick_missed', text: '在你點的位置沒有找到人，改用自動找到的人分析。' });
      state.stage = 'result';
      result.show({ test, raw, auto, settings: s, demo: false });
    } catch (e) {
      if (my !== gen) return;
      release();
      if (e?.name === 'AbortError') { backHome(''); return; }
      console.error(e);
      backHome(e?.message || '分析失敗，請再試一次。');
    }
  }

  /** 示範：合成骨架（畫面上標明「模擬資料」），沒有影片。 */
  function startDemo() {
    release();
    gen++;
    const test = state.test, s = settingsOf(test), o = optsFor(test, s);
    let sy;
    if (test === 'sts30') sy = synthSts({ cycles: Array.from({ length: 13 }, (_, i) => (i === 4 ? { peakU: 0.8 } : i === 9 ? { dipU: 0.3 } : {})), tail: 1.5 });
    else if (test === 'tug') sy = synthTug({ L: Math.min(o.L, 5), turnAt: Math.min(o.L, 5) - 0.25, out: Math.min(o.L, 5), back: 0.9 * Math.min(o.L, 5) });
    else if (test === 'sls') sy = synthSls({ attempts: [{ side: 'L', hold: 0.6 }, { side: 'L', hold: 12.4 }, { side: 'R', hold: 9, end: 'support_moved', moveAt: 7.8 }] });
    else if (test === 'pushup') sy = synthPushup({ knees: o.knees, reps: Array.from({ length: 10 }, (_, i) => (i === 3 ? { bottom: 112 } : i === 6 ? { top: 150 } : i === 8 ? { sag: 0.13 } : {})) });
    else sy = synthPullup({ reps: Array.from({ length: 7 }, (_, i) => (i === 2 ? { chin: 0.05 } : i === 4 ? { chin: 0.005 } : {})) });
    raw = { frames: sy.frames, width: sy.width, height: sy.height, url: null, slow: 1, fps: sy.fps, fpsMeasured: true, demo: true };
    const opts = { width: sy.width, height: sy.height, ...o, ...(test === 'tug' ? { markers: sy.markers, L: sy.L } : {}) };
    lastOpts = opts;
    const auto = analyze(test, sy.frames, opts);
    state.demo = true; state.stage = 'result';
    ctx.homeError('');
    result.show({ test, raw, auto, settings: s, demo: true });
  }

  return {
    state,
    renderHome(host) {
      home = host;
      state.stage = 'home';
      renderHome(host, homeCtl);
      // 姿勢模型的狀態還在檢查時，等一下再畫一次（「需要姿勢模型」的說明）
      if (!ctx.poseModel().known) { let n = 0; const iv = setInterval(() => { n++; if (ctx.poseModel().known || n > 40) { clearInterval(iv); if (home === host) rerenderHome(); } }, 150); }
    },
    startFromFile,
    startDemo,
    onLeave() { gen++; release(); live.stop(); state.stage = 'home'; },
    resetEngine() { resetPoseEngine(); live.resetEngine(); rerenderHome(); },
  };
}
