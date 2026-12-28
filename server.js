'use strict';
/* LocalDrop — share files between your computer and iPhone/iPad over Wi-Fi.
   Zero dependencies. Run:  node server.js   (or double-click start.bat)     */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');
const { makeIcon } = require('./icon');

const APP = 'LocalDrop';
const VERSION = '1.0.0';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SHARED_DIR = path.join(ROOT, 'shared');
const NOTE_FILE = path.join(ROOT, '.note.txt');
const CONFIG_FILE = path.join(ROOT, 'config.json');

// ---------- options ----------
const argv = process.argv.slice(2);
function argAfter(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
}
const wantOpen = argv.includes('--open');
const BASE_PORT = parseInt(argAfter('--port') || process.env.LOCALDROP_PORT || '5323', 10) || 5323;

// ---------- access key ----------
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}
function saveConfig(cfg) {
  try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n'); }
  catch (e) { console.warn('Could not save config:', e.message); }
}

const config = loadConfig();
if (!/^[A-Z0-9]{4,12}$/.test(config.key || '')) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no easily-confused characters
  const bytes = crypto.randomBytes(8);
  config.key = Array.from(bytes, (b) => alphabet[b % alphabet.length]).slice(0, 6).join('');
  saveConfig(config);
}
const KEY = config.key;

// ---------- mime ----------
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  csv: 'text/csv', json: 'application/json', zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const extOf = (n) => { const i = n.lastIndexOf('.'); return i >= 0 ? n.slice(i + 1).toLowerCase() : ''; };
const mimeOf = (n) => MIME[extOf(n)] || 'application/octet-stream';
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'avif', 'tif', 'tiff']);
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'mov', 'webm']);
const PREVIEWABLE = new Set([...IMAGE_EXTS, ...VIDEO_EXTS, 'pdf', 'txt', 'md', 'csv', 'json', 'mp3', 'm4a', 'wav', 'aac', 'ogg']);

// ---------- helpers ----------
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function sanitizeName(raw) {
  let name;
  try { name = decodeURIComponent(String(raw)); } catch { name = String(raw); }
  name = name.replace(/[\\/]+/g, '_');       // no path separators
  name = name.replace(/[\x00-\x1f\x7f]/g, ''); // no control chars
  name = name.replace(/[<>:"|?*]/g, '_');    // no Windows-illegal chars
  name = name.replace(/^\.+/, '');           // no leading dots
  name = name.trim().replace(/[ .]+$/, '');  // no trailing dots/spaces (Windows)
  if (!name) name = 'file';
  let ext = path.extname(name);
  let base = ext && ext.length <= 12 ? name.slice(0, name.length - ext.length) : (ext = '', name);
  if (base.length > 120) base = base.slice(0, 120);
  name = base + ext;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) name = '_' + name;
  return name;
}

function insideShared(p) {
  const r = path.resolve(p);
  return r === SHARED_DIR || r.startsWith(SHARED_DIR + path.sep);
}

async function uniqueName(name) {
  let candidate = name;
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    try { await fsp.access(path.join(SHARED_DIR, candidate)); candidate = `${base} (${i})${ext}`; }
    catch { return candidate; }
  }
}

function tryDecode(s) {
  try { return decodeURIComponent(s); } catch { return null; }
}

