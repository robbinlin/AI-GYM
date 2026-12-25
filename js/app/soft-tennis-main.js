// 軟式網球的介面入口（規格 docs/racket-variants/SPEC.md；平台介面 docs/PLATFORM.md 5.1）。
// 做好的是「比賽標記」（A），依規格的上線門檻先隱藏（manifest 'planned'）；單人揮拍分析（C）要等平台提供網球分析核心的共用版本（docs/pickleball/PLATFORM_REQUESTS.md），規格第 0 節說不各自複製網球核心。
import { createTagApp } from './soft-tennis-tagui.js';
import { PLUG } from './soft-tennis-plug.js';

export function createSport(ctx) {
  // 依規格的上線門檻先隱藏（manifest status 'planned'）：行為和平台樁檔完全相同；e2e 在測試時把 manifest 改成 'beta' 才走完整流程
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('軟式網球還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() { /* 沒有要釋放的東西 */ } };
  }
  const app = createTagApp(ctx, PLUG);
  return {
    state: app.state,
    renderHome: (host) => app.renderHome(host),
    startFromFile: (file) => app.startFromFile(file),
    startDemo: () => app.startDemo(),
    onLeave: () => app.onLeave(),
  };
}
