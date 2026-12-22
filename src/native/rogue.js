'use strict';
// PokéRogue in the app (2026-12-09; benpaq: Windows ports for every game but Sims 2 and Double Dash).
//
// PokéRogue is a web game at heart (TypeScript on the Phaser engine): there is no version of it that runs without a
// browser engine, so its port is the game installed on this PC in a window of its own, on the app's built-in Chromium,
// instead of a page inside the library. What that changes:
//   - its own window (its own taskbar button, F11 / Alt+Enter full screen, a LIBRARY and FULL SCREEN pill in the top
//     left), so the library stays free while you play
//   - its files are kept on this PC (%APPDATA%\armeniabot Activities\native\rogue\files): the game's program, and every
//     picture, sound and text it has used once. The bot is only asked again for the program (a few small files, so a
//     new build of the game on the bot is played at once) and, once a week, whether a kept file changed. So it starts
//     fast, and the bot (and GitHub behind it) is asked for far less.
//   - if the bot can't be reached, the kept copy of the program still opens and plays this PC's copy of your saves
//     (the page's own "Couldn't sign in" path)
// Everything else is the bot's own PokéRogue page, unchanged: signing in (the library's Discord sign-in, handed over
// as the page's __ARMENIAMON_DEV_TOKEN__), the saves on the bot (armenia.js: newest wins, key by key, so the PC, the
// web and Discord share them), co-op (/rogue/net), Poképile, achievements (window.armeniaAch, sent to the library here).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { guardFetch } = require('../netguard');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const WEEK = 7 * 24 * 3600 * 1000;
// the same names the bot's rogue.js serves (anything else isn't a game file)
const REL_OK = /^[\w ().,'&+!~-]+(\/[\w ().,'&+!~-]+)*$/;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json'
};

