// 羽球運科測試的共用工具（不是 *.test.mjs）：故意改壞一行的執行器、模擬資料的小工具。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const BM_DIR = path.join(here, '../../js/sports/badminton');
export const median = (a) => { const b = a.filter(Number.isFinite).slice().sort((p, q) => p - q); if (!b.length) return null; const k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
export const quantile = (a, q) => { const b = a.filter(Number.isFinite).slice().sort((p, r) => p - r); const x = (b.length - 1) * q, i = Math.floor(x), f = x - i; return i + 1 < b.length ? b[i] + (b[i + 1] - b[i]) * f : b[i]; };

/**
 * 故意改壞：把 file（相對 js/sports/badminton）改壞一處（pairs：[[原文, 改壞]…]），存成暫存檔（import 改成絕對路徑），
 * 用 checks（[[名稱, async (mod) => {}]…]）逐一檢查，至少一項要失敗。
 * deps：其他也要換成改壞版本的模組（例如 sci-facts 依賴 sci-load：改壞 sci-load 時 facts 也要用改壞的）——這裡只改一個檔，所以檢查直接收改壞的模組。
 */
export async function runMutants(file, mutants, checks) {
  const src = fs.readFileSync(path.join(BM_DIR, file), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-sci-mut-'));
  const base = path.dirname(path.join(BM_DIR, file));
  const rewrite = (s) => s.replace(/from '(\.\.?\/[^']+)'/g, (m, rel) => `from '${pathToFileURL(path.join(base, rel)).href}'`);
  try {
    for (const [k, [name, pairs]] of mutants.entries()) {
      let m = src;
      for (const [from, to] of pairs) { assert.ok(m.includes(from), `找不到要改壞的地方（${name}）：${from}`); m = m.replace(from, to); }
      const f = path.join(dir, `m-${k}.mjs`);
      fs.writeFileSync(f, rewrite(m));
      const mod = await import(pathToFileURL(f).href);
      const failed = [];
      for (const [cname, fn] of checks) { try { await fn(mod); } catch { failed.push(cname); } }
      assert.ok(failed.length > 0, `改壞「${name}」之後沒有任何檢查失敗`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
