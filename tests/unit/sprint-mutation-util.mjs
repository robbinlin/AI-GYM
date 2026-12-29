// 短跑「故意改壞」測試的工具（P0）：把 js/sports/sprint/ 複製到暫存資料夾、換掉幾行或整個檔，再從那裡載入。
// 整個資料夾一起複製，所以改壞 calib.js 時 session-v2.js 用到的也是改壞的那一份；js/core 與 js/sports/shared 用原檔（連結）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const JS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../js');
export const SPRINT = path.join(JS, 'sports/sprint');

/**
 * 建一份可以載入的複本。files：{ 檔名: 內容 }（整個換掉）；from：從哪一份複製（預設是原檔）。
 * 回傳 { load(file) → 模組, read(file) → 內容, variant(files) → 再換幾個檔的另一份, dispose() }
 */
export function sprintCopy(files = {}, from = SPRINT) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sprint-mut-'));
  const dir = path.join(root, 'js/sports/sprint'), kids = [];
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  fs.symlinkSync(path.join(JS, 'core'), path.join(root, 'js/core'));
  fs.symlinkSync(path.join(JS, 'sports/shared'), path.join(root, 'js/sports/shared'));
  fs.cpSync(from, dir, { recursive: true });
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  return {
    load: (f) => import(pathToFileURL(path.join(dir, f)).href),
    read: (f) => fs.readFileSync(path.join(dir, f), 'utf8'),
    variant: (more) => { const c = sprintCopy(more, dir); kids.push(c); return c; },
    dispose: () => { for (const k of kids) k.dispose(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}

/** 套用一處改壞；找不到要改的字串就丟錯（原檔改過了，清單要跟著更新）。回傳新的檔案內容。 */
export function mutate({ file, name, pairs }) {
  let src = fs.readFileSync(path.join(SPRINT, file), 'utf8');
  for (const [a, b] of pairs) {
    if (!src.includes(a)) throw new Error(`找不到要改壞的地方（${file}：${name}）：原檔改過了，請更新清單`);
    src = src.replace(a, () => b);
  }
  return src;
}

/** 跑一組檢查；回傳失敗的檢查名稱。copy：sprintCopy 的回傳值。 */
export async function runChecks(checks, copy) {
  const failed = [];
  for (const [name, fn] of checks) { try { await fn(copy); } catch (e) { failed.push(`${name}：${e.message.split('\n')[0]}`); } }
  return failed;
}