// How a file under /rogue/ is kept on this PC:
//   'program'  the page and what says which build it is: asked from the bot every time, the kept copy only when it can't answer
//   'forever'  the build's own files, named by their contents (assets/index-DvSQtDDh.js): never change, never asked again
//   'kept'     the game's pictures, sounds, fonts, texts: kept, and checked with the bot once a week
//   null       not a file (sign-in, saves, Poképile, the daily seed, co-op): always the bot's
function rule(rel) {
  if (!rel || rel === 'index.html' || rel === 'asset-manifest.json' || /^armenia\.(js|css)$/.test(rel)) return 'program';
  if (!REL_OK.test(rel) || rel.split('/').some(p => p === '..' || p === '.')) return null;
  if (/^assets\/[\w.-]+-[\w-]{8}\.(js|css)$/.test(rel)) return 'forever';
  if (/^(images|audio|fonts|battle-anims|locales)\//.test(rel)) return 'kept';
  if (/^[\w-]+\.(json|png|webmanifest)$/.test(rel) && rel !== 'daily-seed.txt') return 'kept';
  return null;
}

// The files kept on this PC, and the answer to every request of the game's window (protocol.handle in its own session)
//   dir                    where they go
//   origin                 the bot (https://play.armeniabot.com)
//   fetch(req|url, o)      the network (the window's session.fetch, past this handler)
function createFileStore({ dir, origin, fetch, log = console, now = () => Date.now() }) {
  const files = path.join(dir, 'files');
  const indexFile = path.join(dir, 'files.json');
  let index = {};          // rel -> { etag, type, checked }
  try { index = JSON.parse(fs.readFileSync(indexFile, 'utf8')) || {}; } catch { /* none yet */ }
  let dirty = null;
  function saveIndex() {
    if (dirty) return;
    dirty = setTimeout(() => {
      dirty = null;
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(indexFile + '.part', JSON.stringify(index)); fs.renameSync(indexFile + '.part', indexFile); } catch (err) { log.warn('[rogue] files.json:', err.message); }
    }, 2000);
    if (dirty.unref) dirty.unref();
  }
  const full = rel => path.join(files, rel === '' ? 'index.html' : rel);
  const have = rel => { try { return fs.statSync(full(rel)).isFile(); } catch { return false; } };
  const typeOf = rel => (index[rel] && index[rel].type) || TYPES[path.extname(rel || 'index.html').toLowerCase()] || 'application/octet-stream';
  function keep(rel, buf, res) {
    const f = full(rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const part = `${f}.${crypto.randomBytes(4).toString('hex')}.part`;
    fs.writeFileSync(part, buf);
    fs.renameSync(part, f);
    index[rel] = { etag: res.headers.get('etag') || '', type: res.headers.get('content-type') || '', checked: now() };
    saveIndex();
  }
  const kept = rel => new Response(fs.readFileSync(full(rel)), { status: 200, headers: { 'Content-Type': typeOf(rel), 'Cache-Control': 'no-cache', 'X-Armenia-Kept': '1' } });
  const url = rel => `${origin}/rogue/${rel.split('/').map(encodeURIComponent).join('/')}`;
  // one download per file at a time (the game asks for a picture again while it's still on its way)
  const getting = new Map();
  function download(rel, etag) {
    const key = `${rel}|${etag || ''}`;
    if (getting.has(key)) return getting.get(key);
    const p = (async () => {
      const headers = { 'Accept-Encoding': 'identity' };
      if (etag) headers['If-None-Match'] = etag;
      const res = await fetch(url(rel), { headers, cache: 'no-store' });
      if (res.status === 304) { if (index[rel]) { index[rel].checked = now(); saveIndex(); } return 'same'; }
      if (!res.ok) return res.status;
      keep(rel, Buffer.from(await res.arrayBuffer()), res);
      return 'new';
    })().finally(() => getting.delete(key));
    getting.set(key, p);
    return p;
  }
  const stats = { kept: 0, fetched: 0, passed: 0 };

  // the answer to one request (null: not ours, let the bot answer it)
  async function answer(rel) {
    const r = rule(rel);
    if (!r) return null;
    if (r === 'program') {
      try {
        const got = await download(rel, null);
        if (got === 'new' || got === 'same') { stats.fetched++; return kept(rel); }
        if (typeof got === 'number' && got < 500 && !have(rel)) return new Response('Not found', { status: got });
      } catch (err) { log.warn(`[rogue] ${rel || 'index.html'}: the bot didn't answer (${err.message}), the kept copy plays`); }
      if (have(rel)) { stats.kept++; return kept(rel); }
      return new Response('PokéRogue couldn\'t reach the bot, and isn\'t kept on this PC yet.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    if (have(rel)) {
      stats.kept++;
      const it = index[rel];
      // once a week: did the bot get a different copy? (the next start plays it)
      if (r === 'kept' && (!it || now() - (it.checked || 0) > WEEK)) download(rel, it && it.etag).catch(() => {});
      return kept(rel);
    }
    const got = await download(rel, null);
    if (got === 'new') { stats.fetched++; return kept(rel); }
    return new Response('Not found', { status: typeof got === 'number' ? got : 404, headers: { 'Cache-Control': 'no-cache' } });
  }
  function size() {
    let n = 0, bytes = 0;
    const walk = d => { let l; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of l) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else { n++; try { bytes += fs.statSync(f).size; } catch { /* gone */ } } } };
    walk(files);
    return { files: n, bytes };
  }
  return { answer, rule, stats, size, flush: () => { if (dirty) { clearTimeout(dirty); dirty = null; try { fs.writeFileSync(indexFile, JSON.stringify(index)); } catch { /* fine */ } } } };
}

