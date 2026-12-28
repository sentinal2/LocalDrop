'use strict';

const $ = (sel) => document.querySelector(sel);

const els = {
  gate: $('#gate'), gateInput: $('#gateInput'), gateBtn: $('#gateBtn'), gateError: $('#gateError'),
  app: $('#app'),
  connDot: $('#connDot'), connLabel: $('#connLabel'),
  pickMedia: $('#pickMedia'), pickAny: $('#pickAny'), mediaPick: $('#mediaPick'), anyPick: $('#anyPick'),
  dropzone: $('#dropzone'), progress: $('#progress'),
  note: $('#note'), noteState: $('#noteState'), noteSend: $('#noteSend'), noteClear: $('#noteClear'),
  filesRow: $('#filesRow'), filesClear: $('#filesClear'),
  files: $('#files'), empty: $('#empty'), count: $('#count'), filesTitle: $('#filesTitle'),
  connectCard: $('#connectCard'), qrcode: $('#qrcode'), shareUrl: $('#shareUrl'),
  ipSelect: $('#ipSelect'), copyUrl: $('#copyUrl'),
  viewer: $('#viewer'), viewerName: $('#viewerName'), viewerBody: $('#viewerBody'),
  viewerSave: $('#viewerSave'), viewerClose: $('#viewerClose'),
  toast: $('#toast'),
};

let KEY = '';
let INFO = null;
let FILES = []; // names currently listed
let pollTimer = null;
let toastTimer = null;
let boundOnce = false;
let connectBound = false;
let noteDirty = false; // text in the box that has not been sent yet
let noteRev = 0; // bumped on every local edit, so late replies never overwrite newer text

// ---------- key / gate ----------
function readKey() {
  const m = location.hash.match(/^#(?:key=)?([A-Za-z0-9]{4,12})$/);
  if (m) {
    KEY = m[1].toUpperCase();
    localStorage.setItem('localdrop.key', KEY);
    history.replaceState(null, '', location.pathname + location.search);
  } else {
    KEY = (localStorage.getItem('localdrop.key') || '').toUpperCase();
  }
}

function showGate() {
  els.app.hidden = true;
  els.gate.hidden = false;
  els.gateInput.focus();
}

async function submitGate() {
  const code = els.gateInput.value.trim().toUpperCase();
  if (code.length < 4) {
    els.gateError.textContent = 'Enter the code shown on the computer.';
    return;
  }
  KEY = code;
  try {
    const res = await fetch('/api/ping?k=' + encodeURIComponent(KEY), { headers: { 'x-localdrop-key': KEY } });
    if (res.ok) {
      localStorage.setItem('localdrop.key', KEY);
      enterApp();
    } else {
      els.gateError.textContent = 'That code did not work — check the computer screen.';
    }
  } catch {
    els.gateError.textContent = 'Could not reach the computer. Same Wi-Fi?';
  }
}

// ---------- api ----------
async function api(path, opts = {}) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(path + sep + 'k=' + encodeURIComponent(KEY), {
    ...opts,
    headers: { 'x-localdrop-key': KEY, ...(opts.headers || {}) },
  });
  if (res.status === 401) { showGate(); throw new Error('unauthorized'); }
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res;
}

// ---------- helpers ----------
function fmtSize(n) {
  if (n < 1024) return n + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
}

function fmtWhen(ms) {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' +
         d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2000);
}

function setConn(ok) {
  els.connDot.classList.toggle('ok', ok);
  els.connDot.classList.toggle('bad', !ok);
  els.connLabel.textContent = ok ? 'Connected' : 'Reconnecting…';
}

function extLabel(name) {
  const i = name.lastIndexOf('.');
  const ext = i >= 0 ? name.slice(i + 1) : '';
  return (ext || 'file').slice(0, 4).toUpperCase();
}

const viewUrl = (name) => `/v/${encodeURIComponent(name)}?k=${encodeURIComponent(KEY)}`;
const saveUrl = (name) => `/f/${encodeURIComponent(name)}?k=${encodeURIComponent(KEY)}`;