function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  const score = (ip) =>
    ip.startsWith('192.168.') ? 0 :
    ip.startsWith('10.') ? 1 :
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return [...new Set(out)].sort((a, b) => score(a) - score(b));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function contentDisposition(name, inline) {
  const type = inline ? 'inline' : 'attachment';
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function parseRange(h, size) {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const n = parseInt(m[2], 10);
    if (n === 0 || size === 0) return null;
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = parseInt(m[1], 10);
  if (start >= size) return 'invalid';
  const end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
  if (end < start) return 'invalid';
  return { start, end };
}

function sendSharedFile(req, res, name, { inline }) {
  const safe = sanitizeName(name);
  const p = path.join(SHARED_DIR, safe);
  if (!insideShared(p)) return sendJSON(res, 404, { error: 'not found' });
  fs.stat(p, (err, st) => {
    if (err || !st.isFile()) return sendJSON(res, 404, { error: 'not found' });
    const size = st.size;
    const range = parseRange(req.headers.range, size);
    const headers = {
      'Content-Type': mimeOf(safe),
      'Accept-Ranges': 'bytes',
      'Content-Disposition': contentDisposition(safe, inline),
      'Cache-Control': 'no-cache',
    };
    if (range === 'invalid') {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    if (req.method === 'HEAD') {
      if (range) {
        headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
        headers['Content-Length'] = range.end - range.start + 1;
        res.writeHead(206, headers);
      } else {
        headers['Content-Length'] = size;
        res.writeHead(200, headers);
      }
      return res.end();
    }
    const partial = range ? { start: range.start, end: range.end } : null;
    if (range) {
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['Content-Length'] = range.end - range.start + 1;
      res.writeHead(206, headers);
    } else {
      headers['Content-Length'] = size;
      res.writeHead(200, headers);
    }
    const rs = fs.createReadStream(p, partial || {});
    rs.on('error', () => res.destroy());
    res.on('close', () => rs.destroy());
    rs.pipe(res);
  });
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon.png': ['icon.png', 'image/png'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/favicon.ico': ['icon.png', 'image/png'],
};

async function serveStatic(req, res, route) {
  const [file, type] = STATIC[route];
  try {
    const data = await fsp.readFile(path.join(PUBLIC_DIR, file));
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

async function listFiles() {
  let entries;
  try { entries = await fsp.readdir(SHARED_DIR, { withFileTypes: true }); }
  catch { return []; }
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile() || ent.name.startsWith('.')) continue;
    try {
      const st = await fsp.stat(path.join(SHARED_DIR, ent.name));
      const ext = extOf(ent.name);
      files.push({
        name: ent.name,
        size: st.size,
        mtime: Math.round(st.mtimeMs),
        isImage: IMAGE_EXTS.has(ext),
        isVideo: VIDEO_EXTS.has(ext),
        previewable: PREVIEWABLE.has(ext),
      });
    } catch { /* file vanished mid-listing */ }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files;
}

async function handleUpload(req, res, rawName) {
  const name = sanitizeName(rawName);
  const finalName = await uniqueName(name);
  const finalPath = path.join(SHARED_DIR, finalName);
  const tmpPath = path.join(ROOT, '.upload-' + crypto.randomBytes(6).toString('hex'));

  const done = new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(tmpPath);
    let failed = false;
    const fail = (e) => {
      if (failed) return;
      failed = true;
      ws.destroy();
      fs.unlink(tmpPath, () => {});
      reject(e);
    };
    req.on('close', () => { if (!req.complete) fail(Object.assign(new Error('aborted'), { code: 'ABORTED' })); });
    req.on('error', fail);
    ws.on('error', fail);
    ws.on('finish', () => resolve());
    req.pipe(ws);
  });

  try {
    await done;
    await fsp.rename(tmpPath, finalPath);
    const st = await fsp.stat(finalPath);
    sendJSON(res, 200, { ok: true, name: finalName, size: st.size });
  } catch (err) {
    if (err && err.code === 'ABORTED') { try { res.destroy(); } catch { /* gone */ } return; }
    if (!res.headersSent) sendJSON(res, 500, { error: 'upload failed' });
  }
}

// ---------- routing ----------
async function handler(req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { return sendJSON(res, 400, { error: 'bad request' }); }
  const route = url.pathname;
  const method = req.method;

  try {
    if ((method === 'GET' || method === 'HEAD') && STATIC[route]) {
      return await serveStatic(req, res, route);
    }

    const addr = req.socket.remoteAddress || '';
    const isLocal = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

    // Public info — full details only for requests from this PC.
    if (method === 'GET' && route === '/api/info') {
      const base = { app: APP, version: VERSION };
      if (!isLocal) return sendJSON(res, 200, base);
      return sendJSON(res, 200, {
        ...base, full: true, ips: lanIPs(), port: PORT, key: KEY,
        hostname: os.hostname(), sharedDir: SHARED_DIR,
      });
    }

    const key = url.searchParams.get('k') || req.headers['x-localdrop-key'] || '';
    if (!safeEqual(key, KEY)) return sendJSON(res, 401, { error: 'unauthorized' });

    if (method === 'GET' && route === '/api/ping') return sendJSON(res, 200, { ok: true });

    if (method === 'GET' && route === '/api/list') {
      return sendJSON(res, 200, { ok: true, files: await listFiles() });
    }

    if (method === 'PUT' && route.startsWith('/api/upload/')) {
      return await handleUpload(req, res, route.slice('/api/upload/'.length));
    }

    if ((method === 'GET' || method === 'HEAD') && (route.startsWith('/f/') || route.startsWith('/v/'))) {
      const name = tryDecode(route.slice(3));
      if (name === null) return sendJSON(res, 400, { error: 'bad request' });
      return sendSharedFile(req, res, name, { inline: route.startsWith('/v/') });
    }

    if (method === 'DELETE' && route.startsWith('/api/file/')) {
      const raw = tryDecode(route.slice('/api/file/'.length));
      if (raw === null) return sendJSON(res, 400, { error: 'bad request' });
      const name = sanitizeName(raw);
      const p = path.join(SHARED_DIR, name);
      if (!insideShared(p)) return sendJSON(res, 404, { error: 'not found' });
      try { await fsp.unlink(p); } catch { return sendJSON(res, 404, { error: 'not found' }); }
      return sendJSON(res, 200, { ok: true });
    }

    if (method === 'GET' && route === '/api/text') {
      let text = '';
      try { text = await fsp.readFile(NOTE_FILE, 'utf8'); } catch { /* no note yet */ }
      return sendJSON(res, 200, { ok: true, text });
    }
    if (method === 'PUT' && route === '/api/text') {
      const body = await readBody(req, 256 * 1024);
      await fsp.writeFile(NOTE_FILE, body.toString('utf8'), 'utf8');
      return sendJSON(res, 200, { ok: true });
    }

    sendJSON(res, 404, { error: 'not found' });
  } catch (err) {
    if (err && err.code === 413) return sendJSON(res, 413, { error: 'too large' });
    console.error('Request error:', err);
    if (!res.headersSent) sendJSON(res, 500, { error: 'internal error' });
    else res.destroy();
  }
}

// ---------- startup ----------
const server = http.createServer((req, res) => { handler(req, res).catch(() => {}); });
server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

let PORT = BASE_PORT;
function openLocal(port, key) {
  const url = `http://localhost:${port}/#${key}`;
  try {
    if (process.platform === 'win32') exec(`start "" "${url}"`);
    else if (process.platform === 'darwin') exec(`open "${url}"`);
    else exec(`xdg-open "${url}"`);
  } catch { /* non-fatal */ }
}

// Is another LocalDrop already listening on this port?
function probeExisting(port, cb) {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/info', timeout: 800 }, (res) => {
    let data = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { data += c; });
    res.on('end', () => {
      try { cb(JSON.parse(data)); } catch { cb(null); }
    });
  });
  req.on('error', () => cb(null));
  req.on('timeout', () => { req.destroy(); cb(null); });
}

