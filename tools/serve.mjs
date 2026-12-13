// 極簡靜態伺服器（支援 Range，影片才能 seek）。用法：node tools/serve.mjs [port] [root] [extraRoot=/mount]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const port = Number(process.argv[2] ?? 8765);
const root = path.resolve(process.argv[3] ?? '.');
const mounts = {};
for (const a of process.argv.slice(4)) { const [dir, mount] = a.split('='); mounts[mount] = path.resolve(dir); }
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.task': 'application/octet-stream', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.csv': 'text/csv' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let base = root;
  for (const m of Object.keys(mounts)) if (p.startsWith(m + '/')) { base = mounts[m]; p = p.slice(m.length); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(base, p);
  if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  const size = fs.statSync(file).size;
  const type = types[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (range) {
    const s = range[1] ? Number(range[1]) : 0, e = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': e - s + 1 });
    fs.createReadStream(file, { start: s, end: e }).pipe(res);
  } else {
    res.writeHead(200, { ...head, 'Content-Length': size });
    fs.createReadStream(file).pipe(res);
  }
}).listen(port, () => console.log(`serving ${root} on http://localhost:${port}`));