// ---------- photo / video viewer ----------
function openViewer(f) {
  const media = document.createElement(f.isVideo ? 'video' : 'img');
  if (f.isVideo) {
    media.controls = true;
    media.autoplay = true;
    media.playsInline = true;
  } else {
    media.alt = f.name;
  }
  media.onerror = () => {
    const p = document.createElement('p');
    p.textContent = 'This device can’t preview this file, but you can still save it.';
    media.replaceWith(p);
  };
  media.src = viewUrl(f.name);
  els.viewerName.textContent = f.name;
  els.viewerSave.href = saveUrl(f.name);
  els.viewerSave.setAttribute('download', f.name);
  els.viewerBody.replaceChildren(media);
  els.viewer.showModal();
}

function clearViewer() {
  if (els.viewer.open) return; // late 'close' event; something else is showing already
  const video = els.viewerBody.querySelector('video');
  if (video) { video.onerror = null; video.pause(); video.removeAttribute('src'); video.load(); } // stop downloading
  els.viewerBody.textContent = '';
}

// ---------- file list ----------
async function refresh() {
  if (els.app.hidden) return;
  try {
    const data = await (await api('/api/list')).json();
    setConn(true);
    renderFiles(data.files || []);
  } catch (e) {
    if (e.message !== 'unauthorized') setConn(false);
  }
}

function renderFiles(files) {
  FILES = files.map((f) => f.name);
  els.filesRow.hidden = files.length === 0;
  els.files.textContent = '';
  els.count.textContent = files.length ? `(${files.length})` : '';
  els.empty.hidden = files.length > 0;
  for (const f of files) {
    const li = document.createElement('li');
    li.className = 'file';

    const media = f.isImage || f.isVideo;
    let thumb;
    if (media) {
      thumb = document.createElement('img');
      thumb.className = 'thumb';
      thumb.loading = 'lazy';
      thumb.alt = '';
      thumb.src = viewUrl(f.name);
      thumb.onerror = () => {
        const d = document.createElement('div');
        d.className = 'thumb fileicon';
        d.textContent = extLabel(f.name);
        thumb.replaceWith(d);
      };
    } else {
      thumb = document.createElement('div');
      thumb.className = 'thumb fileicon';
      thumb.textContent = extLabel(f.name);
    }
    li.appendChild(thumb);

    const main = document.createElement('div');
    main.className = 'filemain';
    const nm = document.createElement('div');
    nm.className = 'filename';
    nm.textContent = f.name;
    const meta = document.createElement('div');
    meta.className = 'filemeta';
    meta.textContent = `${fmtSize(f.size)} · ${fmtWhen(f.mtime)}`;
    main.append(nm, meta);
    li.appendChild(main);

    const dl = document.createElement('a');
    dl.className = 'iconbtn';
    dl.title = 'Download';
    dl.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="M6.5 10.5 12 16l5.5-5.5"/><path d="M5 20h14"/></svg>';
    dl.href = saveUrl(f.name);
    dl.setAttribute('download', f.name);
    li.appendChild(dl);

    const del = document.createElement('button');
    del.className = 'iconbtn danger';
    del.textContent = '✕';
    del.title = 'Delete';
    del.addEventListener('click', () => deleteFile(f.name));
    li.appendChild(del);

    li.addEventListener('click', (ev) => {
      // closest(): a tap usually lands on the icon drawn inside the button
      if (ev.target.closest('.iconbtn')) return;
      if (media) openViewer(f);
      else window.open(viewUrl(f.name), '_blank');
    });

    els.files.appendChild(li);
  }
}

async function deleteFile(name) {
  if (!confirm(`Delete “${name}” from the computer?`)) return;
  try {
    await api('/api/file/' + encodeURIComponent(name), { method: 'DELETE' });
    toast('Deleted');
    refresh();
  } catch (e) {
    if (e.message !== 'unauthorized') toast('Could not delete');
  }
}

