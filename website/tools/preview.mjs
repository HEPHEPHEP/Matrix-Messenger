// Lokale Vorschau wie auf dem Server: / aus website/dist, /demo/ aus frontend/dist-demo.
//   node website/build.mjs && node website/tools/preview.mjs [port]
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const site = join(root, 'website', 'dist');
const demo = join(root, 'frontend', 'dist-demo');
const port = Number(process.argv[2] ?? 4180);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.pdf': 'application/pdf',
};

const file = (base, p) => {
  const full = normalize(join(base, p));
  if (full !== base && !full.startsWith(base + sep)) return null;
  return existsSync(full) && statSync(full).isFile() ? full : null;
};

createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let found = null;
  let status = 200;
  if (path === '/demo') {
    res.writeHead(308, { location: '/demo/' }).end();
    return;
  }
  if (path.startsWith('/demo/')) {
    const p = path.slice(5);
    found = file(demo, p) ?? file(demo, join(p, 'index.html')) ?? (extname(p) ? null : file(demo, 'index.html'));
  } else {
    found = file(site, path) ?? file(site, join(path, 'index.html')) ?? file(site, path + '.html');
  }
  if (!found) {
    status = 404;
    found = file(site, '404.html');
  }
  res.writeHead(status, { 'content-type': TYPES[extname(found)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(found).pipe(res);
}).listen(port, () => console.log(`Vorschau: http://localhost:${port}/  (Demo unter /demo/)`));
