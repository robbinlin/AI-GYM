// 排球接到平台的介面（docs/PLATFORM.md 5.1）。原本的 volleyball-main.js（createVolleyball）不改；
// 照重構前 main.js 的做法：選了影片、按示範、載入分析檔時才載入排球模組。
import { $ } from './shared/dom.js';

const LOAD_FAIL = '排球分析模組載入失敗，請重新整理頁面再試一次。';

export function createSport(ctx) {
  let volleyball = null, loading = null;
  function loadVolleyball() {
    if (volleyball) return Promise.resolve(volleyball);
    loading ??= import('./volleyball-main.js').then((m) => { volleyball = m.createVolleyball({ show: ctx.show, homeError: ctx.homeError, fmtEta: ctx.fmtEta, getDownloads: ctx.getDownloads }); return volleyball; });
    return loading;
  }
  const run = async (fn) => { try { fn(await loadVolleyball()); } catch (e) { console.error(e); ctx.show('home'); ctx.homeError(LOAD_FAIL); } };
  // 首頁的「載入分析檔（JSON）」
  $('#vb-import').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    ctx.homeError('');
    ctx.resetAll();
    await run(v => v.importFile(file));
  });
  return {
    get state() { return volleyball?.state; },
    loadVolleyball,
    renderHome() { /* 排球的首頁區塊寫在 index.html */ },
    startFromFile: (file) => run(v => v.startFromFile(file)),
    startDemo: () => run(v => v.startDemo()),
    onLeave() { volleyball?.cleanup(); },
  };
}
