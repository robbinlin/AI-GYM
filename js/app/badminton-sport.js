// 羽球接到平台的介面（docs/PLATFORM.md 5.1）。原本的 badminton-main.js（createBadminton）不改；
// 羽球有自己的選影片按鈕（manifest.home.file 是 null），這裡照重構前 main.js 的做法接上。
import { $ } from './shared/dom.js';

const LOAD_FAIL = '羽球標記模組載入失敗，請重新整理頁面再試一次。';

export function createSport(ctx) {
  let badminton = null, loading = null;
  function loadBadminton() {
    if (badminton) return Promise.resolve(badminton);
    loading ??= import('./badminton-main.js').then((m) => { badminton = m.createBadminton({ show: ctx.show, homeError: ctx.homeError, getDownloads: ctx.getDownloads }); return badminton; });
    return loading;
  }
  const run = async (fn) => { try { fn(await loadBadminton()); } catch (e) { console.error(e); ctx.show('home'); ctx.homeError(LOAD_FAIL); } };
  const onFile = (sel, fn) => $(sel).addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    ctx.homeError(''); ctx.resetAll();
    await run(b => fn(b, file));
  });
  onFile('#bm-video-input', (b, f) => b.startWithVideo(f));
  onFile('#bm-auto-input', (b, f) => b.startAuto(f));
  onFile('#bm-import', (b, f) => b.importFile(f));
  $('#bm-btn-novideo').addEventListener('click', async () => { ctx.homeError(''); ctx.resetAll(); await run(b => b.startNoVideo()); });
  return {
    get state() { return badminton?.state; },
    loadBadminton,
    // 只在切換到羽球時重畫首頁的比賽列表（重構前回首頁時也不重畫，行為不變）
    renderHome(_host, reason) { if (reason !== 'home') loadBadminton().then(b => b.renderHome(), (e) => { console.error(e); ctx.homeError(LOAD_FAIL); }); },
    startDemo: () => run(b => b.startDemo()),
    onLeave() { badminton?.cleanup(); },
  };
}
