// 匹克球的介面入口（規格 docs/racket-variants/SPEC.md；平台介面 docs/PLATFORM.md 5.1）。
// 做好的是「比賽標記」（A），依規格的上線門檻先隱藏（manifest 'planned'）；單人揮拍分析（C）要等平台提供網球分析核心的共用版本（docs/pickleball/PLATFORM_REQUESTS.md），規格第 0 節說不各自複製網球核心。
// 自動分析雙打影片（docs/SPORTS_SCIENCE_SPEC.md C）：入口由 js/sports/pickleball/auto-gates.js 的 AUTO_ENTRY 決定（C.3 第 3 點），
// 關著的時候不載入自動分析的介面與核心（只讀這個閘門檔本身）；打開時在首頁加一區、在標記的分析頁加「自動分析（位置）」一區（pickleball-auto-flow.js）。
import { createTagApp } from './pickleball-tagui.js';
import { PLUG } from './pickleball-plug.js';
import { AUTO_ENTRY } from '../sports/pickleball/auto-gates.js';

export function createSport(ctx) {
  // 依規格的上線門檻先隱藏（manifest status 'planned'）：行為和平台樁檔完全相同；e2e 在測試時把 manifest 改成 'beta' 才走完整流程
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('匹克球還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() { /* 沒有要釋放的東西 */ } };
  }
  if (!AUTO_ENTRY) {
    const app = createTagApp(ctx, PLUG);
    return {
      state: app.state,
      renderHome: (host) => app.renderHome(host),
      startFromFile: (file) => app.startFromFile(file),
      startDemo: () => app.startDemo(),
      onLeave: () => app.onLeave(),
    };
  }
  // 自動分析打開時：標記的分析頁在原本的區塊之後，有併入的自動分析時再加一區（PLUG 本身不改）
  let auto = null;
  const plug = { ...PLUG, analysis: (body, st, m, H) => { PLUG.analysis(body, st, m, H); try { auto?.analysisSection(body, m, H); } catch (e) { console.error(e); } } };
  const app = createTagApp(ctx, plug);
  const ready = import('./pickleball-auto-flow.js').then((mod) => {
    auto = mod.createAutoFlow(ctx, app);
    Object.defineProperty(app.state, 'auto', { value: auto, enumerable: false, configurable: true });   // e2e 用（不會被序列化）
    return auto;
  }).catch((e) => { console.error(e); return null; });
  return {
    state: app.state,
    renderHome: (host) => {
      app.renderHome(host);
      ready.then((a) => { const box = host.querySelector('.pickleball-home'); if (a && box && !box.querySelector('#pickleball-auto-entry')) a.renderEntry(box); });
    },
    startFromFile: (file) => app.startFromFile(file),
    startDemo: () => app.startDemo(),
    onLeave: () => { app.onLeave(); auto?.onLeave(); },
  };
}