async function clearFiles() {
  const names = FILES; // only what is listed now; files arriving meanwhile are kept
  const n = names.length;
  if (!n) return;
  if (!confirm(`Permanently delete ${n === 1 ? 'the 1 file' : `all ${n} files`} from the computer? This cannot be undone.`)) return;
  els.filesClear.disabled = true;
  let failed = 0;
  try {
    for (const name of names) {
      try {
        await api('/api/file/' + encodeURIComponent(name), { method: 'DELETE' });
      } catch (e) {
        if (e.message === 'unauthorized') return;
        failed++;
      }
    }
    toast(failed ? `Could not delete ${failed} of ${n}` : 'Shared folder cleared');
    await refresh();
  } finally {
    els.filesClear.disabled = false;
  }
}

// ---------- uploads ----------
function uploadFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const f of files) queueUpload(f);
}

function queueUpload(file) {
  const li = document.createElement('li');
  li.className = 'uprow';
  const label = document.createElement('div');
  label.className = 'uplabel';
  const nm = document.createElement('span');
  nm.className = 'upname';
  nm.textContent = file.name;
  const st = document.createElement('span');
  st.className = 'upstate';
  st.textContent = '0%';
  label.append(nm, st);
  const bar = document.createElement('div');
  bar.className = 'upbar';
  const fill = document.createElement('div');
  fill.className = 'upfill';
  bar.appendChild(fill);
  li.append(label, bar);
  els.progress.prepend(li);
  while (els.progress.children.length > 6) els.progress.lastChild.remove();

  const xhr = new XMLHttpRequest();
  xhr.open('PUT', `/api/upload/${encodeURIComponent(file.name)}?k=${encodeURIComponent(KEY)}`);
  xhr.setRequestHeader('x-localdrop-key', KEY);
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) {
      const pct = Math.round((e.loaded / e.total) * 100);
      fill.style.width = pct + '%';
      st.textContent = pct + '%';
    }
  };
  xhr.onload = () => {
    if (xhr.status === 200) {
      fill.style.width = '100%';
      li.classList.add('done');
      st.textContent = 'Sent ✓';
      refresh();
    } else {
      li.classList.add('failed');
      st.textContent = 'Failed (' + xhr.status + ')';
    }
  };
  xhr.onerror = () => {
    li.classList.add('failed');
    st.textContent = 'Failed — same Wi-Fi?';
  };
  xhr.send(file);
}

function bindUploads() {
  els.pickMedia.addEventListener('click', () => els.mediaPick.click());
  els.pickAny.addEventListener('click', () => els.anyPick.click());
  for (const input of [els.mediaPick, els.anyPick]) {
    input.addEventListener('change', () => { uploadFiles(input.files); input.value = ''; });
  }

  let dragDepth = 0;
  const dz = els.dropzone;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; dz.classList.add('active'); });
  window.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) { dragDepth = 0; dz.classList.remove('active'); }
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dz.classList.remove('active');
    if (e.dataTransfer && e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
  });

  window.addEventListener('paste', (e) => {
    const files = e.clipboardData && e.clipboardData.files;
    if (files && files.length) { e.preventDefault(); uploadFiles(files); }
  });
}

// ---------- shared clipboard ----------
async function loadNote() {
  const rev = noteRev;
  try {
    const data = await (await api('/api/text')).json();
    const text = data.text || '';
    if (noteDirty || rev !== noteRev || els.note.value === text) return;
    els.note.value = text;
    els.noteState.textContent = '';
  } catch { /* ignore */ }
}

function markNoteUnsent() {
  noteDirty = true;
  noteRev++;
  els.noteState.textContent = els.note.value ? 'Not sent yet' : '';
}

// Leaving the box empty drops the draft, so incoming text can show again.
function dropEmptyDraft() {
  if (!els.note.value) noteDirty = false;
}