// opts:
//   server, session (Electron's), BrowserWindow, shell, nativeImage
//   dataDir        the app's own folder for this game (the kept files, the log)
//   preload        rogue-preload.js
//   icon()         the window's icon (a path) or null
//   emit(ev), log
function createRogue(opts) {
  const { server, BrowserWindow, shell, dataDir } = opts;
  const log = opts.log || console;
  const emit = opts.emit || (() => {});
  const GAME = 'rogue';
  const origin = new URL(server).origin;
  fs.mkdirSync(dataDir, { recursive: true });
  const logFile = path.join(dataDir, 'rogue-native.log');
  function gameLog(line) {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString().slice(11, 23)} ${line}\n`);
    } catch { /* fine */ }
  }
  let ses = null, store = null, inflight = 0;
  // the game's own session (its saves in its own storage, kept between starts), and its files from this PC
  function gameSession() {
    if (ses) return ses;
    ses = opts.session.fromPartition('persist:armeniabot-rogue');
    const passOn = req => ses.fetch(req, { bypassCustomProtocolHandlers: true });
    store = createFileStore({ dir: dataDir, origin,
      // (a bot that doesn't answer in 20 s: the copy kept on this PC plays)
      fetch: guardFetch((u, o) => ses.fetch(u, { ...o, bypassCustomProtocolHandlers: true }), { answerMs: 20000 }), log });
    const scheme = new URL(server).protocol.slice(0, -1);
    ses.protocol.handle(scheme, async req => {
      let u;
      try { u = new URL(req.url); } catch { return passOn(req); }
      if (u.origin === origin && req.method === 'GET' && (u.pathname === '/rogue/' || u.pathname.startsWith('/rogue/'))) {
        let rel = '';
        try { rel = decodeURIComponent(u.pathname.slice('/rogue/'.length)).replace(/\/{2,}/g, '/'); } catch { return passOn(req); }
        try {
          const r = await store.answer(rel);
          if (r) return r;
        } catch (err) { gameLog(`[files] ${rel}: ${err.message}`); }
      }
      // (a save going up: the window waits for it before it closes)
      const saving = u.origin === origin && req.method === 'POST' && u.pathname === '/rogue/saves';
      if (!saving) return passOn(req);
      inflight++;
      try { return await passOn(req); } finally { inflight--; }
    });
    const ALLOWED = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'media', 'clipboard-sanitized-write', 'clipboard-read']);
    const mine = u => { try { return new URL(u).origin === origin; } catch { return false; } };
    ses.setPermissionRequestHandler((wc, perm, done, d) => done(mine(d.requestingUrl || wc.getURL()) && ALLOWED.has(perm)));
    ses.setPermissionCheckHandler((wc, perm, o) => mine(o) && ALLOWED.has(perm));
    return ses;
  }

  let win = null, token = '', state = 'idle', closing = false;
  const setState = (st, extra) => { state = st; emit({ type: 'state', game: GAME, state: st, ...extra }); };

  async function launch({ ticket }) {
    if (win && !win.isDestroyed()) { front(); return { ok: true, already: true }; }
    token = String(ticket || '');
    if (!token) throw new Error('No sign-in for PokéRogue from the library.');
    gameSession();
    closing = false;
    const icon = opts.icon ? opts.icon() : null;
    win = new BrowserWindow({
      width: 1280, height: 720, useContentSize: true, minWidth: 640, minHeight: 360,
      title: 'PokéRogue', backgroundColor: '#484050', show: false, autoHideMenuBar: true,
      ...(icon ? { icon } : {}),
      webPreferences: {
        session: ses, preload: opts.preload,
        contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
        backgroundThrottling: false, disableDialogs: true
      }
    });
    if (win.removeMenu) win.removeMenu();
    const w = win, wc = w.webContents;
    gameLog(`---- start ${new Date().toISOString()}`);
    setState('starting', { note: 'Opening PokéRogue…' });
    wc.on('will-navigate', (e, to) => {
      try { const t = new URL(to); if (t.origin === origin && t.pathname.startsWith('/rogue/')) return; } catch { /* not a URL */ }
      e.preventDefault();
      if (/^https?:/.test(to)) shell.openExternal(to).catch(() => {});
    });
    wc.setWindowOpenHandler(({ url: to }) => { if (/^https?:/.test(to)) shell.openExternal(to).catch(() => {}); return { action: 'deny' }; });
    // F11 and Alt+Enter: full screen (benpaq: in every port)
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11' || (input.key === 'Enter' && input.alt)) { e.preventDefault(); w.setFullScreen(!w.isFullScreen()); }
    });
    w.on('enter-full-screen', () => { if (!w.isDestroyed()) wc.send('rogue:fullscreen', true); });
    w.on('leave-full-screen', () => { if (!w.isDestroyed()) wc.send('rogue:fullscreen', false); });
    wc.on('console-message', (...a) => {
      const d = a[0] && typeof a[0] === 'object' && 'message' in a[0] ? a[0] : { level: a[1], message: a[2] };
      if (/^(error|3)$/.test(String(d.level)) || /\[armenia\]/.test(d.message)) gameLog(`[page] ${String(d.message).slice(0, 400)}`);
    });
    wc.on('render-process-gone', (e, d) => {
      gameLog(`[page] stopped: ${d && d.reason}`);
      if (d && d.reason !== 'clean-exit') emit({ type: 'crash', game: GAME, message: `The game's window stopped (${d.reason}).` });
    });
    wc.on('did-finish-load', () => setState('running'));
    w.once('ready-to-show', () => { if (!w.isDestroyed()) { w.show(); w.focus(); } });
    // closing: the last save goes up first (armenia.js holds changes for 1.5 s), at most 8 s
    w.on('close', e => {
      if (closing) return;
      e.preventDefault();
      closing = true;
      finishSaves().finally(() => { if (!w.isDestroyed()) w.destroy(); });
    });
    w.on('closed', () => {
      if (win === w) win = null;
      if (store) store.flush();
      const s = store ? store.stats : {};
      gameLog(`---- the game ended (files: ${s.kept || 0} from this PC, ${s.fetched || 0} from the bot)`);
      setState('idle');
      emit({ type: 'ended', game: GAME });
    });
    w.loadURL(`${origin}/rogue/`).catch(err => gameLog(`[page] ${err.message}`));
    return { ok: true };
  }

  async function finishSaves() {
    const w = win;
    if (!w || w.isDestroyed()) return;
    try { await Promise.race([w.webContents.executeJavaScript('try{window.armeniaShell&&armeniaShell.flushSaves&&armeniaShell.flushSaves()}catch(e){}', true), sleep(1500)]); } catch { /* gone */ }
    const t0 = Date.now();
    await sleep(400);
    while (inflight > 0 && Date.now() - t0 < 8000) await sleep(100);
    if (inflight > 0) gameLog('[saves] the last save was still going up when the window closed');
  }

  function front() {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
  }
  const owns = sender => !!(win && !win.isDestroyed() && sender === win.webContents);
  // what the game's window says (rogue-preload.js; host.js only passes on what comes from that window)
  function ipc(ch, a) {
    if (ch === 'token') return token;
    if (ch === 'ach' && a && typeof a === 'object') {
      const id = String(a.id || '').slice(0, 20);
      if (!/^PR\d{1,3}$/.test(id)) return null;
      emit({ type: 'ach', game: GAME, kind: a.type === 'add' ? 'add' : 'unlock', id, by: Number(a.by) || 1, goal: Number(a.goal) || 1 });
      return true;
    }
    if (ch === 'library') { emit({ type: 'library', game: GAME }); return true; }
    if (ch === 'fullscreen') { if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen()); return true; }
    return null;
  }

  return {
    launch,
    running: () => !!(win && !win.isDestroyed()),
    info: () => (win ? { state } : null),
    front,
    write: () => {},
    toast: () => {},
    stop: () => { if (win && !win.isDestroyed()) win.close(); },
    owns, ipc,
    files: () => (store ? store.size() : null),
    logFile
  };
}

module.exports = { createRogue, createFileStore, rule };
