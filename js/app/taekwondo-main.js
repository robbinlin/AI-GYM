// 跆拳道的介面入口（規格 docs/taekwondo/SPEC.md；平台介面 docs/PLATFORM.md 5.1）。
// 做好的是功能 A（比賽標記），依上線門檻先隱藏（manifest 'planned'）。功能 B（踢擊速度）沒有過上線門檻（沒有 ≥ 120 fps 的對照影片），介面不出現（docs/taekwondo/TEST_REPORT.md）。
import { createTkdApp } from './taekwondo-tag.js';

export function createSport(ctx) {
  // 依規格的上線門檻先隱藏（manifest status 'planned'）：行為和平台樁檔完全相同；e2e 在測試時把 manifest 改成 'beta' 才走完整流程
  if (ctx.manifest?.status === 'planned') {
    const todo = () => ctx.homeError('跆拳道還在開發中。');
    return { state: {}, renderHome: todo, startFromFile: todo, startDemo: todo, onLeave() { /* 沒有要釋放的東西 */ } };
  }
  const app = createTkdApp(ctx);
  return {
    state: app.state,
    renderHome: (host) => app.renderHome(host),
    startFromFile: (file) => app.startFromFile(file),
    startDemo: () => app.startDemo(),
    onLeave: () => app.onLeave(),
  };
}
