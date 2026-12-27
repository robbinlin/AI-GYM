// Research-only static server for the browser speed page. Like tools/serve.mjs, plus optional
// COOP/COEP headers (ISO=1) so the multi-thread wasm case can be measured. Not used by the app.
// Usage: [ISO=1] node serve_iso.mjs <port> <repoRoot> <scratchDir>   (scratchDir served at /mount)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [port, root, mnt] = [Number(process.argv[2]), path.resolve(process.argv[3]), path.resolve(process.argv[4])];
const iso = process.env.ISO === '1';
const types = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.onnx': 'application/octet-stream', '.bin': 'application/octet-stream', '.json': 'application/json' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname), base = root;
  if (p.startsWith('/mount/')) { base = mnt; p = p.slice(6); }
  const file = path.join(base, p);
  if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(file).size;
  const head = { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (iso) Object.assign(head, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' });
  const r = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (r) {
    const s = r[1] ? +r[1] : 0, e = r[2] ? Math.min(+r[2], size - 1) : size - 1;
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': e - s + 1 });
    fs.createReadStream(file, { start: s, end: e }).pipe(res);
  } else { res.writeHead(200, { ...head, 'Content-Length': size }); fs.createReadStream(file).pipe(res); }
}).listen(port, () => console.log('serving', root, 'iso=' + iso, 'port', port));
