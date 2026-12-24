// 網球接到平台的介面（docs/PLATFORM.md 5.1）。原本的 tennis-main.js（createTennis）與 tennis-history.js 不改，
// 這裡照重構前 main.js 的做法：首頁的「我的進度」卡片只載入 tennis-history.js；選了影片或按示範才載入分析模組。
import { $ } from './shared/dom.js';

const LOAD_FAIL = '網球分析模組載入失敗，請重新整理頁面再試一次。';

export function createSport(ctx) {
  let tennis = null, tennisLoading = null, progressLoading = null, progress = null;
  const host = { show: ctx.show, setStatus: ctx.setStatus, setProgress: ctx.setProgress, homeError: ctx.homeError, workCanvas: ctx.workCanvas, fmtEta: ctx.fmtEta, getDownloads: ctx.getDownloads };
  function loadTennis() {
    if (tennis) return Promise.resolve(tennis);
    tennisLoading ??= import('./tennis-main.js').then((m) => { tennis = m.createTennis(host); return tennis; });
    return tennisLoading;
  }
  // 「我的進度」：首頁的卡片要用，所以和網球分析模組分開載入（不需要 3D 與姿勢模型）
  function loadTennisProgress() {
    progressLoading ??= import('./tennis-history.js').then((m) => { progress = m.getTennisProgress({ show: ctx.show, getDownloads: ctx.getDownloads }); return progress; });
    return progressLoading;
  }
  ctx.expose('tennisProgress', () => progress ?? undefined);

  // 這段影片的設定：存在 motionlab.tennis.settings（鍵不變）
  (function restoreTennisSettings() {
    const tf = $('#tennis-settings'), KEY = 'motionlab.tennis.settings';
    try { const o = JSON.parse(localStorage.getItem(KEY) || '{}'); for (const [k, v] of Object.entries(o)) { const elx = tf.elements[k]; if (elx && v != null) elx.value = v; } } catch { /* 無法讀取 */ }
    tf.addEventListener('change', () => { try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(new FormData(tf).entries()))); } catch { /* 無法保存 */ } });
    tf.addEventListener('submit', e => e.preventDefault());
  })();

  return {
    get state() { return tennis?.state; },
    loadTennis, loadTennisProgress,
    // 只在切換到網球時重畫首頁卡片（紀錄有變時 tennis-history.js 自己會重畫；重構前回首頁時也不重畫，行為不變）
    renderHome(_host, reason) { if (reason !== 'home') loadTennisProgress().then(p => p.renderHome(), (e) => console.error(e)); },
    async startFromFile(file) {
      try { (await loadTennis()).startFromFile(file); } catch (e) { console.error(e); ctx.show('home'); ctx.homeError(LOAD_FAIL); }
    },
    async startDemo() {
      try { (await loadTennis()).startDemo(); } catch (e) { console.error(e); ctx.show('home'); ctx.homeError(LOAD_FAIL); }
    },
    onLeave() { tennis?.cleanup(); $('#tn-confirm').hidden = true; },
    resetEngine() { tennis?.resetEngine(); },
  };
}
