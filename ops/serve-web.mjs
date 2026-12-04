#!/usr/bin/env node
/**
 * The frontend's static server (pm2 process erss_3327): web/dist on one port, no dependencies.
 *
 *   node ops/serve-web.mjs            (PORT, default 3327; WEB_ROOT, default web/dist)
 *
 * Why not pm2's built-in `serve`: it answers a byte-range request with the whole file (200, no
 * Accept-Ranges). Browsers need ranges for video: Safari (iPhone, iPad, Mac) will not play an
 * mp4 without them at all, and Chrome cannot seek — the camera feeds that start part-way into
 * their clip, or hold the last frame of a person down, sat frozen on the first frame.
 *
 * What it does, and nothing else:
 *   - byte ranges (206 / 416), HEAD, Content-Length, Last-Modified / If-Modified-Since
 *   - single-page app: a path with no file extension that is not a file gets index.html, so
 *     /dashboard and /app survive a refresh (the SPA owns its routing)
 *   - a missing FILE (it has an extension: /media/x.mp4) is a real 404, so a feed whose clip
 *     is not there says "no signal" at once instead of trying to play an HTML page
 *   - /assets/* (content-hashed by Vite) cached for a year; index.html never cached
 *   - nothing outside WEB_ROOT is ever served
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.env.WEB_ROOT ?? path.join(HERE, '..', 'web', 'dist'));
const PORT = Number(process.env.PORT ?? 3327);
const INDEX = path.join(ROOT, 'index.html');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.xml': 'application/xml', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.pbf': 'application/x-protobuf', '.geojson': 'application/geo+json',
};

/** The file a URL path names, or null if it would leave ROOT. */
function resolve(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  if (p.includes('\0')) return null;
  const full = path.resolve(ROOT, `.${path.posix.normalize(`/${p}`)}`);
  return full === ROOT || full.startsWith(ROOT + path.sep) ? full : null;
}

function statFile(full) {
  try {
    const st = fs.statSync(full);
    if (st.isFile()) return { full, st };
    if (st.isDirectory()) {
      const idx = path.join(full, 'index.html');
      const s2 = fs.statSync(idx);
      if (s2.isFile()) return { full: idx, st: s2 };
    }
  } catch { /* not there */ }
  return null;
}

function send(req, res, file, urlPath) {
  const { full, st } = file;
  const type = TYPES[path.extname(full).toLowerCase()] ?? 'application/octet-stream';
  const lastModified = st.mtime.toUTCString();
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Last-Modified': lastModified,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': full === INDEX ? 'no-cache'
      : urlPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600',
  };
  const since = req.headers['if-modified-since'];
  if (since && !req.headers.range && Date.parse(since) >= Math.floor(st.mtimeMs / 1000) * 1000) {
    res.writeHead(304, headers);
    return res.end();
  }

  const size = st.size;
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.range;
  if (range && size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    // Only a single range is served; anything else (several ranges, bad syntax) gets the
    // whole file, which is what the HTTP spec allows a server to do.
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') { start = Math.max(0, size - Number(m[2])); }
      else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
      if (start >= size || start > end) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
  }
  headers['Content-Length'] = String(size === 0 ? 0 : end - start + 1);
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || size === 0) return res.end();
  const stream = fs.createReadStream(full, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  const urlPath = (req.url ?? '/').split('?')[0];
  const full = resolve(urlPath);
  if (!full) { res.writeHead(400); return res.end(); }
  const file = statFile(full);
  if (file) return send(req, res, file, urlPath);
  // A missing file is a 404; a missing route is the app.
  if (path.posix.extname(urlPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end('Not found');
  }
  const index = statFile(INDEX);
  if (!index) { res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('web/dist is not built: run  npm run build -w web'); }
  return send(req, res, index, urlPath);
});

server.keepAliveTimeout = 65_000;
server.listen(PORT, () => console.log(`[serve-web] ${ROOT} on :${PORT}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