function start(attempt) {
  PORT = attempt;
  server.listen(attempt, onListening); // dual-stack (IPv4 + IPv6)
}
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    probeExisting(PORT, (info) => {
      if (info && info.app === APP) {
        // Already running — just open the existing one instead of starting a duplicate.
        console.log(`\n  ${APP} is already running on port ${PORT}.`);
        console.log(`  Open this link on this PC:  http://localhost:${PORT}/#${info.key || ''}`);
        console.log(`  Or scan the QR code shown in the open window.\n`);
        if (wantOpen) openLocal(PORT, info.key || '');
        setTimeout(() => process.exit(0), 400);
      } else if (PORT - BASE_PORT < 20) {
        start(PORT + 1);
      } else {
        console.error(`Ports ${BASE_PORT}-${PORT} are all in use. Free one or choose another with --port.`);
        process.exit(1);
      }
    });
  } else if (err.code === 'EACCES') {
    console.error(`No permission to listen on port ${PORT}. Try: node server.js --port 8080`);
    process.exit(1);
  } else {
    console.error(err);
    process.exit(1);
  }
});

function banner(urls, port) {
  const lines = [
    '',
    `  ${APP} v${VERSION} is running`,
    `  Shared folder : ${SHARED_DIR}`,
    '',
  ];
  if (urls.length === 0) {
    lines.push('  Could not detect a Wi-Fi/LAN IP address.');
    lines.push(`  On this PC, open http://localhost:${port} to see the QR code.`);
  } else {
    lines.push('  On your iPhone or iPad (same Wi-Fi), open:');
    for (const u of urls) lines.push(`    ${u}`);
    lines.push('');
    lines.push(`  ...or scan the QR code shown at http://localhost:${port}`);
  }
  lines.push('');
  lines.push('  First run: click "Allow" on the Windows Firewall prompt (Private networks).');
  lines.push('  Press Ctrl+C to stop.');
  lines.push('');
  return lines.join('\n');
}

function onListening() {
  const urls = lanIPs().map((ip) => `http://${ip}:${PORT}/#${KEY}`);
  console.log(banner(urls, PORT));
  if (wantOpen) openLocal(PORT, KEY);
}

async function sweepOldTmp() {
  try {
    const entries = await fsp.readdir(ROOT, { withFileTypes: true });
    const now = Date.now();
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.startsWith('.upload-')) continue;
      const p = path.join(ROOT, ent.name);
      try {
        const st = await fsp.stat(p);
        if (now - st.mtimeMs > 24 * 3600e3) await fsp.unlink(p);
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function writeIcons() {
  try {
    fs.writeFileSync(path.join(PUBLIC_DIR, 'icon.png'), makeIcon(512, 0.2237));
    fs.writeFileSync(path.join(PUBLIC_DIR, 'apple-touch-icon.png'), makeIcon(512, 0));
  } catch (e) {
    console.warn('Icon generation failed:', e.message);
  }
}

async function main() {
  await fsp.mkdir(SHARED_DIR, { recursive: true });
  await sweepOldTmp();
  writeIcons();
  start(BASE_PORT);
}

process.on('SIGINT', () => { console.log('\nBye.'); process.exit(0); });

main();
