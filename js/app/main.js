// 進入點：只有平台外殼（docs/PLATFORM.md）。每個運動的程式在 js/app/<id>-main.js（或 <id>-sport.js），由登記表決定何時載入。
import { createShell } from './platform/shell.js';
// 重量訓練是預設的運動，而且它的設定表單也是「姿勢模型」卡片讀模型選項的地方：和重構前一樣在頁面載入時就建立（manifest.preload）。
import * as liftMain from './lift-main.js';

const shell = createShell({ preloaded: { lift: liftMain } });
shell.start();

// 測試用入口（既有的 e2e 會讀）：state（state.sport、state.prep、state.circle、state.raw、state.res、state.tennis …）、live、jumpRec、
// loadTennis、loadTennisProgress；平台新增 setSport(id)、loadSport(id)。
window.__motionlab = {
  state: shell.state,
  setSport: (id) => shell.setSport(id),
  loadSport: (id) => shell.loadSport(id),
  get live() { return shell.loaded('lift')?.live ?? null; },
  get jumpRec() { return shell.loaded('lift')?.jumpRec ?? null; },
  loadTennis: () => shell.loadSport('tennis').then(t => t.loadTennis()),
  loadTennisProgress: () => shell.loadSport('tennis').then(t => t.loadTennisProgress()),
};
