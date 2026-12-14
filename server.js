// Regina pipeline corridor dashboard - zero-dependency static server (Node >= 20).
// Serves public/ (app + data from build_data.py) with gzip. Air photos load in the browser
// straight from the City of Regina WMS. Optional site-wide password via APP_PASSWORD (HTTP Basic auth).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8765);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = path.join(__dirname, 'public');
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const APP_USER = process.env.APP_USER || ''; // optional: when set, the user name must match too
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.geojson': 'application/geo+json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.zip': 'application/zip',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.geojson', '.csv', '.svg']);
const gzCache = new Map(); // path -> { mtimeMs, gz }

function authorised(req) {
  if (!APP_PASSWORD) return true;
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep < 0) return false;
  const user = decoded.slice(0, sep); const pass = decoded.slice(sep + 1);
  const eq = (a, b) => {
    const x = crypto.createHash('sha256').update(a).digest(); const y = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(x, y);
  };
  return eq(pass, APP_PASSWORD) && (!APP_USER || eq(user, APP_USER));
}

function serveFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext] || 'application/octet-stream';
    const etag = `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
    const headers = { 'Content-Type': type, ETag: etag, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    const gzipOk = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && st.size > 1024;
    if (!gzipOk) {
      res.writeHead(200, { ...headers, 'Content-Length': st.size });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
      return;
    }
    const send = (gz) => {
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length, Vary: 'Accept-Encoding' });
      res.end(req.method === 'HEAD' ? undefined : gz);
    };
    const hit = gzCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) { send(hit.gz); return; }
    fs.readFile(file, (e, buf) => {
      if (e) { res.writeHead(500); res.end(); return; }
      zlib.gzip(buf, { level: 6 }, (e2, gz) => {
        if (e2) { res.writeHead(500); res.end(); return; }
        gzCache.set(file, { mtimeMs: st.mtimeMs, gz });
        send(gz);
      });
    });
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
  if (!authorised(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Regina Corridor", charset="UTF-8"', 'Content-Type': 'text/plain' });
    res.end('Authentication required');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
  serveFile(req, res, file);
});

server.listen(PORT, HOST, () => {
  console.log(`Regina corridor dashboard on http://${HOST}:${PORT}${APP_PASSWORD ? ' (password protected)' : ''}`);
  if (!APP_PASSWORD && !['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
    console.warn('WARNING: listening on a public interface without APP_PASSWORD - anyone with the URL can open the app');
  }
});
