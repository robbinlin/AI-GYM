// 沙灘排球的介面入口（樁檔，規格：docs/beach-volleyball/SPEC.md）。平台登記成 planned，選擇器不顯示、不會被載入。
// 實作時照 docs/PLATFORM.md 5.1：createSport(ctx) 回傳 { state, renderHome(host), startFromFile(file), startDemo(), onLeave(), resetEngine?() }。
export function createSport(ctx) {
  const todo = () => ctx.homeError('沙灘排球還在開發中。');
  return {
    state: {},
    renderHome: todo,
    startFromFile: todo,
    startDemo: todo,
    onLeave() { /* 樁檔沒有要釋放的東西；不顯示訊息（平台每次清狀態都會呼叫 onLeave） */ },
  };
}