async function sendNote(doneLabel) {
  noteDirty = true;
  const rev = ++noteRev;
  try {
    await api('/api/text', {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain' },
      body: els.note.value,
    });
    if (rev !== noteRev) return; // edited again meanwhile; the newer text is still unsent
    noteDirty = false;
    els.noteState.textContent = doneLabel;
  } catch (e) {
    if (e.message !== 'unauthorized' && rev === noteRev) els.noteState.textContent = 'Not sent — try again';
  }
}

function bindNote() {
  els.note.addEventListener('input', markNoteUnsent);
  els.note.addEventListener('blur', dropEmptyDraft);
  els.noteSend.addEventListener('click', () => {
    if (!els.note.value.trim()) { toast('Type something to send first'); return; }
    els.noteState.textContent = 'Sending…';
    sendNote('Sent ✓');
  });
  els.noteClear.addEventListener('click', () => { els.note.value = ''; sendNote('Cleared'); });
}

// ---------- QR / connect card ----------
function setupConnect() {
  if (!INFO || !INFO.full) return;
  els.connectCard.hidden = false;
  els.app.classList.add('on-pc');
  if (!connectBound) {
    connectBound = true;
    const ips = INFO.ips && INFO.ips.length ? INFO.ips : ['localhost'];
    els.ipSelect.textContent = '';
    for (const ip of ips) {
      const opt = document.createElement('option');
      opt.value = ip;
      opt.textContent = ip;
      els.ipSelect.appendChild(opt);
    }
    els.ipSelect.addEventListener('change', renderQR);
    els.copyUrl.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(els.shareUrl.textContent); toast('Link copied'); }
      catch { toast('Copy failed — select the link manually'); }
    });
  }
  renderQR();
}

function currentUrl() {
  const ip = els.ipSelect.value || 'localhost';
  return `http://${ip}:${INFO.port}/#${KEY}`;
}

function renderQR() {
  const url = currentUrl();
  els.shareUrl.textContent = url;
  const box = els.qrcode;
  box.textContent = '';
  if (typeof window.qrcode === 'function') {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      try { box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2 }); return; }
      catch { box.innerHTML = qr.createSvgTag(4, 8); return; }
    } catch { /* fall through */ }
  }
  const p = document.createElement('p');
  p.className = 'muted';
  p.textContent = '(QR library could not load — type the link below on your device.)';
  box.appendChild(p);
}

// ---------- boot ----------
function enterApp() {
  els.gate.hidden = true;
  els.app.hidden = false;
  els.filesTitle.firstChild.textContent = INFO && INFO.full ? 'Shared folder ' : 'On the computer ';
  if (!boundOnce) {
    boundOnce = true;
    bindUploads();
    bindNote();
    els.filesClear.addEventListener('click', clearFiles);
  }
  setupConnect();
  refresh();
  loadNote();
  if (!pollTimer) pollTimer = setInterval(pollTick, 4000);
}

function pollTick() {
  if (document.hidden) return;
  refresh();
  loadNote();
}

async function init() {
  readKey();
  try { INFO = await (await fetch('/api/info')).json(); } catch { /* offline */ }
  if (!KEY && INFO && INFO.full && INFO.key) {
    // Request from this PC: the server only reveals the key to localhost, so sign in automatically.
    KEY = INFO.key;
    localStorage.setItem('localdrop.key', KEY);
  }
  if (!KEY) { showGate(); return; }
  try {
    const res = await fetch('/api/ping?k=' + encodeURIComponent(KEY), { headers: { 'x-localdrop-key': KEY } });
    if (res.status === 401) { showGate(); return; }
  } catch {
    showGate();
    els.gateError.textContent = 'Could not reach the computer. Same Wi-Fi?';
    return;
  }
  enterApp();
}

document.addEventListener('visibilitychange', () => { if (!document.hidden && !els.app.hidden) pollTick(); });
els.viewerClose.addEventListener('click', () => { els.viewer.close(); clearViewer(); });
els.viewer.addEventListener('close', clearViewer);
els.gateBtn.addEventListener('click', submitGate);
els.gateInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitGate(); });

init();
